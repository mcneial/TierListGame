import { useRef, useState, type ReactNode } from "react";
import { ApiError, playTitleFight } from "./api";
import { useAutosave } from "./useAutosave";
import type { SessionResponse, StoredSession, TitleFightResult } from "./types";

export function TitleFightTurn({ view, session, playerId, voting, judge, isJudge, playerCount, busy, board, onRefresh }: {
  view: Extract<SessionResponse["view"], { kind: "titleFight" }>;
  session: StoredSession;
  playerId: string;
  voting: boolean;
  judge: string;
  isJudge: boolean;
  playerCount: number;
  busy: boolean;
  board: ReactNode;
  onRefresh: () => Promise<void>;
}) {
  const [title, setTitle] = useState(view.draft);
  const [choice, setChoice] = useState(view.vote);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = useRef<symbol | null>(null);
  const locked = voting ? Boolean(view.vote) : view.readyIds.includes(playerId);
  const disabled = busy || saving || locked || isJudge;

  useAutosave(dirty, () => {
    if (!voting && !disabled) return playTitleFight(session, view.phaseId, { action: "draft", title });
  }, setError, [title, disabled, voting]);

  const submit = async () => {
    if (disabled || (voting ? !choice : !title.trim())) return;
    setSaving(true);
    setError("");
    dirty.current = null;
    try {
      await playTitleFight(session, view.phaseId, voting
        ? { action: "vote", choiceId: choice! }
        : { action: "bluff", title });
      await onRefresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Couldn’t submit. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const heading = isJudge
    ? voting ? "Which title will they pick?" : "Players are writing decoys"
    : voting ? locked ? "Vote locked in" : `Which title did ${judge} write?`
    : locked ? "Decoy locked in" : "Write a convincing fake title";
  return (
    <section className="panel stack telephone-panel fight-panel">
      <div className="panel-header">
        <p className="eyebrow">Title Fight · {voting ? "Vote" : "Bluff"}</p>
        <span className="pill" aria-live="polite">{view.readyIds.length} / {playerCount - 1} {voting ? "votes" : "titles"}</span>
      </div>
      <div>
        <h2>{heading}</h2>
        <p className="hint">{isJudge
          ? "As judge, you earn 100 points each time someone picks your title."
          : locked ? "Waiting for everyone to finish."
          : voting ? "Spot the real title for 100 points. Your own decoy is left off your ballot."
          : `Match ${judge}’s rankings. Each player you fool earns you 100 points.`}</p>
      </div>
      {board}
      {!isJudge && (locked ? (
        <div className="chaos-info">
          <strong>{voting ? "Your vote" : "Your decoy"}</strong>
          <p>{voting ? view.choices.find(entry => entry.id === view.vote)?.title : view.draft}</p>
        </div>
      ) : (
        <form className="stack" onSubmit={event => { event.preventDefault(); void submit(); }}>
          {voting ? (
            <fieldset className="fight-ballot" disabled={disabled}>
              <legend>Pick the original title</legend>
              {view.choices.map(entry => (
                <label key={entry.id} className={entry.id === choice ? "selected" : ""}>
                  <input type="radio" name="title" value={entry.id} checked={entry.id === choice}
                    onChange={() => { setChoice(entry.id); setError(""); }} />
                  <span>{entry.title}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <label className="field">
              <span>Your decoy title</span>
              <input value={title} maxLength={80} required disabled={saving} autoComplete="off"
                placeholder="What would explain these rankings?"
                onChange={event => { dirty.current = Symbol(); setTitle(event.target.value); setError(""); }} />
            </label>
          )}
          {error && <p className="error-banner" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={disabled || (voting ? !choice : !title.trim())}>
            {voting ? "Lock in vote" : "Submit decoy"}
          </button>
        </form>
      ))}
    </section>
  );
}

function names(entries: TitleFightResult[]) {
  return entries.map(entry => entry.username).join(", ");
}

export function TitleFightResults({ standings, playerId, awards, host, busy, board, onAdvance, onReturnToLobby }: {
  standings: TitleFightResult[];
  playerId: string;
  awards: boolean;
  host: boolean;
  busy: boolean;
  board: ReactNode;
  onAdvance: () => void;
  onReturnToLobby: () => void;
}) {
  const original = standings.find(entry => entry.real)!;
  const decoys = standings.filter(entry => !entry.real).sort((a, b) => b.voters.length - a.voters.length);
  const winners = standings.filter(entry => entry.points === standings[0].points);
  const fooled = decoys[0].voters.length;
  const bestBluffs = decoys.filter(entry => entry.voters.length === fooled);
  return (
    <section className="panel stack telephone-panel key-results fight-panel">
      <p className="eyebrow">Title Fight · {awards ? "Awards" : "The reveal"}</p>
      {awards ? (
        <>
          <div className="award-grid">
            <article className="award-card">
              <p className="eyebrow">{winners.length > 1 ? "Co-champions" : "Title Fight champion"}</p>
              <h2>{names(winners)}</h2>
              <strong className="winner-score">{standings[0].points} points</strong>
            </article>
            {fooled > 0 && (
              <article className="award-card">
                <p className="eyebrow">Best bluff</p>
                <h2>{names(bestBluffs)}</h2>
                <p>{fooled} {fooled === 1 ? "player" : "players"} fooled{bestBluffs.length > 1 && " each"}</p>
              </article>
            )}
          </div>
          <table>
            <caption>Final standings</caption>
            <thead><tr><th>Player</th><th>Votes earned</th><th>Correct pick</th><th>Points</th></tr></thead>
            <tbody>
              {standings.map(entry => (
                <tr key={entry.playerId} className={entry.playerId === playerId ? "fight-me" : ""}>
                  <th scope="row">{entry.username}{entry.real && " · Judge"}</th>
                  <td>{entry.voters.length}</td>
                  <td>{entry.real ? "—" : entry.correct ? "Yes" : "No"}</td>
                  <td><strong>{entry.points}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">100 points per vote for your title, plus 100 for a correct pick. The judge earns points from votes alone.</p>
        </>
      ) : (
        <>
          <div className="chaos-info">
            <strong>Real title · {original.username}</strong>
            <h2>{original.title}</h2>
            <p>{original.voters.length ? `Guessed by ${original.voters.join(", ")}` : "Nobody guessed the real title."}</p>
          </div>
          <details className="fight-board" open>
            <summary>Judge’s rankings</summary>
            {board}
          </details>
          <h3>Who fooled whom?</h3>
          <div className="fight-decoys">
            {decoys.map(entry => (
              <article key={entry.playerId}>
                <p className="eyebrow">{entry.username} · {entry.voters.length * 100} bluff points</p>
                <h3>{entry.title}</h3>
                <p>{entry.voters.length ? `Fooled ${entry.voters.join(", ")}` : "No votes"}</p>
              </article>
            ))}
          </div>
        </>
      )}
      {host ? (
        <button type="button" className="primary-button" disabled={busy} onClick={awards ? onReturnToLobby : onAdvance}>
          {awards ? "Return to Lobby" : "Show awards"}
        </button>
      ) : <p className="hint">{awards ? "Waiting for the host to return to the lobby." : "The host will show the awards."}</p>}
    </section>
  );
}
