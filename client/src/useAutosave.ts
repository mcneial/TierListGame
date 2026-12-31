import { useEffect, useRef } from "react";
import { ApiError } from "./api";

export function useAutosave(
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
