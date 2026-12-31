import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

const TOUCH_HOLD_MS = 220;

type Drag = {
  pointerId: number;
  index: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  hold?: number;
};

function destinationAt(board: HTMLElement, x: number, y: number) {
  const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]");
  return zone && board.contains(zone) ? zone.dataset.drop : undefined;
}

export function useTierDrag(
  options: string[],
  readOnly: boolean,
  select: (index: number) => void,
  assign: (index: number, tier: number | null) => void
) {
  const board = useRef<HTMLElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const pointer = useRef<Drag | null>(null);
  const ignoreClick = useRef(false);
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<string>();

  function cancel() {
    if (!pointer.current) return;
    window.clearTimeout(pointer.current.hold);
    pointer.current = null;
    setDragged(null);
    setOver(undefined);
  }

  function activate(drag: Drag) {
    drag.active = true;
    ignoreClick.current = true;
    setDragged(drag.index);
  }

  function start(event: ReactPointerEvent<HTMLButtonElement>, index: number) {
    if (readOnly || event.button !== 0 || !event.isPrimary || pointer.current) return;
    const drag: Drag = {
      pointerId: event.pointerId, index, active: false,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY
    };
    // A swipe on the text scrolls normally. The grip can be dragged immediately.
    if (event.pointerType === "touch" && !(event.target as Element).closest(".drag-grip")) {
      drag.hold = window.setTimeout(() => activate(drag), TOUCH_HOLD_MS);
    }
    pointer.current = drag;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: ReactPointerEvent) {
    const drag = pointer.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.active || Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
    if (drag.hold !== undefined) cancel();
    else activate(drag);
  }

  function finish(event: ReactPointerEvent) {
    const drag = pointer.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    cancel();
    if (readOnly || !board.current) return;
    if (!drag.active) {
      // Mobile browsers can suppress the click after a quick swipe.
      if (event.pointerType === "touch") {
        ignoreClick.current = true;
        select(drag.index);
      }
      return;
    }
    const drop = destinationAt(board.current, event.clientX, event.clientY);
    if (drop !== undefined) assign(drag.index, drop === "unassign" ? null : Number(drop));
  }

  useEffect(() => {
    const element = board.current;
    if (readOnly || !element) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    const preventScroll = (event: TouchEvent) => {
      if (pointer.current?.active && event.cancelable) event.preventDefault();
    };
    element.addEventListener("touchmove", preventScroll, { passive: false });
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      element.removeEventListener("touchmove", preventScroll);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [readOnly, options.length]);

  useEffect(() => {
    if (dragged === null) return;
    let frame: number;
    function follow() {
      const drag = pointer.current;
      if (!drag?.active || !preview.current || !board.current) return;
      const { x, y } = drag;
      const edge = Math.min(84, window.innerHeight / 6);
      const speed = Math.max(0, y - (window.innerHeight - edge)) - Math.max(0, edge - y);
      // A card can start near an edge. Keep the tiers still while dragging away from it.
      if (speed * (y - drag.startY) > 0) {
        window.scrollBy(0, Math.sign(speed) * Math.ceil(Math.abs(speed) / 4));
      }
      const half = preview.current.offsetWidth / 2 + 6;
      const left = Math.max(half, Math.min(window.innerWidth - half, x));
      preview.current.style.transform = `translate(${left}px, ${y}px) translate(-50%, ${y < 85 ? "20px" : "calc(-100% - 20px)"})`;
      setOver(destinationAt(board.current, x, y));
      frame = requestAnimationFrame(follow);
    }
    follow();
    return () => cancelAnimationFrame(frame);
  }, [dragged]);

  return {
    dragged,
    over,
    start,
    boardProps: {
      ref: board,
      onPointerDownCapture() {
        ignoreClick.current = false;
      },
      onPointerMove: move,
      onPointerUp: finish,
      onPointerCancel: cancel,
      onLostPointerCapture(event: ReactPointerEvent) {
        if (pointer.current?.pointerId === event.pointerId) cancel();
      },
      onClickCapture(event: React.MouseEvent) {
        // Pointer capture sends the release click back to the original button.
        if (ignoreClick.current && event.detail !== 0) {
          ignoreClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      }
    },
    ghost: dragged !== null && createPortal(
      <div className="drag-preview" ref={preview} aria-hidden="true">
        {dragged + 1}. {options[dragged]?.trim() || "Untitled option"}
      </div>,
      document.body
    )
  };
}
