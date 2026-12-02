import { useRef } from "preact/hooks";
import type { TargetedPointerEvent } from "preact";
import { RotateCcw } from "lucide-preact";
import { visibleRect, type Zoom } from "./zoom.ts";

const MAP_HEIGHT = 96;
const MAP_MAX_WIDTH = 200;

type Props = {
  zoom: Zoom;
  thumbs: string[];
  onCenter: (cx: number, cy: number, dragging: boolean) => void;
  onReset: () => void;
  visible: boolean;
  onHold: (held: boolean) => void;
};

export function Navigator({ zoom, thumbs, onCenter, onReset, visible, onHold }: Props) {
  const dragging = useRef(false);
  const { bounds } = zoom;
  const bw = bounds.r - bounds.l;
  const bh = bounds.b - bounds.t;
  let height = MAP_HEIGHT;
  let width = (height * bw) / bh;
  if (width > MAP_MAX_WIDTH) {
    width = MAP_MAX_WIDTH;
    height = (width * bh) / bw;
  }

  const view = visibleRect(zoom);
  const clampTo = (v: number, max: number): number => Math.min(Math.max(v, 0), max);
  const left = clampTo(((view.l - bounds.l) / bw) * width, width);
  const right = clampTo(((view.r - bounds.l) / bw) * width, width);
  const top = clampTo(((view.t - bounds.t) / bh) * height, height);
  const bottom = clampTo(((view.b - bounds.t) / bh) * height, height);

  const move = (e: TargetedPointerEvent<HTMLDivElement>, active: boolean): void => {
    const box = e.currentTarget.getBoundingClientRect();
    const cx = bounds.l + ((e.clientX - box.left) / box.width) * bw;
    const cy = bounds.t + ((e.clientY - box.top) / box.height) * bh;
    onCenter(cx, cy, active);
  };

  return (
    <div
      class="navigator"
      data-visible={visible}
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={() => onHold(true)}
      onPointerLeave={() => onHold(false)}
    >
      <div
        class="minimap"
        style={{ width: `${width}px`, height: `${height}px` }}
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e, true);
        }}
        onPointerMove={(e) => dragging.current && move(e, true)}
        onPointerUp={(e) => {
          dragging.current = false;
          move(e, false);
        }}
        onPointerCancel={() => (dragging.current = false)}
      >
        {thumbs.map((src) => (
          <img key={src} src={src} alt="" draggable={false} />
        ))}
        <span
          class="view"
          style={{
            left: `${left}px`,
            top: `${top}px`,
            width: `${right - left}px`,
            height: `${bottom - top}px`,
          }}
        />
      </div>
      <button type="button" class="icon" aria-label="Reset zoom" onClick={onReset}>
        <RotateCcw />
      </button>
    </div>
  );
}
