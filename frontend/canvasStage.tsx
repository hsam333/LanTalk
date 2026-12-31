import React, { useEffect, useRef, useState } from "react";
import {
  bounds,
  hitTest,
  moveElement,
  newId,
  normalizeRect,
  renderScene,
  type CanvasElement,
  type Rect,
} from "./canvasEngine";

// One drawing surface for the whiteboard and the capture editor. The canvas
// keeps its own pixel size; pointer positions are mapped back into it. Text
// and sticky notes are typed into a field laid over the canvas, never into a
// browser prompt.

export type Tool =
  | "select" | "rect" | "ellipse" | "diamond" | "arrow" | "line"
  | "pen" | "sticky" | "text" | "mosaic" | "crop";

export const SWATCHES: Record<string, string> = {
  "#1f2937": "검정",
  "#dc2626": "빨강",
  "#2563eb": "파랑",
  "#16a34a": "초록",
  "#d97706": "주황",
};

export function StrokeControls({
  color,
  setColor,
  width,
  setWidth,
  widths,
}: {
  color: string;
  setColor: (c: string) => void;
  width: number;
  setWidth: (w: number) => void;
  widths: [number, number, number];
}) {
  return (
    <div className="stageStroke">
      {Object.entries(SWATCHES).map(([c, name]) => (
        <button
          type="button"
          key={c}
          className="swatch"
          aria-label={"색상 " + name}
          title={name}
          aria-pressed={color === c}
          style={{ background: c }}
          onClick={() => setColor(c)}
        />
      ))}
      {(["가늘게", "보통", "굵게"] as const).map((name, i) => (
        <button
          type="button"
          key={name}
          aria-label={"굵기 " + name}
          aria-pressed={width === widths[i]}
          onClick={() => setWidth(widths[i])}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

type Drag =
  | { mode: "draw"; id: string; sx: number; sy: number }
  | { mode: "move"; id: string; x: number; y: number }
  | { mode: "crop"; sx: number; sy: number };

export function CanvasStage({
  label,
  width,
  height,
  base,
  grid,
  elements,
  tool,
  color,
  strokeW,
  selected,
  select,
  change,
  crop,
  setCrop,
  fontSize,
  block,
}: {
  label: string;
  width: number;
  height: number;
  base?: CanvasImageSource | null;
  grid?: boolean;
  elements: CanvasElement[];
  tool: Tool;
  color: string;
  strokeW: number;
  selected: string;
  select: (id: string) => void;
  // commit=false while a gesture is in progress; true when it ends.
  change: (next: CanvasElement[], commit: boolean) => void;
  crop?: Rect | null;
  setCrop?: (r: Rect | null) => void;
  fontSize: number;
  block: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const work = useRef(elements);
  work.current = elements;
  const drag = useRef<Drag | null>(null);
  const [editing, edit] = useState("");
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const c = canvas.current;
    if (!c || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      const w = c.getBoundingClientRect().width;
      if (w > 0) setScale(w / width);
    });
    watch.observe(c);
    return () => watch.disconnect();
  }, [width]);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    renderScene(ctx, elements, { width, height, background: base, grid, selected });
  }, [elements, base, grid, selected, width, height]);

  const put = (next: CanvasElement[], commit: boolean) => {
    work.current = next;
    change(next, commit);
  };
  const at = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * width) / (r.width || width),
      y: ((e.clientY - r.top) * height) / (r.height || height),
    };
  };
  function shape(tool: Tool, id: string, sx: number, sy: number, x: number, y: number): CanvasElement {
    const base = { id, color, width: strokeW };
    if (tool === "arrow" || tool === "line")
      return { ...base, type: tool, x1: sx, y1: sy, x2: x, y2: y };
    const r = normalizeRect(sx, sy, x, y);
    if (tool === "mosaic") return { ...base, type: "mosaic", ...r, block };
    return { ...base, type: tool as "rect" | "ellipse" | "diamond", ...r };
  }
  function down(e: React.PointerEvent) {
    if (e.button !== 0) return;
    if (editing) {
      // Pressing the canvas ends the text being typed.
      (document.activeElement as HTMLElement | null)?.blur();
      return;
    }
    const p = at(e);
    const els = work.current;
    canvas.current!.setPointerCapture(e.pointerId);
    if (tool === "select") {
      const id = hitTest(els, p.x, p.y, 6 / scale);
      select(id);
      if (id) drag.current = { mode: "move", id, x: p.x, y: p.y };
      return;
    }
    if (tool === "crop") {
      drag.current = { mode: "crop", sx: p.x, sy: p.y };
      setCrop?.({ x: p.x, y: p.y, w: 0, h: 0 });
      return;
    }
    const id = newId();
    if (tool === "text" || tool === "sticky") {
      const el: CanvasElement =
        tool === "text"
          ? { id, type: "text", color, width: strokeW, x: p.x, y: p.y, size: fontSize, text: "" }
          : { id, type: "sticky", color, width: strokeW, x: p.x, y: p.y, w: 220, h: 140, text: "" };
      put([...els, el], false);
      select(id);
      edit(id);
      return;
    }
    const el: CanvasElement =
      tool === "pen"
        ? { id, type: "pen", color, width: strokeW, points: [p.x, p.y] }
        : shape(tool, id, p.x, p.y, p.x, p.y);
    drag.current = { mode: "draw", id, sx: p.x, sy: p.y };
    select("");
    put([...els, el], false);
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const p = at(e);
    if (d.mode === "crop") {
      setCrop?.(normalizeRect(d.sx, d.sy, p.x, p.y));
      return;
    }
    if (d.mode === "move") {
      const dx = p.x - d.x, dy = p.y - d.y;
      d.x = p.x; d.y = p.y;
      put(work.current.map((el) => (el.id === d.id ? moveElement(el, dx, dy) : el)), false);
      return;
    }
    put(
      work.current.map((el) => {
        if (el.id !== d.id) return el;
        if (el.type === "pen") {
          const n = el.points.length;
          if (n >= 6000 || Math.hypot(p.x - el.points[n - 2], p.y - el.points[n - 1]) < 1.5) return el;
          return { ...el, points: [...el.points, p.x, p.y] };
        }
        return shape(tool, d.id, d.sx, d.sy, p.x, p.y);
      }),
      false,
    );
  }
  function up(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = null;
    if (canvas.current?.hasPointerCapture(e.pointerId)) canvas.current.releasePointerCapture(e.pointerId);
    if (!d || d.mode === "crop") return;
    if (d.mode === "move") {
      change(work.current, true);
      return;
    }
    const el = work.current.find((x) => x.id === d.id);
    const b = el && bounds(el);
    // A click without a drag draws nothing, except a single pen dot.
    if (!el || (el.type !== "pen" && b!.w < 3 && b!.h < 3)) {
      put(work.current.filter((x) => x.id !== d.id), false);
      return;
    }
    select(el.id);
    change(work.current, true);
  }
  function finish(id: string, value: string) {
    edit("");
    const el = work.current.find((x) => x.id === id);
    if (!el || (el.type !== "text" && el.type !== "sticky")) return;
    if (el.text === value && el.text !== "") return;
    if (el.type === "text" && !value.trim()) {
      put(work.current.filter((x) => x.id !== id), false);
      select("");
      return;
    }
    put(work.current.map((x) => (x.id === id && (x.type === "text" || x.type === "sticky") ? { ...x, text: value } : x)), true);
  }
  const target = elements.find((x) => x.id === editing);
  const area = target && (target.type === "text" || target.type === "sticky") ? target : undefined;
  return (
    <div className="stageScroll">
      <div className="canvasStage">
        <canvas
          ref={canvas}
          width={width}
          height={height}
          role="img"
          aria-label={label}
          data-tool={tool}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onDoubleClick={(e) => {
            if (tool !== "select") return;
            const r = canvas.current!.getBoundingClientRect();
            const id = hitTest(
              work.current,
              ((e.clientX - r.left) * width) / r.width,
              ((e.clientY - r.top) * height) / r.height,
              6 / scale,
            );
            const el = work.current.find((x) => x.id === id);
            if (el && (el.type === "text" || el.type === "sticky")) edit(id);
          }}
        />
        {crop && crop.w > 0 && crop.h > 0 && (
          <div
            className="cropBox"
            aria-hidden="true"
            style={{
              left: (crop.x / width) * 100 + "%",
              top: (crop.y / height) * 100 + "%",
              width: (crop.w / width) * 100 + "%",
              height: (crop.h / height) * 100 + "%",
            }}
          />
        )}
        {area && (
          <textarea
            key={area.id}
            autoFocus
            className="stageEdit"
            aria-label="도형 글자 입력"
            defaultValue={area.text}
            style={{
              left: area.x * scale,
              top: area.y * scale,
              width: area.type === "sticky" ? Math.max(120, area.w * scale) : Math.max(160, bounds(area).w * scale + 40),
              height: area.type === "sticky" ? Math.max(64, area.h * scale) : Math.max(36, bounds(area).h * scale + 12),
              // Readable while typing; the picture keeps its own size.
              fontSize: Math.max(13, (area.type === "text" ? area.size : 20) * scale),
              color: area.type === "text" ? area.color : "#1f2937",
            }}
            onBlur={(e) => finish(area.id, e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || (!e.shiftKey && area.type === "text")))) {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
