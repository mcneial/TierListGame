import type { PlayerSummary } from "./types";

export function QuickClassicLobby({ maxLists, selected, players, host, busy, onChange }: {
  maxLists: number;
  selected: string[];
  players: PlayerSummary[];
  host: boolean;
  busy: boolean;
  onChange: (ids: string[]) => void;
}) {
  const named = players.filter(player => selected.includes(player.id));
  const remaining = maxLists - selected.length;
  const available = players.filter(player => player.connected && !selected.includes(player.id)).length;
  const random = remaining === 1 ? "1 random creator"
    : `${remaining > available ? "Up to " : ""}${remaining} random creators`;
  const summary = [...named.map(player => player.username), ...(remaining ? [random] : [])];
  const toggle = (id: string) => {
    if (selected.includes(id)) onChange(selected.filter(candidate => candidate !== id));
    else onChange(maxLists === 1 ? [id] : [...selected, id]);
  };

  return (
    <>
      <h3>Quick Classic · {maxLists === 1 ? "1 list" : `Up to ${maxLists} lists`}</h3>
      <p>Each creator makes one list. Everyone ranks every list.</p>
      {host && (
        <div className="creator-picker" role="group" aria-label="List creators">
          <button type="button" className="ghost-button" aria-pressed={!selected.length}
            disabled={busy || !selected.length} onClick={() => onChange([])}>
            {maxLists === 1 ? "Random" : "All random"}
          </button>
          {players.map(player => {
            const picked = selected.includes(player.id);
            return (
              <button key={player.id} type="button" className="ghost-button" aria-pressed={picked}
                disabled={busy || (!picked && (!player.connected || (maxLists > 1 && !remaining)))}
                onClick={() => toggle(player.id)}>
                {picked && <span aria-hidden="true">✓ </span>}{player.username}{!player.connected && " (offline)"}
              </button>
            );
          })}
        </div>
      )}
      <p aria-live="polite"><strong>{maxLists === 1 ? "Creator" : "Creators"}</strong> · {summary.join(", ")}</p>
      {named.some(player => !player.connected) ? (
        <p role="alert">{host ? "Deselect offline creators or wait for them to reconnect." : "Waiting for a creator to reconnect."}</p>
      ) : remaining > 0 && (
        <p className="hint">The game picks from online players when it starts. Each player can be picked once.</p>
      )}
    </>
  );
}
