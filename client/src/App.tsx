import { AnswerKeyLobby, AnswerKeyResults, endGuessingMessage } from "./AnswerKey";
import { Suggestions } from "./Suggestions";
import { useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import {
  advanceReview,
  ApiError,
  authorizeHost,
  controlTimer,
  createRoom,
  getSession,
  joinRoom,
  playAgain,
  saveOwnDraft,
  savePeerAnswer,
  saveReviewAnswer,
  saveTelephone,
  type TelephoneDraft,
  setAnswerKeyRoles,
  startGame,
  submitConcepts,
  submitPrediction,
  submitOwnDraft,
  submitPeerAnswer
} from "./api";
import { createDefaultDraft, ensurePlacementLength, normalizeDraft, serializeDraftForAutosave } from "./draftUtils";
import { clearStoredSession, loadStoredSession, saveStoredSession } from "./storage";
import type {
  GameMode,
  PhaseTimer,
  PredictionPrompt,
  AnswerView,
  AuthoringDraft,
  SessionResponse,
  StoredSession,
  TierListDraftPayload
} from "./types";

const MAX_ROOM_PLAYERS = 20;

type LandingMode = "landing" | "hostPassword" | "hostSetup" | "join";

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function scorePercent(score: number) {
  return `${Math.round(score * 100)}%`;
}

function formatPhaseLabel(phase: SessionResponse["room"]["phase"]) {
  switch (phase) {
    case "lobby":
      return "Lobby";
    case "concepts":
      return "Idea pool";
    case "ranking":
      return "Blind ranking";
    case "titling":
      return "Title writing";
    case "judging":
      return "Judging";
    case "authoring":
      return "Authoring";
    case "peerAnswering":
      return "Peer Answering";
    case "predictions":
      return "Predictions";
    case "review":
      return "Review";
    case "awards":
      return "Awards";
    default:
      return phase;
  }
}

function useAutosave(
  dirty: { current: symbol | null },
  save: () => Promise<unknown> | undefined,
  onError: (message: string) => void,
  deps: unknown[],
  onSaved?: () => void
) {
  const pending = useRef(Promise.resolve());
  useEffect(() => {
    const edit = dirty.current;
    if (!edit) {
      return;
    }
    const timeout = window.setTimeout(() => {
      // Finish older writes first and skip edits superseded while waiting.
      pending.current = pending.current.then(async () => {
        if (dirty.current !== edit) {
          return;
        }
        try {
          const request = save();
          if (request) {
            await request;
            if (dirty.current === edit) {
              dirty.current = null;
              onSaved?.();
            }
          }
        } catch (error) {
          if (dirty.current === edit) {
            onError(error instanceof ApiError ? error.message : "Could not save your edits.");
          }
        }
      });
    }, 500);
    return () => window.clearTimeout(timeout);
  }, deps);
}

function moveOption(placements: Array<number | null>, optionIndex: number, tierIndex: number | null) {
  const next = [...placements];
  next[optionIndex] = tierIndex;
  return next;
}

function StarList({
  starRating,
  onChange,
  disabled = false
}: {
  starRating: number | null;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="stars" role="radiogroup" aria-label="Star rating">
      {[1, 2, 3, 4, 5].map((value) => (
        <button
          key={value}
          type="button"
          className={`star ${starRating !== null && starRating >= value ? "selected" : ""}`}
          onClick={() => onChange(value)}
          disabled={disabled}
          aria-label={`${value} star${value === 1 ? "" : "s"}`}
        >
          {"\u2605"}
        </button>
      ))}
    </div>
  );
}

function TierBoardEditor({
  tiers,
  options,
  placements,
  onChange,
  readOnly,
  title,
  selectedPlayerName,
  eyebrowLabel,
  hideHeader
}: {
  tiers: string[];
  options: string[];
  placements: Array<number | null>;
  onChange?: (next: Array<number | null>) => void;
  readOnly?: boolean;
  title: string;
  selectedPlayerName?: string;
  eyebrowLabel?: string;
  hideHeader?: boolean;
}) {
  const [selectedOptionIndex, setSelectedOptionIndex] = useState<number | null>(null);
  const safePlacements = useMemo(() => ensurePlacementLength(placements, options.length), [placements, options.length]);

  useEffect(() => {
    if (selectedOptionIndex !== null && selectedOptionIndex >= options.length) {
      setSelectedOptionIndex(null);
    }
  }, [options.length, selectedOptionIndex]);

  useEffect(() => {
    setSelectedOptionIndex(null);
  }, [title, readOnly]);

  const selectedText = selectedOptionIndex !== null ? options[selectedOptionIndex] ?? "" : "";

  const assignOption = (tierIndex: number | null) => {
    if (readOnly || selectedOptionIndex === null || !onChange) {
      return;
    }
    onChange(moveOption(safePlacements, selectedOptionIndex, tierIndex));
    setSelectedOptionIndex(null);
  };

  return (
    <section className="panel board-panel">
      {!hideHeader && (
        <div className="panel-header">
          <div>
            <p className="eyebrow">{eyebrowLabel ?? (selectedPlayerName ? `${selectedPlayerName}'s answer` : "Tier board")}</p>
            {!selectedPlayerName && <h3>{title}</h3>}
          </div>
          {!readOnly && <p className="hint">Pick an option below, then tap its tier.</p>}
        </div>
      )}

      <div className="tier-board">
        {tiers.map((tier, tierIndex) => (
          <div key={tierIndex} className="tier-row">
            <button
              type="button"
              className="tier-label"
              disabled={readOnly || selectedOptionIndex === null}
              onClick={() => assignOption(tierIndex)}
            >
              {tier}
            </button>
            <div className="tier-options">
              {options.map((option, optionIndex) => {
                if (safePlacements[optionIndex] !== tierIndex) {
                  return null;
                }
                const label = `${optionIndex + 1}. ${option.trim() || "Untitled"}`;
                return readOnly ? (
                  <span className="option-chip" key={optionIndex}>{label}</span>
                ) : (
                  <button
                    key={optionIndex}
                    type="button"
                    className={`option-chip ${selectedOptionIndex === optionIndex ? "selected" : ""}`}
                    onClick={() => setSelectedOptionIndex(optionIndex)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {!readOnly && (
        <div className="option-bank">
          <div className="option-bank-header">
            <h4>All options</h4>
            <button
              type="button"
              className="ghost-button"
              disabled={readOnly || selectedOptionIndex === null}
              onClick={() => assignOption(null)}
            >
              Unassign
            </button>
          </div>
          <div className="option-grid">
            {options.map((option, optionIndex) => (
              <button
                type="button"
                key={`option-${optionIndex}`}
                className={`option-card ${selectedOptionIndex === optionIndex ? "selected" : ""}`}
                onClick={() => setSelectedOptionIndex(optionIndex)}
              >
                <span className="option-index">{optionIndex + 1}</span>
                <span className="option-text">{option.trim() || "Untitled option"}</span>
                <span className="option-tier">
                  {safePlacements[optionIndex] === null ? "Unassigned" : `In ${tiers[safePlacements[optionIndex]!]}`}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!readOnly && selectedOptionIndex !== null && (
        <div className="assignment-sheet">
          <div className="selection-heading">
            <strong>{selectedText.trim() || `Option ${selectedOptionIndex + 1}`}</strong>
            <button type="button" className="ghost-button" onClick={() => setSelectedOptionIndex(null)}>Close</button>
          </div>
          <div className="assignment-actions">
            {tiers.map((tier, tierIndex) => (
              <button key={tierIndex} type="button" className="tier-assign-button" onClick={() => assignOption(tierIndex)}>
                {tier}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function AppContent() {
  const [mode, setMode] = useState<LandingMode>("landing");
  const [session, setSession] = useState<StoredSession | null>(null);
  const [sessionData, setSessionData] = useState<SessionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostPassword, setHostPassword] = useState("");
  const [hostUsername, setHostUsername] = useState("");
  const [gameMode, setGameMode] = useState<GameMode>("classic");
  const minimumPlayers = gameMode === "telephone" ? 3 : 2;
  const [hostPlayerCount, setHostPlayerCount] = useState(6);
  const [authoringSeconds, setAuthoringSeconds] = useState(0);
  const [secondsPerList, setSecondsPerList] = useState(0);
  const [predictionsPerList, setPredictionsPerList] = useState(1);
  const [joinRoomCode, setJoinRoomCode] = useState("");
  const [joinUsername, setJoinUsername] = useState("");
  const [authoringDraft, setAuthoringDraft] = useState<AuthoringDraft>(createDefaultDraft());
  const [peerAnswerDraft, setPeerAnswerDraft] = useState<Pick<AnswerView, "placements" | "starRating">>({
    placements: [],
    starRating: null
  });
  const [reviewPlayerId, setReviewPlayerId] = useState<string>("");
  const [reviewAnswerDraft, setReviewAnswerDraft] = useState<Pick<AnswerView, "placements" | "starRating">>({
    placements: [],
    starRating: null
  });
  const socketRef = useRef<Socket | null>(null);
  const authoringDirtyRef = useRef<symbol | null>(null);
  const peerDirtyRef = useRef<symbol | null>(null);
  const reviewDirtyRef = useRef<symbol | null>(null);
  const activePeerAuthorIdRef = useRef<string | null>(null);
  const activeReviewAuthorIdRef = useRef<string | null>(null);

  const updateAuthoringDraft = (updater: (draft: AuthoringDraft) => AuthoringDraft) => {
    authoringDirtyRef.current = Symbol();
    setAuthoringDraft((currentDraft) => ({
      ...updater(currentDraft),
      updatedAt: Date.now()
    }));
  };

  const updatePeerAnswerDraft = (
    updater: (draft: Pick<AnswerView, "placements" | "starRating">) => Pick<AnswerView, "placements" | "starRating">
  ) => {
    peerDirtyRef.current = Symbol();
    setPeerAnswerDraft((currentDraft) => updater(currentDraft));
  };

  const updateReviewAnswerDraft = (
    updater: (draft: Pick<AnswerView, "placements" | "starRating">) => Pick<AnswerView, "placements" | "starRating">
  ) => {
    reviewDirtyRef.current = Symbol();
    setReviewAnswerDraft((currentDraft) => updater(currentDraft));
  };

  const activeRefresh = useRef<{
    session: StoredSession;
    queued: boolean;
    stale: boolean;
    done: Promise<void>;
  } | null>(null);

  const refreshSession = async (candidate = session) => {
    if (!candidate) {
      setSessionData(null);
      return;
    }

    const current = activeRefresh.current;
    if (current && current.session.playerToken === candidate.playerToken && current.session.roomCode === candidate.roomCode) {
      // A burst of room events needs only one follow-up read.
      current.queued = true;
      return current.done;
    }

    const refresh = { session: candidate, queued: false, stale: false, done: Promise.resolve() };
    activeRefresh.current = refresh;
    const readSession = async (): Promise<void> => {
      refresh.queued = false;
      refresh.stale = false;
      try {
        const nextSession = await getSession(candidate);
        if (activeRefresh.current !== refresh) return;
        if (!refresh.stale) {
          setSessionData(nextSession);
          setError(null);
        }
      } catch (caughtError) {
        if (activeRefresh.current !== refresh) return;
        if (caughtError instanceof ApiError &&
            (caughtError.code === "PLAYER_SESSION_NOT_FOUND" || caughtError.code === "ROOM_NOT_FOUND")) {
          clearStoredSession();
          setSession(null);
          setSessionData(null);
          refresh.queued = false;
        }
        if (!refresh.queued) {
          setError(caughtError instanceof ApiError ? caughtError.message : "Could not reconnect to your game.");
        }
      }

      if (refresh.queued) return readSession();
      activeRefresh.current = null;
    };
    refresh.done = readSession();
    return refresh.done;
  };

  // A read started before this save may still contain the previous draft.
  const privateDraftSaved = () => {
    const refresh = activeRefresh.current;
    if (refresh) {
      refresh.stale = true;
      refresh.queued = true;
    }
  };

  useEffect(() => {
    const existing = loadStoredSession();
    if (!existing) {
      setLoading(false);
      return;
    }

    setSession(existing);
    void refreshSession(existing).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!session) {
      socketRef.current?.disconnect();
      socketRef.current = null;
      return;
    }

    const socket = io("/", { transports: ["websocket"] });
    socketRef.current = socket;

    socket.on("connect", () => {
      socket.emit("room:subscribe", {
        roomCode: session.roomCode,
        playerToken: session.playerToken
      });
    });

    socket.on("room:state", () => {
      void refreshSession(session);
    });

    socket.on("room:error", (payload: { error: string }) => {
      setError(payload.error);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [session?.playerToken, session?.roomCode]);

  useEffect(() => {
    if (sessionData?.view.kind !== "authoring") {
      authoringDirtyRef.current = null;
    } else {
      if (!authoringDirtyRef.current || sessionData.view.submitted) {
        authoringDirtyRef.current = null;
        setAuthoringDraft(sessionData.view.draft);
      }
    }
  }, [sessionData]);

  useEffect(() => {
    if (sessionData?.view.kind !== "peerAnswering" || !sessionData.view.answer) {
      activePeerAuthorIdRef.current = null;
      peerDirtyRef.current = null;
    } else {
      const authorId = sessionData.view.currentList?.authorId ?? null;
      if (authorId !== activePeerAuthorIdRef.current) {
        activePeerAuthorIdRef.current = authorId;
        peerDirtyRef.current = null;
        setPeerAnswerDraft({
          placements: [...sessionData.view.answer.placements],
          starRating: sessionData.view.answer.starRating
        });
      } else if (!peerDirtyRef.current) {
        setPeerAnswerDraft({
          placements: [...sessionData.view.answer.placements],
          starRating: sessionData.view.answer.starRating
        });
      }
    }
  }, [sessionData]);

  useEffect(() => {
    if (sessionData?.view.kind === "review") {
      const reviewView = sessionData.view;
      const mine = reviewView.answerOptions.find((answer) => answer.playerId === reviewView.editablePlayerId);
      if (!mine) {
        reviewDirtyRef.current = null;
        if (activeReviewAuthorIdRef.current !== reviewView.currentList.authorId) {
          activeReviewAuthorIdRef.current = reviewView.currentList.authorId;
          setReviewPlayerId(reviewView.answerOptions[0].playerId);
        }
        return;
      }
      const authorId = reviewView.currentList.authorId;
      if (authorId !== activeReviewAuthorIdRef.current) {
        activeReviewAuthorIdRef.current = authorId;
        reviewDirtyRef.current = null;
        setReviewAnswerDraft({
          placements: [...mine.placements],
          starRating: mine.starRating
        });
        setReviewPlayerId(mine.playerId);
      } else if (!reviewDirtyRef.current) {
        setReviewAnswerDraft({
          placements: [...mine.placements],
          starRating: mine.starRating
        });
      }
    }
  }, [sessionData]);

  const view = sessionData?.view;
  const canEditList = view?.kind === "authoring" && !view.submitted;
  const peerAuthorId = view?.kind === "peerAnswering" ? view.currentList?.authorId : null;
  const reviewId = view?.kind === "review" || view?.kind === "telephoneReview" ? view.reviewId : null;

  useAutosave(authoringDirtyRef, () => {
    if (!session || !canEditList) {
      return;
    }
    const draft = serializeDraftForAutosave(authoringDraft);
    if (draft.options.length && draft.tiers.length >= 2) {
      return saveOwnDraft(session, draft);
    }
  }, setError, [authoringDraft, session, canEditList], privateDraftSaved);

  useAutosave(peerDirtyRef, () => {
    if (session && peerAuthorId) {
      return savePeerAnswer(session, peerAuthorId, peerAnswerDraft);
    }
  }, setError, [peerAnswerDraft, session, peerAuthorId], privateDraftSaved);

  useAutosave(reviewDirtyRef, () => {
    if (session && reviewId) {
      return saveReviewAnswer(session, reviewId, reviewAnswerDraft);
    }
  }, setError, [reviewAnswerDraft, session, reviewId]);

  const persistNewSession = async (nextSession: StoredSession) => {
    saveStoredSession(nextSession);
    setSession(nextSession);
    await refreshSession(nextSession);
  };

  const handleHostAuthorization = async () => {
    setActionBusy(true);
    setError(null);
    try {
      await authorizeHost(hostPassword);
      setMode("hostSetup");
    } catch (caughtError) {
      setError(caughtError instanceof ApiError ? caughtError.message : "Could not verify the host password.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleCreateRoom = async () => {
    setActionBusy(true);
    setError(null);
    try {
      const nextSession = await createRoom(hostUsername, hostPlayerCount, predictionsPerList, authoringSeconds, secondsPerList, gameMode);
      await persistNewSession(nextSession);
    } catch (caughtError) {
      setError(caughtError instanceof ApiError ? caughtError.message : "Could not create room.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleJoinRoom = async () => {
    setActionBusy(true);
    setError(null);
    try {
      const nextSession = await joinRoom(joinRoomCode.toUpperCase(), joinUsername);
      await persistNewSession(nextSession);
    } catch (caughtError) {
      setError(caughtError instanceof ApiError ? caughtError.message : "Could not join room.");
    } finally {
      setActionBusy(false);
    }
  };

  const runRoomAction = async (action: () => Promise<unknown>, event: string) => {
    if (!session) {
      return;
    }
    setActionBusy(true);
    setError(null);
    try {
      await action();
      await refreshSession(session);
    } catch (caughtError) {
      setError(caughtError instanceof ApiError ? caughtError.message : "Something went wrong.");
    } finally {
      setActionBusy(false);
    }
  };

  const signOut = () => {
    activeRefresh.current = null;
    clearStoredSession();
    authoringDirtyRef.current = null;
    peerDirtyRef.current = null;
    reviewDirtyRef.current = null;
    activePeerAuthorIdRef.current = null;
    activeReviewAuthorIdRef.current = null;
    setSession(null);
    setSessionData(null);
    setMode("landing");
    setHostPassword("");
    setJoinRoomCode("");
    setJoinUsername("");
    setError(null);
  };

  const confirmReplay = () => {
    if (session && window.confirm("Start a new round with the currently connected players?")) {
      void runRoomAction(() => playAgain(session), "round:advanced");
    }
  };

  const currentReviewAnswer =
    sessionData?.view.kind === "review"
      ? sessionData.view.answerOptions.find((answer) => answer.playerId === reviewPlayerId) ?? sessionData.view.answerOptions[0]
      : null;
  const currentPeerList = sessionData?.view.kind === "peerAnswering" ? sessionData.view.currentList : null;

  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, [sessionData?.room.phase, currentPeerList?.authorId, reviewId]);

  if (loading) {
    return <div className="shell loading-shell">Reconnecting to your room...</div>;
  }

  if (session && !sessionData) {
    return (
      <main className="shell loading-shell">
        <p>{error ?? "Reconnecting to your room..."}</p>
        <button type="button" onClick={() => void refreshSession(session)}>Retry</button>
        <button type="button" onClick={signOut}>Leave room</button>
      </main>
    );
  }

  if (!session || !sessionData) {
    return (
      <main className={`shell landing-shell ${mode === "landing" ? "landing-home" : "landing-form"}`}>
        <section className="hero-card landing-hero">
          <div className="hero-copy-column">
            <div className="hero-badges">
              <span className="hero-badge">Realtime party game</span>
              <span className="hero-badge muted">2–{MAX_ROOM_PLAYERS} players</span>
            </div>
            <h1>The Tier List Game</h1>
            <p className="hero-copy">Build your list, guess your friends’ rankings, and compare the results live.</p>
            {mode === "landing" && (
              <div className="hero-actions">
                <button type="button" className="primary-button" onClick={() => setMode("hostPassword")}>
                  Host Game
                </button>
                <button type="button" className="secondary-button" onClick={() => setMode("join")}>
                  Join Game
                </button>
              </div>
            )}
          </div>
        </section>

        {mode !== "landing" && (
          <section className="flow-card landing-flow-card">
            <div className="flow-card-header">
              <div>
                <h2>
                  {mode === "hostPassword" && "Enter host password"}
                  {mode === "hostSetup" && "Set up your room"}
                  {mode === "join" && "Join a room"}
                </h2>
              </div>
            </div>

            {mode === "hostPassword" && (
              <div className="stack">
                <label className="field">
                  <span>Password</span>
                  <input
                    type="password"
                    value={hostPassword}
                    onChange={(event) => setHostPassword(event.target.value)}
                    placeholder="Enter host password"
                  />
                </label>
                <div className="row-actions">
                  <button type="button" className="ghost-button" onClick={() => setMode("landing")}>
                    Back
                  </button>
                  <button type="button" className="primary-button" onClick={handleHostAuthorization} disabled={actionBusy}>
                    Continue
                  </button>
                </div>
              </div>
            )}

            {mode === "hostSetup" && (
              <div className="stack">
                <label className="field">
                  <span>Host username</span>
                  <input
                    value={hostUsername}
                    onChange={(event) => setHostUsername(event.target.value)}
                    maxLength={20}
                    placeholder="Your display name"
                  />
                </label>
                <label className="field">
                  <span>Maximum players</span>
                  <input
                    type="number"
                    min={minimumPlayers}
                    max={MAX_ROOM_PLAYERS}
                    value={hostPlayerCount}
                    onChange={(event) => setHostPlayerCount(clamp(Number(event.target.value), minimumPlayers, MAX_ROOM_PLAYERS))}
                  />
                </label>
                <label className="field">
                  <span>Game mode</span>
                  <select value={gameMode} onChange={event => {
                    const mode = event.target.value as GameMode;
                    setGameMode(mode);
                    if (mode === "telephone") setHostPlayerCount(count => Math.max(count, 3));
                  }}>
                    <option value="classic">Classic</option>
                    <option value="chaos">Chaos Mode</option>
                    <option value="telephone">Telephone</option>
                    <option value="answerKey">Answer Key</option>
                  </select>
                  <small>
                    {gameMode === "telephone"
                      ? "3+ players. Write the items, rank someone else’s list blind, then give a third list a funny title."
                      : gameMode === "chaos"
                        ? "Everyone contributes at least 5 distinct ideas, then gets 5–10 random items to name and rank. The creation timer starts after the draw."
                        : gameMode === "answerKey"
                          ? "Pick a judge and an optional separate list creator in the lobby. Everyone else guesses the judge’s rankings."
                          : "Each player writes and ranks their own list."}
                  </small>
                </label>
                {gameMode === "answerKey" && (
                  <>
                    <TimerSetting label="Guessing timer" seconds={secondsPerList} onChange={setSecondsPerList} />
                    <small>All guessers start together. At zero, play continues until everyone submits or the host ends guessing.</small>
                  </>
                )}
                {gameMode !== "telephone" && gameMode !== "answerKey" && (
                  <>
                    <div className="timer-settings">
                      <TimerSetting label="Creation timer" seconds={authoringSeconds} onChange={setAuthoringSeconds} />
                      <TimerSetting label="Answer timer per list" seconds={secondsPerList} onChange={setSecondsPerList} />
                    </div>
                    <small>Each player gets a fresh countdown for each list they answer. At zero, play continues until everyone submits or the host ends the phase.</small>
                    <label className="field">
                      <span>Guesses per other player’s list</span>
                      <select value={predictionsPerList} onChange={(event) => setPredictionsPerList(Number(event.target.value))}>
                        <option value={0}>Off</option>
                        {[1, 2, 3, 4, 5].map(count => (
                          <option key={count} value={count}>{count} {count === 1 ? "guess" : "guesses"} per list</option>
                        ))}
                      </select>
                      <small>Each guess covers one item. Short lists may reduce the count for everyone.</small>
                    </label>
                  </>
                )}
                <div className="row-actions">
                  <button type="button" className="ghost-button" onClick={() => setMode("hostPassword")}>
                    Back
                  </button>
                  <button type="button" className="primary-button" onClick={handleCreateRoom} disabled={actionBusy}>
                    Create Room
                  </button>
                </div>
              </div>
            )}

            {mode === "join" && (
              <div className="stack">
                <label className="field">
                  <span>Room code</span>
                  <input
                    value={joinRoomCode}
                    onChange={(event) => setJoinRoomCode(event.target.value.toUpperCase().slice(0, 4))}
                    maxLength={4}
                    placeholder="ABCD"
                  />
                </label>
                <label className="field">
                  <span>Username</span>
                  <input
                    value={joinUsername}
                    onChange={(event) => setJoinUsername(event.target.value)}
                    maxLength={20}
                    placeholder="Your display name"
                  />
                </label>
                <div className="row-actions">
                  <button type="button" className="ghost-button" onClick={() => setMode("landing")}>
                    Back
                  </button>
                  <button type="button" className="primary-button" onClick={handleJoinRoom} disabled={actionBusy}>
                    Join Game
                  </button>
                </div>
              </div>
            )}

            {error && <p className="error-banner">{error}</p>}
          </section>
        )}
      </main>
    );
  }

  const phaseTimer = sessionData.room.timer;
  const chaos = sessionData.room.gameMode === "chaos";
  const telephone = sessionData.room.gameMode === "telephone";
  const onlineCount = sessionData.players.filter(player => player.connected).length;
  const roles = sessionData.room.answerKey;
  const judge = roles && sessionData.players.find(player => player.id === roles.judgeId);
  const creator = roles?.creatorId ? sessionData.players.find(player => player.id === roles.creatorId) : judge;
  const judging = sessionData.room.phase === "judging";
  const creatingOnly = roles && !judging && creator?.id !== judge?.id;
  const guessing = roles && view?.kind === "peerAnswering";
  const submittedGuesses = sessionData.players.filter(player => player.peerSubmittedCount > 0).length;
  const tierEditor = canEditList && (
    <div className="subpanel">
      <div className="subpanel-header">
        <h3>Tiers</h3>
        <button
          type="button"
          className="ghost-button"
          onClick={() =>
            updateAuthoringDraft((draft) => ({
              ...draft,
              tiers: [...draft.tiers, `Tier ${draft.tiers.length + 1}`]
            }))
          }
          disabled={authoringDraft.tiers.length >= (chaos ? authoringDraft.options.length : 10)}
        >
          Add tier
        </button>
      </div>
      {authoringDraft.tiers.map((tier, index) => (
        <div className="inline-editor" key={`tier-${index}`}>
          <input
            aria-label={`Tier ${index + 1}`}
            value={tier}
            maxLength={64}
            onChange={(event) =>
              updateAuthoringDraft((draft) => ({
                ...draft,
                tiers: draft.tiers.map((entry, tierIndex) => (tierIndex === index ? event.target.value : entry))
              }))
            }
          />
          <button
            type="button"
            className="ghost-button"
            onClick={() =>
              updateAuthoringDraft((draft) => {
                if (draft.tiers.length <= 2) {
                  return draft;
                }
                const tiers = draft.tiers.filter((_, tierIndex) => tierIndex !== index);
                const placements = draft.placements.map((placement) => {
                  if (placement === null) {
                    return null;
                  }
                  if (placement === index) {
                    return null;
                  }
                  return placement > index ? placement - 1 : placement;
                });
                return { ...draft, tiers, placements };
              })
            }
            disabled={authoringDraft.tiers.length <= 2}
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );

  return (
    <main className="shell room-shell">
      <header className="topbar room-topbar">
        <div className="room-title-block">
          <h1>Tier List Game</h1>
        </div>
        <div className="topbar-actions room-topbar-actions">
          <div className="room-status-pills">
            <span className="pill">{guessing ? "Guessing" : telephone && view?.kind === "concepts" ? "Write items" : formatPhaseLabel(sessionData.room.phase)}</span>
            {sessionData.view.kind !== "lobby" && <span className="pill room-code-pill">Room {sessionData.room.code}</span>}
          </div>
          <button type="button" className="ghost-button" onClick={signOut}>
            Leave room
          </button>
        </div>
      </header>

      {!sessionData.room.hostConnected && <span className="warning-badge">Host is disconnected. Progress is paused.</span>}
      {sessionData.view.kind === "lobby" && (
        <section className="panel lobby-panel">
          <div className="panel-header">
            <h2>Share the room code</h2>
            <strong className="lobby-code">{sessionData.room.code}</strong>
          </div>
          {chaos && (
            <div className="chaos-info">
              <h3>Chaos Mode</h3>
              <p>Everyone adds at least 5 distinct ideas to a shared pool. You’ll get 5–10 random items to turn into a tier list.</p>
            </div>
          )}
          {roles ? (
            <AnswerKeyLobby roles={roles} players={sessionData.players} host={sessionData.currentPlayer.isHost}
              busy={actionBusy} onChange={next => runRoomAction(() => setAnswerKeyRoles(session, next), "answerKey:roles")} />
          ) : telephone ? (
            <div className="chaos-info">
              <h3>Telephone · 3+ players</h3>
              <p>Write at least 5 items. Someone else ranks them blind, then a third player writes the title. Everyone gets a turn at each role.</p>
            </div>
          ) : (
            <>
              <p className="hint">
                {sessionData.room.predictionsPerList === 0
                  ? "Predictions are off for this room."
                  : sessionData.players.length === 1
                    ? `Predictions are on. Each player gets up to ${sessionData.room.predictionsPerList} per other player's list.`
                    : `Guesses per player with this group: up to ${sessionData.room.predictionsPerList * (sessionData.players.length - 1)}.`}
              </p>
              <p className="hint">
                Creation: {durationLabel(sessionData.room.authoringSeconds)} · Each peer list: {durationLabel(sessionData.room.secondsPerList)}
              </p>
            </>
          )}
          {sessionData.room.canStart ? (
            <button
              type="button"
              className="primary-button"
              onClick={() => runRoomAction(() => startGame(session), "game:start")}
              disabled={actionBusy}
            >
              Start Game
            </button>
          ) : (
            <p>{telephone && sessionData.players.length < 3
              ? "Telephone needs at least 3 players."
              : (roles ? onlineCount : sessionData.players.length) < 2 ? "Invite one more player to start."
              : roles && sessionData.currentPlayer.isHost ? "Choose a connected judge and list creator to start."
              : "Waiting for the host to start."}</p>
          )}
        </section>
      )}

      <details className="panel roster" key={sessionData.room.phase} open={sessionData.view.kind === "lobby"}>
        <summary>
          Players · {onlineCount} online
          {sessionData.view.kind === "lobby" && ` · ${sessionData.room.maxPlayers} seats`}
        </summary>
        <div className="player-grid">
          {sessionData.players.map((player) => (
            <article key={player.id} className="player-card">
              <div className="player-card-header">
                <span className={player.connected ? "presence online" : "presence"} aria-label={player.connected ? "Online" : "Offline"} />
                <strong>{player.username}</strong>
                {player.isHost && <span className="pill accent">Host</span>}
              </div>
              {!player.connected && <p>Offline</p>}
              {player.id === judge?.id && <p>Judge{judge.id === creator?.id && " · List creator"}</p>}
              {player.id === creator?.id && player.id !== judge?.id && <p>List creator</p>}
              {guessing && player.id !== judge?.id && <p>{player.peerSubmittedCount ? "Submitted" : "Guessing"}</p>}
              {sessionData.view.kind === "concepts" && <p>{player.ideasReady ? "Ready" : "Adding ideas"}</p>}
              {player.telephoneReady !== undefined && (
                <p>{player.telephoneReady ? "Ready" : view?.kind === "ranking" ? "Ranking" : "Writing a title"}</p>
              )}
              {!roles && !telephone && sessionData.view.kind !== "lobby" && sessionData.view.kind !== "concepts" && (
                <div className="player-card-stats">
                  <p>Own list: {player.selfSubmitted ? "Submitted" : "Not submitted"}</p>
                  <p>Peer answers: {player.peerSubmittedCount}/{player.peerTotalCount}</p>
                </div>
              )}
            </article>
          ))}
        </div>
      </details>

      {sessionData.view.kind === "concepts" && (
        <ConceptRound
          telephone={telephone}
          key={sessionData.view.phaseId}
          aiSession={sessionData.aiEnabled ? session : undefined}
          view={sessionData.view}
          playerCount={sessionData.players.length}
          busy={actionBusy}
          onReady={(phaseId, concepts) => runRoomAction(
            () => submitConcepts(session, phaseId, concepts),
            "concepts:submitted"
          )}
        />
      )}

      {(view?.kind === "ranking" || view?.kind === "titling") && (
        <TelephoneTurn
          key={view.phaseId}
          view={view}
          playerCount={sessionData.players.length}
          busy={actionBusy}
          onSave={draft => saveTelephone(session, view.phaseId, draft, false)}
          onError={setError}
          onSubmit={draft => runRoomAction(() => saveTelephone(session, view.phaseId, draft, true), "telephone:submitted")}
        />
      )}

      {view?.kind === "telephoneReview" && (
        <TelephoneReview
          view={view}
          host={sessionData.room.canAdvanceReview}
          busy={actionBusy}
          onAdvance={() => runRoomAction(() => advanceReview(session, view.reviewId), "review:advanced")}
          onReplay={confirmReplay}
        />
      )}

      {view?.kind === "answerKeyWaiting" && (
        <section className="panel stack">
          <p className="eyebrow">Answer Key</p>
          <h2>{judging ? `${judge?.username} is ranking the list` : `${creator?.username} is creating the list`}</h2>
          <p>{sessionData.currentPlayer.id === judge?.id
            ? "You’re the judge. Once the list is ready, rank it privately with your honest opinions."
            : `Once ${judge?.username} locks in their rankings, guess where they put every item. Faster submissions break ties.`}</p>
        </section>
      )}

      {view?.kind === "answerKeyResults" && judge && creator && (
        <AnswerKeyResults view={view} judge={judge.username} creator={creator.username}
          playerId={sessionData.currentPlayer.id} awards={sessionData.room.phase === "awards"}
          host={sessionData.currentPlayer.isHost} busy={actionBusy}
          onAdvance={() => runRoomAction(() => advanceReview(session), "review:advanced")}
          onReplay={confirmReplay} />
      )}

      {phaseTimer && (
        <PhaseClock
          key={phaseTimer.id}
          timer={phaseTimer}
          guessing={Boolean(guessing)}
          creating={sessionData.view.kind === "authoring"}
          finished={sessionData.view.kind === "authoring" ? sessionData.view.submitted : !currentPeerList}
          host={sessionData.currentPlayer.isHost}
          busy={actionBusy}
          onAction={action => runRoomAction(
            () => controlTimer(session, phaseTimer.id, action),
            "timer:updated"
          )}
        />
      )}

      {sessionData.view.kind === "authoring" && (
        <section className="content-grid">
          <section className="panel">
            <div className="panel-header">
              <h2>{roles ? creatingOnly ? "Create the list" : "Set the answer key"
                : chaos ? "Name and rank your draw" : "Build your tier list"}</h2>
              {roles ? (
                <p className="hint">{creatingOnly
                  ? `Write the title, tiers, and items. ${judge?.username} will rank them, then you’ll get to guess.`
                  : "You’re the judge. Rank every item honestly so your friends can try to read your mind."}</p>
              ) : (
                <p className="hint">
                  {sessionData.view.readyCount}/{sessionData.view.totalCount} players have submitted.
                </p>
              )}
            </div>

            {sessionData.view.submitted ? (
              <div className="stack">
                <h3>Your list is in.</h3>
                <p>You are locked in for now. We'll move to peer answers when every player has submitted their own list.</p>
              </div>
            ) : (
              <div className="stack">
                {chaos && (
                  <div className="chaos-info">
                    <p className="eyebrow">Your draw · {sessionData.view.draft.options.length} items</p>
                    <ul className="chaos-items">
                      {sessionData.view.draft.options.map(item => <li key={item}>{item}</li>)}
                    </ul>
                    <p>Choose a theme that fits these items. Give the list a title and rank each one below.</p>
                  </div>
                )}
                {!judging && (
                  <>
                    <label className="field">
                      <span>Tier list title</span>
                      <input
                        placeholder={chaos ? "What are you ranking them by?" : undefined}
                        value={authoringDraft.title}
                        onChange={(event) => updateAuthoringDraft((draft) => ({ ...draft, title: event.target.value }))}
                        maxLength={80}
                      />
                    </label>

                    {sessionData.aiEnabled && (
                      <Suggestions session={session} kind="title" options={authoringDraft.options}
                        onApply={title => updateAuthoringDraft(draft => ({ ...draft, title }))} />
                    )}
                    {chaos ? (
                      <details className="chaos-tiers">
                        <summary>Customize tiers</summary>
                        {tierEditor}
                      </details>
                    ) : (
                      <div className="builder-grid">
                        {tierEditor}
                        <div className="subpanel">
                          <div className="subpanel-header">
                            <h3>Options</h3>
                            <button
                              type="button"
                              className="ghost-button"
                              onClick={() =>
                                updateAuthoringDraft((draft) => ({
                                  ...draft,
                                  options: [...draft.options, ""],
                                  placements: [...draft.placements, null]
                                }))
                              }
                              disabled={authoringDraft.options.length >= 100}
                            >
                              Add option
                            </button>
                          </div>
                          {sessionData.aiEnabled && (
                            <Suggestions session={session} kind="items" title={authoringDraft.title}
                              available={100 - authoringDraft.options.filter(option => option.trim()).length}
                              onApply={items => updateAuthoringDraft(draft => {
                                const options = [...draft.options];
                                const placements = [...draft.placements];
                                for (const item of items) {
                                  const blank = options.findIndex(option => !option.trim());
                                  const index = blank < 0 ? options.length : blank;
                                  options[index] = item;
                                  placements[index] = null;
                                }
                                return { ...draft, options, placements };
                              })} />
                          )}
                          {authoringDraft.options.map((option, index) => (
                            <div className="inline-editor" key={`option-${index}`}>
                              <textarea
                                aria-label={`Option ${index + 1}`}
                                value={option}
                                maxLength={120}
                                rows={2}
                                onChange={(event) =>
                                  updateAuthoringDraft((draft) => ({
                                    ...draft,
                                    options: draft.options.map((entry, optionIndex) => (optionIndex === index ? event.target.value : entry))
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="ghost-button"
                                onClick={() =>
                                  updateAuthoringDraft((draft) => ({
                                    ...draft,
                                    options: draft.options.filter((_, optionIndex) => optionIndex !== index),
                                    placements: draft.placements.filter((_, placementIndex) => placementIndex !== index)
                                  }))
                                }
                                disabled={authoringDraft.options.length <= authoringDraft.tiers.length}
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  </>
                )}
                {!creatingOnly && <TierBoardEditor
                  title={authoringDraft.title || "Untitled tier list"}
                  tiers={authoringDraft.tiers}
                  options={authoringDraft.options}
                  placements={authoringDraft.placements}
                  onChange={(placements) => updateAuthoringDraft((draft) => ({ ...draft, placements }))}
                />}

                <button
                  type="button"
                  className="primary-button"
                  onClick={() =>
                    runRoomAction(
                      () => submitOwnDraft(session, normalizeDraft(authoringDraft as TierListDraftPayload)),
                      "tierlist:submitted"
                    )
                  }
                  disabled={actionBusy}
                >
                  {roles ? creatingOnly ? "Send to judge" : "Lock in answer key" : "Submit Tier List"}
                </button>
              </div>
            )}
          </section>
        </section>
      )}

      {sessionData.view.kind === "peerAnswering" && (
        <section className="content-grid">
          <section className="panel">
            <div className="panel-header">
              <div>
                {roles ? (
                  <>
                    <p className="eyebrow">Answer Key · {submittedGuesses} of {sessionData.players.length - 1} submitted</p>
                    <h2>{sessionData.currentPlayer.id === judge?.id ? "Your answer key is locked"
                      : sessionData.view.waiting ? "Guesses locked in" : `Match ${judge?.username}’s rankings`}</h2>
                  </>
                ) : (
                  <>
                    <p className="eyebrow">Rank your friends’ lists</p>
                    <h2>{sessionData.view.completedCount} of {sessionData.view.totalCount} lists ranked</h2>
                  </>
                )}
              </div>
            </div>

            {sessionData.view.waiting || !sessionData.view.currentList || !sessionData.view.answer ? (
              <p>{roles ? "Waiting for the remaining guesses. We’ll reveal the key together."
                : "You're caught up. Waiting for everyone else to finish their current submissions."}</p>
            ) : (
              <div className="stack">
                <TierBoardEditor
                  title={sessionData.view.currentList.title}
                  eyebrowLabel={roles ? "Guess where the judge put every item" : `${sessionData.view.currentList.authorUsername}'s tier list`}
                  tiers={sessionData.view.currentList.tiers}
                  options={sessionData.view.currentList.options}
                  placements={peerAnswerDraft.placements}
                  onChange={(placements) => updatePeerAnswerDraft((draft) => ({ ...draft, placements }))}
                />

                {roles ? (
                  <p className="hint">Closer guesses earn more points. Submit quickly to win a tie. Guesses lock on submission.</p>
                ) : (
                  <section className="panel mini-panel">
                    <p className="eyebrow">How much did you like this list?</p>
                    <StarList
                      starRating={peerAnswerDraft.starRating}
                      onChange={(value) => updatePeerAnswerDraft((draft) => ({ ...draft, starRating: value }))}
                    />
                  </section>
                )}

                <button
                  type="button"
                  className="primary-button"
                  onClick={() =>
                    runRoomAction(
                      () => submitPeerAnswer(session, currentPeerList!.authorId, peerAnswerDraft),
                      "peer:submitted"
                    )
                  }
                  disabled={actionBusy}
                >
                  {roles ? "Submit guesses" : "Submit Answer"}
                </button>
              </div>
            )}
            {roles && sessionData.currentPlayer.isHost && !phaseTimer && view?.kind === "peerAnswering" && (
              <button type="button" className="ghost-button end-guessing" disabled={actionBusy} onClick={() => {
                if (window.confirm(endGuessingMessage)) {
                  void runRoomAction(() => controlTimer(session, view.phaseId, "end"), "timer:updated");
                }
              }}>End guessing</button>
            )}
          </section>
        </section>
      )}

      {sessionData.view.kind === "predictions" && (
        <section className="panel prediction-panel">
          <div className="panel-header">
            <p className="eyebrow">Your guess</p>
            <span className="pill" aria-live="polite">{sessionData.view.completed} / {sessionData.view.total} answered</span>
          </div>
          {sessionData.view.prompt ? (
            <PredictionQuestion
              key={sessionData.view.prompt.id}
              prompt={sessionData.view.prompt}
              busy={actionBusy}
              onPick={(id, tier) => runRoomAction(() => submitPrediction(session, id, tier), "prediction:submitted")}
            />
          ) : (
            <div className="stack">
              <h2>Your guesses are in.</h2>
              <p>{sessionData.view.ready} of {sessionData.players.length} players finished. Review starts when everyone is ready.</p>
            </div>
          )}
        </section>
      )}

      {sessionData.view.kind === "review" && (
        <section className="content-grid">
          <section className="panel">
            <div className="panel-header">
              <div>
                <p className="eyebrow">Review {sessionData.view.reviewIndex + 1} of {sessionData.view.totalReviews}</p>
                <h2>{sessionData.view.currentList.title}</h2>
              </div>
              <p className="hint">
                {sessionData.view.editablePlayerId
                  ? "You can edit your answer until the host moves on."
                  : "Your answer was skipped when time ended. You can view the submitted rankings."}
              </p>
            </div>

            <div className="stack">
              <label className="field">
                <span>Visible answer</span>
                <select value={reviewPlayerId} onChange={(event) => setReviewPlayerId(event.target.value)}>
                  {sessionData.view.answerOptions.map((answer) => (
                    <option key={answer.playerId} value={answer.playerId}>
                      {answer.username}
                    </option>
                  ))}
                </select>
              </label>

              {currentReviewAnswer && (
                <TierBoardEditor
                  title={sessionData.view.currentList.title}
                  selectedPlayerName={currentReviewAnswer.username}
                  tiers={sessionData.view.currentList.tiers}
                  options={sessionData.view.currentList.options}
                  placements={
                    reviewPlayerId === sessionData.view.editablePlayerId
                      ? reviewAnswerDraft.placements
                      : currentReviewAnswer.placements
                  }
                  readOnly={reviewPlayerId !== sessionData.view.editablePlayerId}
                  onChange={(placements) => updateReviewAnswerDraft((draft) => ({ ...draft, placements }))}
                />
              )}

              {sessionData.view.editablePlayerId && reviewPlayerId === sessionData.view.editablePlayerId ? (
                <section className="panel mini-panel">
                  <p className="eyebrow">Your final rating</p>
                  {sessionData.view.currentList.authorId === sessionData.currentPlayer.id ? (
                    <p>You wrote this list, so there's no star rating for your own answer.</p>
                  ) : (
                    <StarList
                      starRating={reviewAnswerDraft.starRating}
                      onChange={(value) => updateReviewAnswerDraft((draft) => ({ ...draft, starRating: value }))}
                    />
                  )}
                </section>
              ) : sessionData.view.editablePlayerId ? (
                <p className="hint">Select your name to edit your answer.</p>
              ) : null}

              {sessionData.room.canAdvanceReview && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => runRoomAction(() => advanceReview(session), "review:advanced")}
                  disabled={actionBusy}
                >
                  Next Tier List
                </button>
              )}
            </div>
          </section>
        </section>
      )}

      {sessionData.view.kind === "awards" && (
        <section className="content-grid">
          <section className="panel results-panel">
            <div className="panel-header">
              <div>
                <p className="eyebrow">Awards</p>
                <h2>The results are in.</h2>
              </div>
              <p className="hint">Agreement is based on average tier-distance across every final answer.</p>
            </div>

            <div className="award-grid">
              {sessionData.view.awards.bestPredictors.length > 0 && (
                <article className="award-card">
                  <h3>Best Predictor</h3>
                  <p>{sessionData.view.awards.bestPredictors.map(winner => winner.username).join(" & ")}</p>
                  <strong className="winner-score">{sessionData.view.awards.bestPredictors[0].score.toFixed(1)} / 100</strong>
                  <details className="tie-rules">
                    <summary>How ties work</summary>
                    <p>The player with more exact guesses wins. If still tied, the higher minimum score wins. Players who still tie share the award.</p>
                  </details>
                </article>
              )}
              <article className="award-card">
                <h3>Most Liked Tier List</h3>
                {sessionData.view.awards.mostLikedTierList ? (
                  <p>
                    {sessionData.view.awards.mostLikedTierList.authorUsername} - {sessionData.view.awards.mostLikedTierList.title} -{" "}
                    {sessionData.view.awards.mostLikedTierList.averageStars.toFixed(2)} stars
                  </p>
                ) : (
                  <p>No rating data yet.</p>
                )}
              </article>
              <article className="award-card">
                <h3>Most Controversial Tier List</h3>
                {sessionData.view.awards.mostControversialTierList ? (
                  <p>
                    {sessionData.view.awards.mostControversialTierList.authorUsername} -{" "}
                    {sessionData.view.awards.mostControversialTierList.title} -{" "}
                    {scorePercent(sessionData.view.awards.mostControversialTierList.score)}
                  </p>
                ) : (
                  <p>No data available.</p>
                )}
              </article>
              <article className="award-card">
                <h3>Most Agreeable Tier List</h3>
                {sessionData.view.awards.mostAgreeableTierList ? (
                  <p>
                    {sessionData.view.awards.mostAgreeableTierList.authorUsername} -{" "}
                    {sessionData.view.awards.mostAgreeableTierList.title} -{" "}
                    {scorePercent(1 - sessionData.view.awards.mostAgreeableTierList.score)}
                  </p>
                ) : (
                  <p>No data available.</p>
                )}
              </article>
            </div>

            <div className="results-columns">
              <section className="subpanel">
                <h3>Players who agreed the most</h3>
                <ol>
                  {sessionData.view.awards.mostAlignedPairs.map((pair) => (
                    <li key={`${pair.playerAId}-${pair.playerBId}`}>
                      {pair.playerAUsername} + {pair.playerBUsername} - {scorePercent(pair.score)}
                    </li>
                  ))}
                </ol>
              </section>
              <section className="subpanel">
                <h3>Players who disagreed the most</h3>
                <ol>
                  {sessionData.view.awards.mostDifferentPairs.map((pair) => (
                    <li key={`${pair.playerAId}-${pair.playerBId}`}>
                      {pair.playerAUsername} + {pair.playerBUsername} - {scorePercent(pair.score)}
                    </li>
                  ))}
                </ol>
              </section>
            </div>

            {sessionData.currentPlayer.isHost && (
              <button
                type="button"
                className="primary-button"
                onClick={confirmReplay}
                disabled={actionBusy}
              >
                Play Again
              </button>
            )}
          </section>
        </section>
      )}

      {sessionData.view.kind === "awards" && sessionData.view.predictionScore && (
        <section className="panel prediction-panel recap-panel">
          <div className="panel-header">
            <div>
              <p className="eyebrow">Prediction recap</p>
              <h2>Your guesses vs. submitted answers</h2>
            </div>
            <span className="pill">{sessionData.view.predictionScore.score.toFixed(1)} / 100 · {sessionData.view.predictionScore.exact} exact</span>
          </div>
          <p className="hint">Guesses use the answers submitted before review. Exact matches earn 100 points. Each tier off costs an equal share of those points.</p>
          <div className="prediction-results">
            {sessionData.view.predictions.map((result, index) => (
              <article className="award-card" key={index}>
                <p className="eyebrow">{result.author} · {result.title}</p>
                <h3>{result.item}</h3>
                <div className="guess-comparison">
                  <p>Your guess <strong>{result.guess}</strong></p>
                  <p>{result.target} picked <strong>{result.actual}</strong></p>
                </div>
                <p>{result.distance === 0 ? "Exact match" : `${result.distance} ${result.distance === 1 ? "tier" : "tiers"} off`} · {result.score.toFixed(1)} points</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {error && <p className="error-banner fixed-error">{error}</p>}
    </main>
  );
}

function TelephoneTurn({ view, playerCount, busy, onSave, onError, onSubmit }: {
  view: Extract<SessionResponse["view"], { kind: "ranking" | "titling" }>;
  playerCount: number;
  busy: boolean;
  onSave: (draft: TelephoneDraft) => Promise<unknown>;
  onError: (message: string) => void;
  onSubmit: (draft: TelephoneDraft) => void;
}) {
  // The parent keys this component by phase so room updates preserve local edits.
  const dirty = useRef<symbol | null>(null);
  const [placements, setPlacements] = useState(view.placements);
  const [title, setTitle] = useState(view.title);
  const ranking = view.kind === "ranking";
  const draft = ranking ? { placements } : { title };
  const remaining = placements.filter(tier => tier === null).length;
  useAutosave(dirty, () => {
    if (!view.ready && !busy) return onSave(draft);
  }, onError, [placements, title, view.ready, busy]);

  return (
    <section className="panel stack telephone-panel">
      <div className="panel-header">
        <p className="eyebrow">Telephone · {ranking ? 2 : 3} of 3</p>
        <span className="pill">{view.readyCount} / {playerCount} ready</span>
      </div>
      {view.ready ? (
        <>
          <h2>{ranking ? "Rankings locked in" : "Title locked in"}</h2>
          <p>{ranking
            ? "Someone else gets to name your rankings. Once everyone is ready, you’ll get a different list to title."
            : "When everyone’s ready, we’ll reveal the lists one at a time."}</p>
        </>
      ) : (
        <>
          <div>
            <h2>{ranking ? "Rank these blind" : "Write the punchline"}</h2>
            <p>{ranking
              ? "Go with your gut. Someone else will decide what you were ranking."
              : "These rankings are locked. Give them a title the ranker won’t see coming."}</p>
          </div>
          <TierBoardEditor
            title=""
            hideHeader
            tiers={view.tiers}
            options={view.options}
            placements={placements}
            readOnly={!ranking || busy}
            onChange={next => {
              dirty.current = Symbol();
              setPlacements(next);
            }}
          />
          {ranking ? (
            <p className="hint" role="status">{remaining
              ? remaining + " left to rank. Pick an item, then tap its tier."
              : "Everything’s ranked. Pass it on when you’re ready."}</p>
          ) : (
            <label className="field">
              <span>Tier list title</span>
              <input
                value={title}
                maxLength={80}
                disabled={busy}
                placeholder="Things I’d bring to a first date"
                onChange={event => {
                  dirty.current = Symbol();
                  setTitle(event.target.value);
                }}
              />
            </label>
          )}
          <button type="button" className="primary-button"
            disabled={busy || (ranking ? remaining > 0 : !title.trim())}
            onClick={() => onSubmit(draft)}>
            {ranking ? "Pass my rankings" : "Submit title"}
          </button>
        </>
      )}
    </section>
  );
}

function TelephoneReview({ view, host, busy, onAdvance, onReplay }: {
  view: Extract<SessionResponse["view"], { kind: "telephoneReview" }>;
  host: boolean;
  busy: boolean;
  onAdvance: () => void;
  onReplay: () => void;
}) {
  const revealed = view.title !== null;
  const finished = revealed && view.reviewIndex + 1 === view.totalReviews;
  return (
    <section className="panel stack telephone-panel">
      <div className="panel-header">
        <p className="eyebrow">Telephone · Review</p>
        <span className="pill">List {view.reviewIndex + 1} of {view.totalReviews}</span>
      </div>
      <dl className="telephone-credits">
        <div><dt>Items by</dt><dd>{view.itemWriter}</dd></div>
        <div className="ranker"><dt>Ranked by</dt><dd>{view.ranker}</dd></div>
        <div><dt>Title by</dt><dd>{view.titleWriter}</dd></div>
      </dl>
      <div className="telephone-title" aria-live="polite">
        {revealed ? <h2>{view.title}</h2> : <p>What did {view.ranker} think they were ranking?</p>}
      </div>
      <TierBoardEditor title="" hideHeader readOnly tiers={view.tiers} options={view.options} placements={view.placements} />
      {host ? (
        <button type="button" className="primary-button" disabled={busy}
          onClick={finished ? onReplay : onAdvance}>
          {finished ? "Play Again" : revealed ? "Next Tier List" : "Reveal title"}
        </button>
      ) : (
        <p className="hint">{finished ? "All titles revealed!" : revealed
          ? "Waiting for the host to show the next list."
          : "The host will reveal the title."}</p>
      )}
    </section>
  );
}

function durationLabel(seconds: number) {
  if (!seconds) {
    return "Off";
  }
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sec`;
}

function ConceptRound({ aiSession, telephone, view, playerCount, busy, onReady }: {
  telephone: boolean;
  aiSession?: StoredSession;
  view: Extract<SessionResponse["view"], { kind: "concepts" }>;
  playerCount: number;
  busy: boolean;
  onReady: (phaseId: string, concepts: string[]) => Promise<void>;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    setText("");
  }, [view.ready, view.concepts.length]);

  const ideas = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const tooLong = ideas.some(idea => idea.length > 120);
  const total = new Set([...view.concepts, ...ideas].map(idea => idea.replace(/\s+/g, " ").toLowerCase())).size;
  const tooMany = total > 100 || ideas.length > 100;
  const remaining = Math.max(0, 5 - total);
  const waiting = view.ready;

  return (
    <section className="panel stack chaos-panel">
      <div className="panel-header">
        <p className="eyebrow">{telephone ? "Telephone · 1 of 3" : "Chaos Mode"}</p>
        <span className="pill">{view.readyCount} / {playerCount} ready</span>
      </div>
      <h2>{waiting ? "You’re ready." : telephone ? "Write the items" : "Fill the idea pool"}</h2>
      {telephone ? (
        <p>{waiting
          ? "Once everyone is ready, you’ll get someone else’s items to rank."
          : "Write at least 5 distinct items. Your list stays together. Leave the title to someone else."}</p>
      ) : (
        <>
          <p>{waiting
            ? "Your draw will appear here as soon as everyone is ready."
            : "Add as many funny or interesting ideas as you can think of. Anything goes."}</p>
          <div className="chaos-info" role="status">
            <strong>{view.poolSize} distinct {view.poolSize === 1 ? "idea" : "ideas"} in the pool</strong>
            <p>{remaining
              ? `Add ${remaining} more distinct ${remaining === 1 ? "idea" : "ideas"} to mark yourself ready.`
              : "When everyone is ready, you’ll each get 5–10 random items to name and rank."}</p>
          </div>
        </>
      )}
      {!waiting && (
        <>
          <label className="field">
            <span>One idea per line</span>
            <textarea
              rows={6}
              value={text}
              onChange={event => setText(event.target.value)}
              placeholder={"An angry goose\nAirport sushi\nThe last slice of pizza"}
              disabled={busy}
            />
            <small>{total} / 100 ideas · 120 characters each</small>
          </label>
          {aiSession && (
            <Suggestions session={aiSession} kind="items" disabled={busy}
              available={100 - Math.max(total, ideas.length)}
              onApply={items => setText(current => [current.trimEnd(), ...items].filter(Boolean).join("\n"))} />
          )}
          {tooLong && <p role="alert">Keep each idea to 120 characters or fewer.</p>}
          {tooMany && <p role="alert">You can add up to 100 ideas per round.</p>}
          <button
            type="button"
            className="primary-button"
            disabled={busy || tooLong || tooMany || remaining > 0}
            onClick={() => onReady(view.phaseId, ideas)}
          >
            {telephone ? "Pass my list" : "Submit ideas and mark ready"}
          </button>
        </>
      )}
      {view.concepts.length > 0 && (
        <details>
          <summary>Your submitted ideas ({view.concepts.length})</summary>
          <ul>{view.concepts.map(idea => <li key={idea}>{idea}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

function TimerSetting({ label, seconds, onChange }: {
  label: string;
  seconds: number;
  onChange: (seconds: number) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={seconds} onChange={event => onChange(Number(event.target.value))}>
        {[0, 15, 30, 45, 60, 120, 180, 300, 600, 900, 1200, 1800, 3600].map(value => (
          <option key={value} value={value}>{durationLabel(value)}</option>
        ))}
      </select>
    </label>
  );
}

function PhaseClock({ timer, creating, guessing, finished, host, busy, onAction }: {
  guessing: boolean;
  timer: PhaseTimer;
  creating: boolean;
  finished: boolean;
  host: boolean;
  busy: boolean;
  onAction: (action: "extend" | "end") => void;
}) {
  const [now, setNow] = useState(timer.serverNow);
  useEffect(() => {
    // A fresh snapshot resynchronizes the display after reconnects and backgrounding.
    const offset = timer.serverNow - Date.now();
    setNow(timer.serverNow);
    const interval = window.setInterval(() => setNow(Date.now() + offset), 500);
    return () => window.clearInterval(interval);
  }, [timer.serverNow]);

  const overdue = timer.active.filter(player => player.deadline <= now);
  const nearest = Math.min(...timer.active.map(player => player.deadline));
  const deadline = finished || timer.deadline === null ? nearest : timer.deadline;
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const label = guessing ? "Guessing" : creating ? "List creation" : finished ? "Earliest active list" : "This list";

  const endPhase = () => {
    const message = guessing ? endGuessingMessage : creating
      ? "End list creation for everyone? Complete saved lists will be included. Unfinished lists will be skipped."
      : "End answering for everyone, including later lists? Complete saved rankings with a star rating will count. Unfinished answers will be skipped.";
    if (window.confirm(message)) {
      onAction("end");
    }
  };

  return (
    <>
      <div className={`phase-clock clock-line${seconds <= 10 ? " clock-warning" : ""}`}>
        <strong>{label}</strong>
        <span role="timer" aria-label={label}>{clock}</span>
      </div>
      {seconds === 0 && !finished && (
        <p role="status" className="hint">Time’s up. You can keep editing until the host ends the phase.</p>
      )}
      {host && (
        <section className="timer-controls" aria-label="Host timer controls">
          <p className="hint">
            {overdue.length
              ? `Out of time: ${overdue.map(player => player.username).join(", ")}`
              : `${timer.active.length} still working`}
          </p>
          <div className="timer-actions">
            <button type="button" className="ghost-button" disabled={busy} onClick={() => onAction("extend")}>
              {creating || guessing ? "+1 min" : "+1 min to active lists"}
            </button>
            <button type="button" className="ghost-button" disabled={busy} onClick={endPhase}>
              End phase
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function PredictionQuestion({ prompt, busy, onPick }: {
  prompt: PredictionPrompt;
  busy: boolean;
  onPick: (id: string, tier: number) => void;
}) {
  return (
    <div className="stack">
      <p className="hint">{prompt.author}’s list · {prompt.title}</p>
      <h2 aria-live="polite">Where did {prompt.target} rank <span className="guess-item">“{prompt.item}”</span>?</h2>
      <div className="prediction-tiers">
        {prompt.tiers.map((tier, index) => (
          <button
            type="button"
            className="tier-assign-button"
            key={tier}
            disabled={busy}
            onClick={() => onPick(prompt.id, index)}
          >
            {tier}
          </button>
        ))}
      </div>
      <p className="hint">Tap once to submit. Closer guesses earn more points.</p>
    </div>
  );
}

export function App() {
  return <AppContent />;
}
