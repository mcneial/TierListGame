import { useState } from "react";
import type { GameMode, RoomSettings } from "./types";

export const MAX_ROOM_PLAYERS = 20;

const modes: Record<GameMode, { name: string; description: string }> = {
  classic: { name: "Classic", description: "Each player writes and ranks their own list." },
  quickClassic: {
    name: "Quick Classic",
    description: "Choose creators in the lobby or draw them at random. Everyone ranks every list."
  },
  chaos: {
    name: "Chaos Mode",
    description: "Everyone contributes at least 5 distinct ideas, then gets 5–10 random items to name and rank. The creation timer starts after the draw."
  },
  telephone: {
    name: "Telephone",
    description: "3+ players. Write items and a temporary title, rank another list, then give a third list a funny new title."
  },
  titleFight: {
    name: "Title Fight",
    description: "3+ players. The judge ranks a list in secret. Everyone else sees the rankings, writes a fake title and votes for the real one."
  },
  answerKey: {
    name: "Answer Key",
    description: "Pick a judge and an optional separate list creator in the lobby. Everyone else guesses the judge’s rankings."
  }
};

export function durationLabel(seconds: number) {
  if (!seconds) {
    return "Off";
  }
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sec`;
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

export function RoomSettingsForm({ initial, playerCount = 0, busy, onCancel, onSave }: {
  initial?: RoomSettings;
  playerCount?: number;
  busy: boolean;
  onCancel: () => void;
  onSave: (settings: RoomSettings) => void;
}) {
  const [gameMode, setGameMode] = useState<GameMode>(initial?.gameMode ?? "classic");
  const [maxPlayers, setMaxPlayers] = useState(initial?.maxPlayers ?? 6);
  const [maxLists, setMaxLists] = useState(initial?.maxLists ?? 1);
  const quick = gameMode === "quickClassic";
  const [authoringSeconds, setAuthoringSeconds] = useState(initial?.authoringSeconds ?? 0);
  const [secondsPerList, setSecondsPerList] = useState(initial?.secondsPerList ?? 0);
  const [predictionsPerList, setPredictionsPerList] = useState(initial?.predictionsPerList ?? 1);
  const minimumPlayers = Math.max(playerCount, gameMode === "telephone" || gameMode === "titleFight" ? 3 : 2);
  const validSize = Number.isInteger(maxPlayers) && maxPlayers >= minimumPlayers && maxPlayers <= MAX_ROOM_PLAYERS;
  const listLimit = Math.min(maxLists, validSize ? maxPlayers : MAX_ROOM_PLAYERS);
  const hasPredictions = gameMode === "classic" || quick || gameMode === "chaos";

  return (
    <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      if (!busy && validSize) {
        onSave({ gameMode, maxPlayers, authoringSeconds, secondsPerList, predictionsPerList,
          ...(quick && { maxLists: listLimit }) });
      }
    }}>
      <fieldset className="stack" disabled={busy}>
        {initial && <legend>Room settings</legend>}
        <div className="settings-fields">
          <label className="field">
            <span>Game mode</span>
            <select value={gameMode} onChange={event => {
              const mode = event.target.value as GameMode;
              setGameMode(mode);
              if (mode === "telephone" || mode === "titleFight") setMaxPlayers(count => Math.max(count, 3));
            }}>
              {Object.entries(modes).map(([id, mode]) => <option key={id} value={id}>{mode.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Maximum players</span>
            <input type="number" min={minimumPlayers} max={MAX_ROOM_PLAYERS} required
              value={maxPlayers || ""} onChange={event => setMaxPlayers(Number(event.target.value))} />
          </label>
        </div>
        {!validSize && <p role="alert">Choose between {minimumPlayers} and {MAX_ROOM_PLAYERS} seats to fit the players and game mode.</p>}
        <small>{modes[gameMode].description}</small>
        {quick && (
          <label className="field">
            <span>Maximum tier lists</span>
            <select value={listLimit} onChange={event => setMaxLists(Number(event.target.value))}>
              {Array.from({ length: validSize ? maxPlayers : MAX_ROOM_PLAYERS }, (_, i) => (
                <option key={i} value={i + 1}>{i + 1} {i ? "lists" : "list"}</option>
              ))}
            </select>
            <small>One list per creator, up to the number of players online at the start.</small>
          </label>
        )}
        {gameMode === "answerKey" && (
          <>
            <TimerSetting label="Guessing timer" seconds={secondsPerList} onChange={setSecondsPerList} />
            <small>All guessers start together. At zero, play continues until everyone submits or the host ends guessing.</small>
          </>
        )}
        {hasPredictions && (
          <>
            <div className="timer-settings">
              <TimerSetting label="Creation timer" seconds={authoringSeconds} onChange={setAuthoringSeconds} />
              <TimerSetting label="Answer timer per list" seconds={secondsPerList} onChange={setSecondsPerList} />
            </div>
            <small>Each player gets a fresh countdown for each list they answer. At zero, play continues until everyone submits or the host ends the phase.</small>
            <label className="field">
              <span>{quick ? "Guesses per list" : "Guesses per other player’s list"}</span>
              <select value={predictionsPerList} onChange={event => setPredictionsPerList(Number(event.target.value))}>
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
          <button type="button" className="ghost-button" onClick={onCancel}>{initial ? "Cancel" : "Back"}</button>
          <button type="submit" className="primary-button" disabled={!validSize}>{initial ? "Save settings" : "Create Room"}</button>
        </div>
      </fieldset>
    </form>
  );
}
