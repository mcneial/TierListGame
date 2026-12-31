import { useId, useRef, useState } from "react";
import { suggest } from "./api";
import type { StoredSession } from "./types";

type Props = { session: StoredSession; disabled?: boolean } & (
  | { kind: "items"; available: number; title?: string; onApply: (items: string[]) => void }
  | { kind: "title"; options: string[]; onApply: (title: string) => void }
);

function revealPreview(node: HTMLDivElement | null) {
  node?.scrollIntoView?.({ block: "nearest" });
}

export function Suggestions(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [prompt, setPrompt] = useState("");
  const [count, setCount] = useState(() => String(props.kind === "items" ? Math.min(5, props.available) : 1));
  const [minimum, setMinimum] = useState("");
  const [maximum, setMaximum] = useState("");
  const [guided, setGuided] = useState(false);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const items = props.kind === "items";
  const limit = items ? props.available : 1;
  const options = items ? [] : props.options.map(value => value.trim()).filter(Boolean);
  const guidance = items ? props.title?.trim() : options.length >= 5;
  const values = preview.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const invalid = values.length > limit || values.some(value => value.length > (items ? 120 : 80));
  const amount = Number(count);
  const minWords = minimum ? Number(minimum) : undefined;
  const maxWords = maximum ? Number(maximum) : undefined;
  const invalidBounds = [minWords, maxWords].some(n => n !== undefined && (!Number.isInteger(n) || n < 1 || n > 60));
  const rangeError = invalidBounds ? "Use whole numbers from 1 to 60."
    : (minWords ?? 1) > (maxWords ?? 60) ? "Minimum words cannot exceed maximum words." : "";
  const label = items ? "Create options for me" : "Create a title for me";

  async function generate() {
    setLoading(true);
    setError("");
    try {
      const result = await suggest(props.session, items
        ? { kind: "items", prompt, count: amount, minWords, maxWords, title: guided && guidance ? props.title : undefined }
        : { kind: "title", prompt, options: guided && guidance ? options : undefined });
      setPreview(result.suggestions.join("\n"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t generate suggestions.");
    } finally {
      setLoading(false);
    }
  }

  if (limit <= 0) return null;
  return (
    <>
      <button type="button" className="ghost-button ai-trigger" aria-haspopup="dialog"
        disabled={props.disabled} onClick={() => dialog.current?.showModal()}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M9 3Q10 12 18 13Q10 14 9 23Q8 14 0 13Q8 12 9 3M19 0Q19.5 5 24 5.5Q19.5 6 19 11Q18.5 6 14 5.5Q18.5 5 19 0" />
        </svg>
        {label}
      </button>
      <dialog ref={dialog} className="ai-dialog" aria-labelledby={headingId}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}>
        <header>
          <h2 id={headingId}>{label}</h2>
          <button type="button" className="ghost-button" aria-label="Close" onClick={() => dialog.current?.close()}>
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className="stack">
          {items && (
            <label className="field">
              <span>Number of items</span>
              <input type="number" min={1} max={limit} value={count}
                onChange={event => setCount(event.target.value)} />
            </label>
          )}
          {items && (
            <div className="ai-word-range">
              <label className="field">
                <span>Min words per item</span>
                <input type="number" min={1} max={60} placeholder="Optional" value={minimum}
                  onChange={event => setMinimum(event.target.value)} />
              </label>
              <label className="field">
                <span>Max words per item</span>
                <input type="number" min={1} max={60} placeholder="Optional" value={maximum}
                  onChange={event => setMaximum(event.target.value)} />
              </label>
            </div>
          )}
          {items && (rangeError
            ? <small role="alert">{rangeError}</small>
            : <small>Leave both blank for short labels. Set both to the same number for an exact length.</small>)}
          {items && amount > limit && <small role="alert">Room for {limit} more items.</small>}
          <label className="field">
            <span>Prompt (optional)</span>
            <textarea rows={2} maxLength={1000} value={prompt} onChange={event => setPrompt(event.target.value)}
              placeholder="Leave blank for a surprise" />
          </label>
          {(!items || props.title !== undefined) && (
            <label className="ai-guidance">
              <input type="checkbox" checked={guided && Boolean(guidance)} disabled={!guidance}
                onChange={event => setGuided(event.target.checked)} />
              {items ? "Use my list title" : guidance ? `Use my ${options.length} items` : "Add at least 5 items to use them as guidance"}
            </label>
          )}
          <small>OpenAI receives your prompt and any guidance you select.</small>
          <button type="button" className="ghost-button" disabled={loading || props.disabled || (items && (Boolean(rangeError) || !Number.isInteger(amount) || amount < 1 || amount > limit))}
            onClick={generate}>
            {loading ? "Generating…" : preview ? "Try again" : "Generate"}
          </button>
          {error && <p role="alert">{error}</p>}
          {preview && (
            <div className="stack" ref={revealPreview}>
              <label className="field">
                <span>{items ? "Suggested items · one per line" : "Suggested title"}</span>
                <textarea rows={items ? 5 : 2} value={preview} onChange={event => setPreview(event.target.value)} />
              </label>
              {invalid && <p role="alert">{items ? `Use up to ${limit} items, 120 characters each.` : "Use one title up to 80 characters."}</p>}
              <button className="primary-button" type="button" disabled={loading || props.disabled || invalid || !values.length}
                onClick={() => {
                  if (items) props.onApply(values);
                  else props.onApply(values[0]);
                  setPreview("");
                  dialog.current?.close();
                }}>
                {items ? "Add items" : "Use title"}
              </button>
            </div>
          )}
        </div>
      </dialog>
    </>
  );
}
