import React, {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  arrowHead,
  bestPorts,
  branchOf,
  cardinalityMarks,
  centre,
  clipText,
  drawnArea,
  face,
  FIELD_NAME,
  FIELD_TYPE,
  fieldTag,
  HEAD,
  index,
  inkOn,
  LABEL,
  labelBox,
  labelLines,
  nearestPort,
  outline,
  pathOf,
  portAt,
  PORTS,
  route,
  routesOf,
  ROW,
  TAG,
  type Box,
  type DiagramData,
  type DiagramEdge,
  type DiagramNode,
  type Port,
  type Pt,
  type Route,
} from "./diagramEngine";

// The drawing surface of the diagram window. Shapes are ordinary elements of
// the page, so they stay sharp at every zoom and follow the theme; where they
// stand and how they look comes from the engine, which draws the PNG as well.

export type Sel = { type: "node" | "edge"; id: string } | undefined;
type View = { x: number; y: number; k: number };
const MIN = 0.1, MAX = 3;
const points = (pts: Pt[]) => pts.map((p) => p.x + "," + p.y).join(" ");
const tint = (color?: string) =>
  color ? ({ "--tint": color } as React.CSSProperties) : undefined;

export const NodeShape = memo(function NodeShape({
  n,
  state,
}: {
  n: DiagramNode;
  // "selected", "from" and "to" while a line is being made.
  state?: string;
}) {
  const shape = outline(n), f = face(n.type), c = centre(n), lines = labelLines(n);
  const fields = n.fields ?? [];
  return (
    <g
      className="dgNode"
      data-node={n.id}
      data-type={n.type}
      data-tint={n.color ? "" : undefined}
      data-state={state}
      style={tint(n.color)}
    >
      <title>{n.label}</title>
      {state && (
        <rect
          className="dgHalo"
          x={n.x - 5}
          y={n.y - 5}
          width={n.w + 10}
          height={n.h + 10}
          rx={8}
        />
      )}
      {shape.points ? (
        <polygon className="dgBody" points={points(shape.points)} />
      ) : (
        <rect className="dgBody" x={n.x} y={n.y} width={n.w} height={n.h} rx={shape.radius} />
      )}
      {n.type === "entity" ? (
        <>
          <path
            className="dgHead"
            d={`M${n.x} ${n.y + HEAD}V${n.y + 6}a6 6 0 0 1 6 -6H${n.x + n.w - 6}a6 6 0 0 1 6 6V${n.y + HEAD}Z`}
          />
          <text className="dgLabel" x={c.x} y={n.y + HEAD / 2} fontSize={13} fontWeight={700}>
            {lines[0]}
          </text>
          {!fields.length && (
            <text className="dgNone" x={n.x + 12} y={n.y + HEAD + ROW / 2 + 2} fontSize={12}>
              필드 없음
            </text>
          )}
          {fields.map((d, i) => {
            const y = n.y + HEAD + i * ROW;
            return (
              <g key={d.id} className="dgField">
                {i > 0 && <line x1={n.x + 1} x2={n.x + n.w - 1} y1={y + 1.5} y2={y + 1.5} />}
                <text x={n.x + 10} y={y + ROW / 2 + 2} fontSize={10} fontWeight={700}>
                  {fieldTag(d)}
                </text>
                <text x={n.x + TAG} y={y + ROW / 2 + 2} fontSize={12} fontWeight={d.pk ? 700 : 400}>
                  {clipText(d.name, FIELD_NAME, 12)}
                </text>
                <text className="dgKind" x={n.x + n.w - 10} y={y + ROW / 2 + 2} fontSize={12}>
                  {clipText(d.type, FIELD_TYPE, 12)}
                </text>
              </g>
            );
          })}
        </>
      ) : (
        <text
          className="dgLabel"
          fontSize={f.size}
          fontWeight={f.bold ? 700 : 400}
          style={n.type === "root" && n.color ? { fill: inkOn(n.color) } : undefined}
        >
          {lines.map((l, i) => (
            <tspan key={i} x={c.x} y={c.y + (i - (lines.length - 1) / 2) * f.line}>
              {l}
            </tspan>
          ))}
        </text>
      )}
    </g>
  );
});

