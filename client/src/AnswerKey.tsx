import { useState } from "react";
import type { AnswerKeyRoles, AnswerKeyScore, PlayerSummary, SessionResponse } from "./types";

export const endGuessingMessage = "End guessing for everyone? Only guesses already submitted will count.";

export function AnswerKeyLobby({ roles, players, host, busy, onChange, titleFight }: {
  titleFight?: boolean;
  roles: AnswerKeyRoles;
  players: PlayerSummary[];
  host: boolean;
  busy: boolean;
  onChange: (roles: AnswerKeyRoles) => void;
}) {
  const available = (id: string | null) => id === "random" || players.some(player => player.connected && player.id === id);
  const random = roles.judgeId === "random" || roles.creatorId === "random";
  const update = (changes: Partial<AnswerKeyRoles>) => {
    const { judgeId, creatorId } = { ...roles, ...changes };
    onChange({
      judgeId: available(judgeId) ? judgeId : null,
      creatorId: available(creatorId) ? creatorId : null
    });
  };
  const options = players.map(player => (
    <option key={player.id} value={player.id} disabled={!player.connected}>
      {player.username}{!player.connected && " (offline)"}
    </option>
  ));
  return (
    <section className="chaos-info">
      {titleFight ? (
        <>
          <h3>Title Fight · 3+ players</h3>
          <p>The judge creates and ranks one list. Everyone else sees the rankings, writes a decoy title and votes for the real one.</p>
          <p><strong>100 points</strong> for guessing right and for each player you fool. The judge earns 100 per correct guess.</p>
        </>
      ) : (
        <>
          <h3>Answer Key</h3>
          <p>The judge ranks one list in private. Everyone else guesses those rankings. Faster submissions break ties.</p>
        </>
      )}
      <div className="builder-grid">
        <label className="field">
          <span>Judge</span>
          <select disabled={!host || busy} value={roles.judgeId ?? ""} onChange={event => update({ judgeId: event.target.value || null })}>
            <option value="">{host ? "Choose a judge" : "Waiting for host"}</option>
            <option value="random">Random</option>
            {options}
          </select>
        </label>
        {!titleFight && <label className="field">
          <span>List creator</span>
          <select disabled={!host || busy} value={roles.creatorId ?? ""} onChange={event => update({ creatorId: event.target.value || null })}>
            <option value="">Same as judge</option>
            <option value="random">Random</option>
            {options}
          </select>
        </label>}
      </div>
      {random && (
        <p>{roles.creatorId === null
          ? "One random player will create and judge the list."
          : "Random roles are drawn at the start from connected players. The judge and creator will be different people."}</p>
      )}
      {roles.creatorId && (random || roles.creatorId !== roles.judgeId) && (
        <p>The creator writes the list, passes it to the judge, then plays as a guesser.</p>
      )}
    </section>
  );
}

function time(ms: number) {
  return `${(ms / 1000).toFixed(3)}s`;
}

function Award({ label, result }: { label: string; result: AnswerKeyScore }) {
  return (
    <article className="award-card" aria-label={label}>
      <p className="eyebrow">{label}</p>
      <h3>{result.username}</h3>
      <strong className="winner-score">{result.score.toFixed(2)} / 100</strong>
      <p>{result.exact} exact · {time(result.elapsedMs)}</p>
    </article>
  );
}

export function AnswerKeyResults({ view, judge, creator, playerId, awards, host, busy, onAdvance, onReturnToLobby }: {
  view: Extract<SessionResponse["view"], { kind: "answerKeyResults" }>;
  judge: string;
  creator: string;
  playerId: string;
  awards: boolean;
  host: boolean;
  busy: boolean;
  onAdvance: () => void;
  onReturnToLobby: () => void;
}) {
  const { standings, tiers, options, key } = view;
  const [selectedId, setSelectedId] = useState(playerId);
  const selected = standings.find(entry => entry.playerId === selectedId) ?? standings[0];
  const best = standings[0];
  const last = standings[standings.length - 1];
  return (
    <section className="panel stack key-results">
      <div>
        <p className="eyebrow">Answer Key · {awards ? "Awards" : "Review"}</p>
        <h2>{view.title}</h2>
        <p>Judged by {judge}{creator !== judge && ` · Created by ${creator}`}</p>
      </div>
      {!best && <p>No guesses were submitted. No awards this round.</p>}
      {awards && best && (
        <>
          <div className="award-grid">
            <Award label="Closest to the judge" result={best} />
            {standings.length > 1 && <Award label="Farthest off" result={last} />}
          </div>
          <p>Higher scores win. If scores tie, the earlier submission ranks higher.</p>
          <table>
            <caption>Final standings</caption>
            <thead><tr><th>Player</th><th>Score</th><th>Exact</th><th>Time</th></tr></thead>
            <tbody>
              {standings.map((entry, index) => (
                <tr key={entry.playerId}>
                  <th scope="row">{index + 1}. {entry.username}</th>
                  <td>{entry.score.toFixed(2)}</td>
                  <td>{entry.exact}/{options.length}</td>
                  <td>{time(entry.elapsedMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!awards && (
        <>
          {selected && (
            <>
              <label className="field">
                <span>Compare guesses</span>
                <select value={selected.playerId} onChange={event => setSelectedId(event.target.value)}>
                  {standings.map(entry => (
                    <option key={entry.playerId} value={entry.playerId}>{entry.username} · {entry.score.toFixed(2)} / 100</option>
                  ))}
                </select>
              </label>
              <div className="key-summary">
                <strong>{selected.score.toFixed(2)} / 100</strong>
                <span>{selected.exact}/{options.length} exact</span>
                <span>{time(selected.elapsedMs)}</span>
              </div>
            </>
          )}
          <table>
            <thead>
              <tr>
                <th>Item</th><th>Judge</th>
                {selected && <><th>Guess</th><th>Points</th></>}
              </tr>
            </thead>
            <tbody>
              {options.map((item, i) => (
                <tr key={i}>
                  <th scope="row">{item}</th>
                  <td>{tiers[key[i]]}</td>
                  {selected && (
                    <>
                      <td>{tiers[selected.placements[i]]}</td>
                      <td className={selected.points[i] === 100 ? "exact" : ""}>{Number(selected.points[i].toFixed(2))}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">An exact guess earns 100 points. Each tier off costs an equal share. Your score is the average across all items.</p>
        </>
      )}
      {host ? (
        <button type="button" className="primary-button" disabled={busy} onClick={awards ? onReturnToLobby : onAdvance}>
          {awards ? "Return to Lobby" : "Show awards"}
        </button>
      ) : !awards && <p>Waiting for the host to show the awards.</p>}
    </section>
  );
}
