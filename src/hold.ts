import { useRef } from "preact/hooks";

const LONG_PRESS_MS = 450;
const PRESS_SLOP = 10;

type HoldProps = {
  onContextMenu: (e: MouseEvent) => void;
  onPointerDown: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
};

/**
 * Right-click, or a long press on touch, holds an element. Touch runs its own timer since iOS
 * fires no contextmenu, and `held` swallows the click that ends a long press.
 */
export function useHold(): { bind: (onHold: () => void) => HoldProps; held: () => boolean } {
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const pressed = useRef(false);

  const cancel = (): void => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  const bind = (onHold: () => void): HoldProps => ({
    onContextMenu: (e) => {
      e.preventDefault();
      if (!pressed.current) onHold();
    },
    onPointerDown: (e) => {
      pressed.current = false;
      if (e.pointerType !== "touch") return;
      cancel();
      press.current = {
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => {
          press.current = null;
          pressed.current = true;
          navigator.vibrate?.(8);
          onHold();
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
  });

  const held = (): boolean => {
    const was = pressed.current;
    pressed.current = false;
    return was;
  };

  return { bind, held };
}