const EdgeLine = memo(function EdgeLine({
  id,
  d,
  dashed,
  heads,
  color,
  selected,
}: {
  id: string;
  d: string;
  dashed: boolean;
  heads: string;
  color?: string;
  selected: boolean;
}) {
  return (
    <g
      className="dgEdge"
      data-edge={id}
      data-tint={color ? "" : undefined}
      data-state={selected ? "selected" : undefined}
      style={tint(color)}
    >
      <path className="dgReach" d={d} />
      <path className="dgLine" d={d} strokeDasharray={dashed ? "6 5" : undefined} />
      {heads && heads.split("|").map((p, i) => <polygon key={i} points={p} />)}
    </g>
  );
});
function EdgeWords({ e, r, from, to }: { e: DiagramEdge; r: Route; from: DiagramNode; to: DiagramNode }) {
  const text = e.label && clipText(e.label, LABEL, 12);
  const b = e.label ? labelBox(e.label, r.mid) : undefined;
  return (
    <g className="dgWords" data-edge={e.id}>
      {cardinalityMarks(e, from, to)?.map((m, i) => (
        <text key={i} x={m.x} y={m.y} fontSize={12} fontWeight={700}>
          {m.text}
        </text>
      ))}
      {b && (
        <>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} />
          <text x={r.mid.x} y={r.mid.y} fontSize={12}>
            {text}
          </text>
        </>
      )}
    </g>
  );
}
const headsOf = (e: DiagramEdge, from: DiagramNode, to: DiagramNode) =>
  [
    ...(e.arrow !== "none" ? [points(arrowHead(portAt(to, e.toPort), e.toPort))] : []),
    ...(e.arrow === "both" ? [points(arrowHead(portAt(from, e.fromPort), e.fromPort))] : []),
  ].join("|");

// The whole drawing, also for the small pictures of the starters.
export function Drawing({
  data,
  sel,
  state,
}: {
  data: DiagramData;
  sel?: Sel;
  state?: (id: string) => string | undefined;
}) {
  const by = useMemo(() => index(data), [data]);
  const routes = useMemo(() => routesOf(data), [data]);
  const mark = (id: string) =>
    state?.(id) ?? (sel?.type === "node" && sel.id === id ? "selected" : undefined);
  return (
    <>
      {data.edges.map((e, i) => {
        const r = routes[i], to = by.get(e.to)!;
        return (
          r && (
            <EdgeLine
              key={e.id}
              id={e.id}
              d={pathOf(r)}
              dashed={e.style === "dashed"}
              heads={headsOf(e, by.get(e.from)!, to)}
              color={data.kind === "mindmap" ? to.color : undefined}
              selected={sel?.type === "edge" && sel.id === e.id}
            />
          )
        );
      })}
      {data.nodes.map((n) => (
        <NodeShape key={n.id} n={n} state={mark(n.id)} />
      ))}
      {data.edges.map((e, i) =>
        routes[i] && (e.label || e.cardinality) ? (
          <EdgeWords key={e.id} e={e} r={routes[i]!} from={by.get(e.from)!} to={by.get(e.to)!} />
        ) : null,
      )}
    </>
  );
}
export function Miniature({ data }: { data: DiagramData }) {
  const a = useMemo(() => drawnArea(data, routesOf(data)), [data]);
  return (
    <svg
      className="dgMini"
      aria-hidden="true"
      data-kind={data.kind}
      viewBox={`${a.x - 8} ${a.y - 8} ${a.w + 16} ${a.h + 16}`}
    >
      <Drawing data={data} />
    </svg>
  );
}

type Gesture =
  | { mode: "pan"; px: number; py: number; view: View; moved: boolean }
  | { mode: "move"; id: string; px: number; py: number; from: DiagramData; own: Set<string>; moved: boolean }
  | { mode: "link"; id: string; port?: Port; px: number; py: number; moved: boolean };

export type Stage = {
  fit: () => void;
  zoom: (to: number | "in" | "out") => void;
  // The middle of what is in view, in the coordinates of the drawing.
  middle: () => Pt;
  reveal: (box: Box) => void;
  focus: () => void;
};

export function DiagramStage({
  ref,
  data,
  change,
  sel,
  select,
  grid,
  linking,
  link,
  editing,
  edit,
  rename,
  onZoom,
  onKeyDown,
}: {
  ref: React.Ref<Stage>;
  data: DiagramData;
  // A finished move.
  change: (next: DiagramData) => void;
  sel: Sel;
  select: (sel: Sel) => void;
  grid: boolean;
  // Connect mode: shapes are joined instead of moved.
  linking: boolean;
  link: (from: string, to: string, fromPort?: Port, toPort?: Port) => void;
  editing: string;
  edit: (id: string) => void;
  // `then` is the key that ended the typing.
  rename: (id: string, text: string, then: "" | "Tab") => void;
  onZoom: (k: number) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const now = useRef(view);
  now.current = view;
  // The drawing while something is being dragged.
  const [live, setLive] = useState<DiagramData>();
  const shown = live ?? data;
  const drag = useRef<Gesture>(undefined);
  const [pull, setPull] = useState<{ from: string; port?: Port; at: Pt; over: string }>();
  // The first shape of a line that is made with two clicks.
  const [first, setFirst] = useState("");
  const [hover, setHover] = useState("");
  const [panning, setPanning] = useState(false);
  const space = useRef(false);
  const latest = useRef(data);
  latest.current = data;

  // Nothing was moved since everything was shown: it still is when the window
  // gets another size.
  const whole = useRef(true);
  const go = (v: View) => {
    whole.current = false;
    now.current = v;
    setView(v);
    onZoom(v.k);
  };
  const size = () => {
    const r = svg.current!.getBoundingClientRect();
    return { w: r.width || 1, h: r.height || 1 };
  };
  const clampK = (k: number) => Math.max(MIN, Math.min(MAX, k));
  function fitAll() {
    // The observer may still report the canvas that is being taken away.
    if (!svg.current) return;
    const d = latest.current, { w, h } = size();
    if (!d.nodes.length) {
      go({ x: w / 2, y: h / 2, k: 1 });
      return;
    }
    const a = drawnArea(d, routesOf(d));
    const k = clampK(Math.min(1, (w - 64) / Math.max(1, a.w), (h - 64) / Math.max(1, a.h)));
    go({ k, x: (w - a.w * k) / 2 - a.x * k, y: (h - a.h * k) / 2 - a.y * k });
    whole.current = true;
  }
  // Zoom around a point of the screen, the middle when none is given.
  function zoomTo(k: number, at?: Pt) {
    const v = now.current, { w, h } = size();
    const p = at ?? { x: w / 2, y: h / 2 };
    k = clampK(k);
    go({ k, x: p.x - ((p.x - v.x) / v.k) * k, y: p.y - ((p.y - v.y) / v.k) * k });
  }
  useImperativeHandle(ref, () => ({
    fit: fitAll,
    zoom: (to) =>
      zoomTo(to === "in" ? now.current.k * 1.2 : to === "out" ? now.current.k / 1.2 : to),
    middle: () => {
      const { w, h } = size(), v = now.current;
      return { x: (w / 2 - v.x) / v.k, y: (h / 2 - v.y) / v.k };
    },
    reveal: (b) => {
      const { w, h } = size(), v = now.current, pad = 28;
      const shift = (at: number, len: number, room: number) =>
        at < pad ? pad - at : at + len > room - pad ? Math.max(pad - at, room - pad - at - len) : 0;
      const dx = shift(b.x * v.k + v.x, b.w * v.k, w), dy = shift(b.y * v.k + v.y, b.h * v.k, h);
      if (dx || dy) go({ ...v, x: v.x + dx, y: v.y + dy });
    },
    focus: () => svg.current?.focus({ preventScroll: true }),
  }));
  useLayoutEffect(fitAll, []);
  const refit = useRef(fitAll);
  refit.current = fitAll;
  useEffect(() => {
    const watch = new ResizeObserver(() => whole.current && refit.current());
    watch.observe(svg.current!);
    return () => watch.disconnect();
  }, []);

  // The wheel moves the sheet and, with Ctrl or a pinch, zooms at the pointer.
  useEffect(() => {
    const el = svg.current!;
    const wheel = (e: WheelEvent) => {
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 400 : 1;
      const v = now.current;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const dy = Math.max(-120, Math.min(120, e.deltaY * unit));
        zoomTo(v.k * Math.exp(-dy * 0.0016), { x: e.clientX - r.left, y: e.clientY - r.top });
      } else {
        const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
        go({ ...v, x: v.x - dx * unit, y: v.y - dy * unit });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const t = e.target as HTMLElement;
      space.current = e.type === "keydown" && !t.closest?.("input,textarea,button");
      if (space.current && t === (svg.current as unknown)) e.preventDefault();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
    };
  }, []);
  useEffect(() => {
    setFirst("");
    setPull(undefined);
    drag.current = undefined;
  }, [linking]);

  const world = (e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect(), v = now.current;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  };
  // The topmost shape under a point, with a little room around it.
  function nodeAt(p: Pt, room = 0) {
    for (let i = data.nodes.length - 1; i >= 0; i--) {
      const n = data.nodes[i];
      if (p.x >= n.x - room && p.x <= n.x + n.w + room && p.y >= n.y - room && p.y <= n.y + n.h + room)
        return n;
    }
  }
  function down(e: React.PointerEvent) {
    if (drag.current || (e.button !== 0 && e.button !== 1)) return;
    const el = e.target as Element;
    if (editing) (document.activeElement as HTMLElement | null)?.blur();
    svg.current!.focus({ preventScroll: true });
    svg.current!.setPointerCapture(e.pointerId);
    const at = { px: e.clientX, py: e.clientY, moved: false };
    const pan = e.button === 1 || space.current;
    const port = el.closest("[data-port]");
    const node = el.closest("[data-node]")?.getAttribute("data-node");
    const edge = el.closest("[data-edge]")?.getAttribute("data-edge");
    if (!pan && port) {
      drag.current = {
        mode: "link", ...at,
        id: port.getAttribute("data-of")!, port: port.getAttribute("data-port") as Port,
      };
    } else if (!pan && node) {
      if (linking) drag.current = { mode: "link", ...at, id: node };
      else {
        select({ type: "node", id: node });
        drag.current = {
          mode: "move", ...at, id: node, from: data,
          // A topic takes along what hangs on it.
          own: data.kind === "mindmap" ? branchOf(data, node) : new Set([node]),
        };
      }
    } else if (!pan && edge) select({ type: "edge", id: edge });
    else {
      drag.current = { mode: "pan", ...at, view: now.current };
      setPanning(true);
    }
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) {
      const id = (e.target as Element).closest("[data-node],[data-port]");
      const over = id?.getAttribute("data-node") ?? id?.getAttribute("data-of") ?? "";
      if (over !== hover) setHover(over);
      return;
    }
    const dx = e.clientX - d.px, dy = e.clientY - d.py;
    // A shaky click does not move anything.
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    if (d.mode === "pan") {
      go({ ...d.view, x: d.view.x + dx, y: d.view.y + dy });
      return;
    }
    if (d.mode === "link") {
      const p = world(e), over = nodeAt(p, 10);
      setPull({ from: d.id, port: d.port, at: p, over: over && over.id !== d.id ? over.id : "" });
      return;
    }
    const held = d.from.nodes.find((n) => n.id === d.id)!;
    const k = now.current.k, step = grid ? 10 : 1;
    const mx = Math.round((held.x + dx / k) / step) * step - held.x;
    const my = Math.round((held.y + dy / k) / step) * step - held.y;
    setLive({
      ...d.from,
      nodes: d.from.nodes.map((n) => (d.own.has(n.id) ? { ...n, x: n.x + mx, y: n.y + my } : n)),
    });
  }
  function up(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = undefined;
    setPanning(false);
    if (svg.current?.hasPointerCapture(e.pointerId)) svg.current.releasePointerCapture(e.pointerId);
    if (!d) return;
    const cancelled = e.type === "pointercancel";
    if (d.mode === "pan") {
      if (!d.moved && !cancelled) {
        select(undefined);
        setFirst("");
      }
    } else if (d.mode === "move") {
      if (live && !cancelled) change(live);
      setLive(undefined);
    } else {
      setPull(undefined);
      if (cancelled) return;
      if (!d.moved) {
        // Two clicks join as well as one pull.
        if (d.port) return;
        if (first && first !== d.id) {
          link(first, d.id);
          setFirst("");
        } else setFirst(first === d.id ? "" : d.id);
        return;
      }
      const p = world(e), over = nodeAt(p, 10);
      setFirst("");
      if (!over || over.id === d.id) return;
      // Dropped on a handle it goes there, anywhere else to the best side.
      const near = nearestPort(over, p), q = portAt(over, near);
      link(d.id, over.id, d.port, Math.hypot(q.x - p.x, q.y - p.y) * now.current.k < 12 ? near : undefined);
    }
  }

  const by = useMemo(() => index(shown), [shown]);
  const target = by.get(editing);
  // Handles: on the selected shape, the one under the pointer, or all.
  const handles = live || editing
    ? []
    : linking || pull
      ? shown.nodes
      : shown.nodes.filter((n) => n.id === hover || (sel?.type === "node" && sel.id === n.id));
  const from = pull && by.get(pull.from), over = pull && by.get(pull.over);
  let trail = "";
  if (pull && from) {
    if (over) {
      const auto = bestPorts(shown, from, over, [], pull.port);
      const e: DiagramEdge = { id: "", from: from.id, to: over.id, ...auto, arrow: "none" };
      const r = route(shown, e, by);
      if (r) trail = pathOf(r);
    } else {
      const p = portAt(from, pull.port ?? nearestPort(from, pull.at));
      trail = `M${p.x} ${p.y}L${pull.at.x} ${pull.at.y}`;
    }
  }
  const cell = 20 * view.k * (view.k < 0.5 ? 4 : 1);
  return (
    <div className="dgStage" data-linking={linking || undefined} data-panning={panning || undefined}>
      <svg
        ref={svg}
        className="dgCanvas"
        role="application"
        aria-label="다이어그램 캔버스"
        tabIndex={0}
        data-kind={data.kind}
        onKeyDown={onKeyDown}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => !drag.current && setHover("")}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onDoubleClick={(e) => {
          if (linking) return;
          const n = nodeAt(world(e));
          if (n) edit(n.id);
        }}
      >
        {grid && (
          <>
            <defs>
              <pattern
                id="dgDots"
                width={cell}
                height={cell}
                x={view.x}
                y={view.y}
                patternUnits="userSpaceOnUse"
              >
                <circle cx={1} cy={1} r={1} />
              </pattern>
            </defs>
            <rect className="dgGrid" width="100%" height="100%" fill="url(#dgDots)" />
          </>
        )}
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <Drawing
            data={shown}
            sel={sel}
            state={(id) =>
              pull?.over === id ? "to" : id === first || pull?.from === id ? "from" : undefined
            }
          />
          {trail && <path className="dgTrail" d={trail} />}
          {handles.map((n) =>
            PORTS.map((port) => {
              const p = portAt(n, port);
              return (
                <circle
                  key={n.id + port}
                  className="dgPort"
                  data-port={port}
                  data-of={n.id}
                  cx={p.x}
                  cy={p.y}
                  r={5 / Math.min(1.4, Math.max(0.6, view.k))}
                />
              );
            }),
          )}
        </g>
      </svg>
      {target && (
        <textarea
          key={target.id}
          className="dgEdit"
          aria-label="도형 이름"
          autoFocus
          maxLength={500}
          defaultValue={target.label}
          onFocus={(e) => e.target.select()}
          style={{
            left: target.x * view.k + view.x - 2,
            top: target.y * view.k + view.y - 2,
            width: Math.max(130, target.w * view.k + 4),
            height: Math.max(34, (target.type === "entity" ? HEAD : target.h) * view.k + 4),
            fontSize: Math.max(12, face(target.type).size * view.k),
          }}
          // Leaving the field keeps what was typed, unless a key ended it.
          onBlur={(e) => !e.currentTarget.dataset.end && rename(target.id, e.currentTarget.value, "")}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            const end =
              e.key === "Escape" ||
              (e.key === "Enter" && !e.shiftKey) ||
              (e.key === "Tab" && !e.shiftKey && data.kind === "mindmap");
            if (!end) return;
            e.preventDefault();
            const field = e.currentTarget;
            field.dataset.end = e.key;
            svg.current?.focus({ preventScroll: true });
            if (e.key === "Escape") edit("");
            else rename(target.id, field.value, e.key === "Tab" ? "Tab" : "");
          }}
        />
      )}
    </div>
  );
}
