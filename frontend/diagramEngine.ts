// The model behind the diagram window: three kinds of structured drawings, the
// size and text of every shape, the route of every line, the automatic layout
// and the file format. Everything is pure and deterministic, so Node can test
// it and the screen and the PNG always agree; only the last part touches a
// canvas. Nothing here reads SVG.

export type Kind = "flowchart" | "mindmap" | "erd";
export type Port = "t" | "r" | "b" | "l";
export type NodeType =
  | "process" | "decision" | "terminal" | "data"
  | "root" | "branch" | "leaf"
  | "entity";
export type Field = { id: string; name: string; type: string; pk?: boolean; fk?: boolean };
export type DiagramNode = {
  id: string;
  type: NodeType;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  color?: string;
  fields?: Field[];
};
export type Cardinality = "" | "1:1" | "1:N" | "N:M";
export type DiagramEdge = {
  id: string;
  from: string;
  fromPort: Port;
  to: string;
  toPort: Port;
  label?: string;
  arrow: "end" | "both" | "none";
  style?: "solid" | "dashed";
  cardinality?: Cardinality;
};
export type DiagramData = {
  version: 1;
  kind: Kind;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
};
export type Box = { x: number; y: number; w: number; h: number };
export type Pt = { x: number; y: number };

export const MAX_NODES = 300;
export const MAX_EDGES = 600;
export const MAX_FIELDS = 60;
export const MAX_JSON_BYTES = 1024 * 1024;
const MAX_LABEL = 500, MAX_FIELD_TEXT = 80, MAX_AT = 100000, MAX_SIZE = 4000;

export const kindNames: Record<Kind, string> = {
  flowchart: "순서도",
  mindmap: "마인드맵",
  erd: "ERD",
};
export const nodeTypes: Record<Kind, NodeType[]> = {
  flowchart: ["process", "decision", "terminal", "data"],
  mindmap: ["root", "branch", "leaf"],
  erd: ["entity"],
};
export const typeNames: Record<NodeType, string> = {
  process: "프로세스",
  decision: "조건",
  terminal: "시작·종료",
  data: "데이터",
  root: "중심 주제",
  branch: "하위 주제",
  leaf: "하위 주제",
  entity: "테이블",
};
export const PORTS: Port[] = ["t", "r", "b", "l"];
const isKind = (v: unknown): v is Kind =>
  v === "flowchart" || v === "mindmap" || v === "erd";

let counter = 0;
export const newId = (prefix = "n") =>
  prefix + Date.now().toString(36) + (counter++).toString(36);
export const emptyDiagram = (kind: Kind): DiagramData => ({
  version: 1,
  kind,
  nodes: [],
  edges: [],
});

// ---- Text and sizes ------------------------------------------------------

// A little wider than Malgun Gothic really is, so that text fits its shape in
// whatever font the computer has.
export function textWidth(text: string, size: number): number {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    n +=
      c > 0x2e7f || (c >= 0x1100 && c < 0x1200) ? 1
      : " iIjl.,:;'|!()[]".includes(ch) ? 0.34
      : "mwMW@%".includes(ch) ? 0.94
      : c >= 65 && c <= 90 ? 0.7
      : 0.59;
  }
  return n * size;
}
export function wrapText(text: string, room: number, size: number): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    let line = "";
    // Words stay whole while they fit on a line of their own.
    for (const word of raw.split(/(?<=\s)/)) {
      if (textWidth((line + word).trimEnd(), size) <= room) {
        line += word;
        continue;
      }
      if (line) out.push(line.trimEnd());
      line = word;
      while (textWidth(line.trimEnd(), size) > room) {
        let cut = "";
        for (const ch of line) {
          if (cut && textWidth(cut + ch, size) > room) break;
          cut += ch;
        }
        out.push(cut);
        line = line.slice(cut.length);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}
export function clipText(text: string, room: number, size: number): string {
  if (textWidth(text, size) <= room) return text;
  let cut = "";
  for (const ch of text) {
    if (textWidth(cut + ch + "…", size) > room) break;
    cut += ch;
  }
  return cut + "…";
}

// The look of each shape, shared by the screen and the picture.
export const HEAD = 32, ROW = 24, SKEW = 14;
export function face(type: NodeType) {
  if (type === "root") return { size: 15, bold: true, line: 21, room: 260 };
  if (type === "branch") return { size: 13, bold: true, line: 18, room: 240 };
  if (type === "entity") return { size: 13, bold: true, line: 18, room: 320 };
  return { size: 13, bold: false, line: 18, room: type === "decision" ? 170 : 220 };
}
export const labelLines = (n: Pick<DiagramNode, "type" | "label">): string[] => {
  const f = face(n.type);
  return n.type === "entity"
    ? [clipText(n.label.replace(/\n/g, " "), f.room, f.size)]
    : wrapText(n.label, f.room, f.size);
};
export const fieldTag = (f: Field) =>
  f.pk && f.fk ? "PK·FK" : f.pk ? "PK" : f.fk ? "FK" : "";
// Columns of a table: where the tag ends, and the room of a name and a type.
export const TAG = 50, FIELD_NAME = 180, FIELD_TYPE = 130;

const even = (v: number) => Math.ceil(v / 2) * 2;
export function measure(n: Pick<DiagramNode, "type" | "label" | "fields">): { w: number; h: number } {
  const f = face(n.type);
  const lines = labelLines(n);
  const tw = Math.max(...lines.map((l) => textWidth(l, f.size) * (f.bold ? 1.06 : 1)));
  const th = lines.length * f.line;
  const size = (w: number, h: number) => ({ w: even(w), h: even(h) });
  switch (n.type) {
    case "decision": {
      // The text box has to fit inside the slopes of the diamond.
      const h = Math.max(72, th * 2 + 16);
      return size(Math.max(130, tw / (1 - th / h) + 24), h);
    }
    case "terminal":
      return size(Math.max(110, tw + 44), Math.max(40, th + 20));
    case "data":
      return size(Math.max(130, tw + 28 + SKEW * 2), Math.max(44, th + 24));
    case "root":
      return size(Math.max(110, tw + 44), Math.max(46, th + 24));
    case "branch":
      return size(Math.max(70, tw + 30), Math.max(36, th + 16));
    case "leaf":
      return size(Math.max(56, tw + 24), Math.max(30, th + 12));
    case "entity": {
      let w = tw + 28;
      for (const d of n.fields ?? [])
        w = Math.max(
          w,
          TAG + Math.min(FIELD_NAME, textWidth(d.name, 12)) + 16 +
            Math.min(FIELD_TYPE, textWidth(d.type, 12)) + 12,
        );
      return size(Math.max(180, w), HEAD + Math.max(1, n.fields?.length ?? 0) * ROW + 4);
    }
    default:
      return size(Math.max(120, tw + 32), Math.max(44, th + 24));
  }
}
// As large as its content needs, around the same middle. A table keeps its
// corner instead, because it grows downwards while fields are typed.
export function fit<T extends DiagramNode>(n: T): T {
  const { w, h } = measure(n);
  if (w === n.w && h === n.h) return n;
  return n.type === "entity"
    ? { ...n, w, h }
    : { ...n, x: Math.round(n.x + (n.w - w) / 2), y: Math.round(n.y + (n.h - h) / 2), w, h };
}
export function createNode(type: NodeType, label: string, more: Partial<DiagramNode> = {}): DiagramNode {
  const n: DiagramNode = { id: newId(), type, x: 0, y: 0, w: 0, h: 0, label, ...more };
  return { ...n, ...measure(n) };
}

export const centre = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const overlaps = (a: Box, b: Box, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
export function extent(boxes: Box[]): Box {
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return {
    x, y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}
// The nearest place below and to the right where nothing is in the way.
export function freeSpot(nodes: Box[], box: Box, gap = 16): Pt {
  let { x, y } = box;
  for (let i = 0; i < 2000; i++) {
    const hit = nodes.find((n) => overlaps(n, { ...box, x, y }, gap));
    if (!hit) break;
    if (i % 24 === 23) {
      x += 60;
      y = box.y;
    } else y = hit.y + hit.h + gap;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

// ---- Lines ---------------------------------------------------------------

const dir: Record<Port, Pt> = {
  t: { x: 0, y: -1 }, r: { x: 1, y: 0 }, b: { x: 0, y: 1 }, l: { x: -1, y: 0 },
};
export function portAt(n: DiagramNode, port: Port): Pt {
  const c = centre(n);
  // The sides of a parallelogram lean, and a table is joined at its name.
  const lean = n.type === "data" ? SKEW / 2 : 0;
  const y = n.type === "entity" ? n.y + HEAD / 2 : c.y;
  if (port === "t") return { x: c.x, y: n.y };
  if (port === "b") return { x: c.x, y: n.y + n.h };
  return port === "l" ? { x: n.x + lean, y } : { x: n.x + n.w - lean, y };
}
export const nearestPort = (n: DiagramNode, p: Pt): Port =>
  PORTS.reduce((best, port) => {
    const d = (q: Port) => {
      const at = portAt(n, q);
      return Math.hypot(at.x - p.x, at.y - p.y);
    };
    return d(port) < d(best) ? port : best;
  });

export type Route = {
  points: Pt[];
  // A mind map has one smooth curve instead of corners.
  curve?: [Pt, Pt, Pt, Pt];
  mid: Pt;
  cost: number;
};
const STUB = 22, CLEAR = 9;
function crosses(a: Pt, b: Pt, r: Box, pad: number) {
  return (
    Math.max(a.x, b.x) > r.x - pad && Math.min(a.x, b.x) < r.x + r.w + pad &&
    Math.max(a.y, b.y) > r.y - pad && Math.min(a.y, b.y) < r.y + r.h + pad
  );
}
// Drops repeated points and the ones in the middle of a straight run.
function tidyPath(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const a = out[out.length - 1], b = out[out.length - 2];
    if (a && a.x === p.x && a.y === p.y) continue;
    if (a && b && ((b.x === a.x && a.x === p.x) || (b.y === a.y && a.y === p.y))) {
      // Not across a turn back, which the cost has to see.
      const back = (a.x - b.x) * (p.x - a.x) + (a.y - b.y) * (p.y - a.y) < 0;
      if (!back) out.pop();
    }
    out.push(p);
  }
  return out;
}
const length = (pts: Pt[]) =>
  pts.slice(1).reduce((n, p, i) => n + Math.abs(p.x - pts[i].x) + Math.abs(p.y - pts[i].y), 0);

function longestMiddle(pts: Pt[]): Pt {
  let best = 0, mid = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    // A level run is the better place for words.
    const n = Math.abs(b.x - a.x) * 1.2 + Math.abs(b.y - a.y);
    if (n > best) {
      best = n;
      mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }
  return mid;
}

// The cheapest path of level and upright runs that leaves and arrives square
// to the ports and stays out of the other shapes where it can.
export function routeOrthogonal(
  from: DiagramNode, fromPort: Port, to: DiagramNode, toPort: Port, all: DiagramNode[] = [],
): Route {
  const p = portAt(from, fromPort), q = portAt(to, toPort);
  const a = { x: p.x + dir[fromPort].x * STUB, y: p.y + dir[fromPort].y * STUB };
  const b = { x: q.x + dir[toPort].x * STUB, y: q.y + dir[toPort].y * STUB };
  const area = extent([
    { ...a, w: 0, h: 0 }, { ...b, w: 0, h: 0 }, from, to,
  ]);
  const others = all
    .filter((n) => n.id !== from.id && n.id !== to.id && overlaps(n, area, 30))
    .slice(0, 12);
  const walls: [Box, number, number][] = [
    [from, 0, 900], [to, 0, 900],
    ...others.map((n): [Box, number, number] => [n, CLEAR, 420]),
  ];
  const xs = new Set([(a.x + b.x) / 2]), ys = new Set([(a.y + b.y) / 2]);
  for (const n of [from, to, ...others]) {
    xs.add(n.x - STUB).add(n.x + n.w + STUB);
    ys.add(n.y - STUB).add(n.y + n.h + STUB);
  }
  let best: Pt[] = [], cost = Infinity, hits = Infinity;
  const consider = (...via: Pt[]) => {
    const pts = tidyPath([p, a, ...via, b, q]);
    let c = length(pts) + (pts.length - 2) * 26;
    if (c >= cost) return;
    let wall = 0;
    for (let i = 1; i < pts.length; i++) {
      const s = pts[i - 1], e = pts[i];
      // A tiny step in a line looks like a mistake.
      if (Math.abs(e.x - s.x) + Math.abs(e.y - s.y) < 14) wall += 70;
      if (i > 1) {
        const o = pts[i - 2];
        if ((s.x - o.x) * (e.x - s.x) + (s.y - o.y) * (e.y - s.y) < 0) wall += 1200;
      }
      for (const [box, pad, price] of walls) {
        // The first and the last run touch the shapes that they join.
        if ((i === 1 && box === from) || (i === pts.length - 1 && box === to)) continue;
        if (crosses(s, e, box, pad)) wall += price;
      }
    }
    c += wall;
    if (c < cost) {
      cost = c;
      best = pts;
      hits = wall;
    }
  };
  if (a.x === b.x || a.y === b.y) consider();
  consider({ x: b.x, y: a.y });
  consider({ x: a.x, y: b.y });
  for (const x of xs) consider({ x, y: a.y }, { x, y: b.y });
  for (const y of ys) consider({ x: a.x, y }, { x: b.x, y });
  if (hits > 0)
    for (const x of xs)
      for (const y of ys) {
        consider({ x, y: a.y }, { x, y }, { x: b.x, y });
        consider({ x: a.x, y }, { x, y }, { x, y: b.y });
      }
  return { points: best, mid: longestMiddle(best), cost };
}
function routeCurve(from: DiagramNode, fromPort: Port, to: DiagramNode, toPort: Port): Route {
  const p = portAt(from, fromPort), q = portAt(to, toPort);
  const reach = Math.max(24, Math.min(140, Math.hypot(q.x - p.x, q.y - p.y) / 2));
  const c: Pt = { x: p.x + dir[fromPort].x * reach, y: p.y + dir[fromPort].y * reach };
  const d: Pt = { x: q.x + dir[toPort].x * reach, y: q.y + dir[toPort].y * reach };
  const at = (u: number, v: number, w: number, z: number) => (u + 3 * v + 3 * w + z) / 8;
  return {
    points: [p, q],
    curve: [p, c, d, q],
    mid: { x: at(p.x, c.x, d.x, q.x), y: at(p.y, c.y, d.y, q.y) },
    cost: Math.hypot(q.x - p.x, q.y - p.y),
  };
}
export function route(
  data: DiagramData, e: DiagramEdge, by: Map<string, DiagramNode> = index(data),
): Route | undefined {
  const from = by.get(e.from), to = by.get(e.to);
  if (!from || !to) return;
  return data.kind === "mindmap"
    ? routeCurve(from, e.fromPort, to, e.toPort)
    : routeOrthogonal(from, e.fromPort, to, e.toPort, data.nodes);
}
export const index = (data: DiagramData) => new Map(data.nodes.map((n) => [n.id, n]));

export const LABEL = 200;
export const labelBox = (text: string, at: Pt): Box => {
  const w = textWidth(clipText(text, LABEL, 12), 12) + 8;
  return { x: at.x - w / 2, y: at.y - 9, w, h: 18 };
};
// All lines of a drawing, with their words where they cover neither a shape nor
// other words, if there is such a place on the line.
export function routesOf(data: DiagramData): (Route | undefined)[] {
  const by = index(data);
  const routes = data.edges.map((e) => route(data, e, by));
  const taken: Box[] = [];
  data.edges.forEach((e, i) => {
    const r = routes[i];
    if (!r || !e.label) return;
    if (r.curve) return void taken.push(labelBox(e.label, r.mid));
    let best = r.mid, cost = Infinity;
    r.points.slice(1).forEach((b, k) => {
      const a = r.points[k], run = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const at = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        const own = labelBox(e.label!, at);
        // A level run has to show on both sides of the words.
        const short = a.y === b.y ? Math.max(0, own.w + 16 - run) : Math.max(0, 34 - run);
        let c = Math.abs(t - 0.5) * 40 + short * 3 - Math.min(run, 120) * 0.2;
        for (const n of data.nodes) if (overlaps(own, n, 2)) c += 400;
        for (const box of taken) if (overlaps(own, box, 3)) c += 500;
        if (c < cost) {
          cost = c;
          best = at;
        }
      }
    });
    taken.push(labelBox(e.label, best));
    routes[i] = { ...r, mid: best };
  });
  return routes;
}

// How often two lines cross, and how much they run on top of each other.
function tangle(a: Pt[], b: Pt[], joined: boolean): number {
  let n = 0;
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      const [p, q, s, t] = [a[i - 1], a[i], b[j - 1], b[j]];
      const flat = p.y === q.y, other = s.y === t.y;
      if (flat !== other) {
        const [h1, h2, v1, v2] = flat ? [p, q, s, t] : [s, t, p, q];
        if (
          v1.x > Math.min(h1.x, h2.x) && v1.x < Math.max(h1.x, h2.x) &&
          h1.y > Math.min(v1.y, v2.y) && h1.y < Math.max(v1.y, v2.y)
        )
          n += 260;
      } else if (!joined) {
        const over = flat
          ? Math.abs(p.y - s.y) < 4 && Math.min(Math.max(p.x, q.x), Math.max(s.x, t.x)) - Math.max(Math.min(p.x, q.x), Math.min(s.x, t.x))
          : Math.abs(p.x - s.x) < 4 && Math.min(Math.max(p.y, q.y), Math.max(s.y, t.y)) - Math.max(Math.min(p.y, q.y), Math.min(s.y, t.y));
        if (over && over > 2) n += 220;
      }
    }
  return n;
}
// After a layout: each line in turn takes the sides where it gets in the way
// of the others least.
function untangle(data: DiagramData): DiagramData {
  if (data.kind === "mindmap" || data.edges.length > 160) return data;
  const by = index(data);
  const edges = [...data.edges], routes = edges.map((e) => route(data, e, by));
  const sides: Port[] = data.kind === "erd" ? ["r", "l"] : PORTS;
  const price = (e: DiagramEdge, r: Route, at: number) => {
    let c = r.cost + leaning(data.kind, e.fromPort, e.toPort);
    edges.forEach((o, i) => {
      const other = routes[i];
      if (i === at || !other) return;
      if (by.get(e.from)?.type === "decision" && o.from === e.from && o.fromPort === e.fromPort) c += 160;
      // Coming in where another line goes out reads as one line.
      if ((o.from === e.to && o.fromPort === e.toPort) || (o.to === e.from && o.toPort === e.fromPort)) c += 220;
      c += tangle(r.points, other.points, o.from === e.from || o.to === e.to);
    });
    return c;
  };
  // Lines that lead back up have more ways to go, so they step aside first.
  const back = (e: DiagramEdge) => by.get(e.to)!.y < by.get(e.from)!.y;
  const order = edges.map((_, i) => i);
  for (const i of [...order.filter((i) => back(edges[i])), ...order.filter((i) => !back(edges[i]))]) {
    const e = edges[i], now = routes[i];
    if (!now) continue;
    let best = e, line = now, cost = price(e, now, i);
    for (const fromPort of sides)
      for (const toPort of sides) {
        const next = { ...e, fromPort, toPort }, r = route(data, next, by)!;
        if (r.cost >= cost) continue;
        const c = price(next, r, i);
        if (c < cost) {
          best = next;
          line = r;
          cost = c;
        }
      }
    edges[i] = best;
    routes[i] = line;
  }
  return { ...data, edges };
}

// The path with rounded corners, as SVG path data. The picture draws the same
// turns with arcTo.
export const TURN = 7;
export function pathOf(r: Route): string {
  const t = (n: number) => +n.toFixed(1);
  if (r.curve) {
    const [p, c, d, q] = r.curve;
    return `M${t(p.x)} ${t(p.y)}C${t(c.x)} ${t(c.y)} ${t(d.x)} ${t(d.y)} ${t(q.x)} ${t(q.y)}`;
  }
  const pts = r.points;
  let out = `M${t(pts[0].x)} ${t(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const back = Math.hypot(b.x - a.x, b.y - a.y), on = Math.hypot(c.x - b.x, c.y - b.y);
    const k = Math.min(TURN, back / 2, on / 2);
    out += `L${t(b.x + ((a.x - b.x) / back) * k)} ${t(b.y + ((a.y - b.y) / back) * k)}`;
    out += `Q${t(b.x)} ${t(b.y)} ${t(b.x + ((c.x - b.x) / on) * k)} ${t(b.y + ((c.y - b.y) / on) * k)}`;
  }
  const z = pts[pts.length - 1];
  return out + `L${t(z.x)} ${t(z.y)}`;
}
// A filled head that points into the port.
export function arrowHead(tip: Pt, port: Port): Pt[] {
  const d = dir[port];
  const back = { x: tip.x + d.x * 10, y: tip.y + d.y * 10 };
  return [
    tip,
    { x: back.x + d.y * 4.5, y: back.y + d.x * 4.5 },
    { x: back.x - d.y * 4.5, y: back.y - d.x * 4.5 },
  ];
}
// Where "1" and "N" stand beside the two ends of a relation.
export function cardinalityMarks(e: DiagramEdge, from: DiagramNode, to: DiagramNode): [Pt & { text: string }, Pt & { text: string }] | undefined {
  if (!e.cardinality) return;
  const [a, b] = e.cardinality.split(":");
  const mark = (n: DiagramNode, port: Port, text: string) => {
    const p = portAt(n, port), d = dir[port];
    return { x: p.x + d.x * 12 + (d.x ? 0 : 10), y: p.y + d.y * 12 - (d.y ? 0 : 10), text };
  };
  return [mark(from, e.fromPort, a), mark(to, e.toPort, b)];
}

// Which two sides join best: the cheapest route, leaning towards the sides that
// a reader expects in this kind of drawing. `busy` sides of `from` cost more,
// so the answers of a condition leave in different directions. `start` is the
// side that the user pulled the line from.
const leaning = (kind: Kind, from: Port, to: Port) =>
  kind === "flowchart"
    ? (from === "b" ? 0 : 34) + (to === "t" ? 0 : 34) + (to === "b" ? 40 : 0)
    : 0;
export function bestPorts(
  data: DiagramData, from: DiagramNode, to: DiagramNode, busy: Port[] = [], start?: Port,
): { fromPort: Port; toPort: Port } {
  if (data.kind === "mindmap") {
    const right = centre(to).x >= centre(from).x;
    return { fromPort: start ?? (right ? "r" : "l"), toPort: right ? "l" : "r" };
  }
  const sides: Port[] = data.kind === "erd" ? ["r", "l"] : PORTS;
  const starts = start ? [start] : sides;
  let best = { fromPort: starts[0], toPort: sides[0] }, cost = Infinity;
  for (const fromPort of starts)
    for (const toPort of sides) {
      let c = routeOrthogonal(from, fromPort, to, toPort, data.nodes).cost;
      c += leaning(data.kind, fromPort, toPort);
      if (busy.includes(fromPort)) c += 160;
      if (c < cost) {
        cost = c;
        best = { fromPort, toPort };
      }
    }
  return best;
}
export function connect(
  data: DiagramData, from: string, to: string, more: Partial<DiagramEdge> = {},
): { data: DiagramData; id: string; error?: string } {
  const by = index(data), a = by.get(from), b = by.get(to);
  const no = (error: string) => ({ data, id: "", error });
  if (!a || !b) return no("연결할 도형을 찾을 수 없습니다.");
  if (from === to) return no("같은 도형끼리는 연결할 수 없습니다.");
  const twin = data.edges.find((e) => e.from === from && e.to === to);
  if (twin) return { data, id: twin.id, error: "이미 연결되어 있습니다." };
  if (data.edges.length >= MAX_EDGES) return no(`연결선은 ${MAX_EDGES}개까지 만들 수 있습니다.`);
  const busy = a.type === "decision"
    ? data.edges.filter((e) => e.from === from).map((e) => e.fromPort)
    : [];
  const auto = bestPorts(data, a, b, busy, more.fromPort);
  const id = newId("e");
  const edge: DiagramEdge = {
    id, from, to, ...auto,
    arrow: data.kind === "flowchart" ? "end" : "none",
    ...(data.kind === "erd" ? { cardinality: "1:N" as const } : {}),
    ...more,
  };
  return { data: { ...data, edges: [...data.edges, edge] }, id };
}
// A topic goes with everything below it, any other shape with its lines.
export function removeItem(data: DiagramData, id: string, line = false): DiagramData {
  const own = data.kind === "mindmap" && !line ? branchOf(data, id) : new Set([id]);
  return {
    ...data,
    nodes: line ? data.nodes : data.nodes.filter((n) => !own.has(n.id)),
    edges: data.edges.filter((e) => (line ? e.id !== id : !own.has(e.from) && !own.has(e.to))),
  };
}

// ---- Automatic layout ----------------------------------------------------

type Place = Map<string, Pt>;
type Link = [string, string];

// Least squares positions with a minimum distance between neighbours: the
// order stays and nothing can overlap (pool adjacent violators).
function settle(wanted: number[], sizes: number[], gap: number, weight?: number[]): number[] {
  const offset: number[] = [];
  let run = 0;
  sizes.forEach((s, i) => {
    offset.push(run + s / 2);
    run += s + gap;
  });
  const pools: { sum: number; mass: number; n: number }[] = [];
  wanted.forEach((w, i) => {
    const mass = weight?.[i] ?? 1;
    pools.push({ sum: (w - offset[i]) * mass, mass, n: 1 });
    while (pools.length > 1) {
      const b = pools[pools.length - 1], a = pools[pools.length - 2];
      if (a.sum / a.mass <= b.sum / b.mass) break;
      pools.pop();
      a.sum += b.sum;
      a.mass += b.mass;
      a.n += b.n;
    }
  });
  const out: number[] = [];
  for (const p of pools) for (let i = 0; i < p.n; i++) out.push(p.sum / p.mass + offset[out.length]);
  return out;
}

// Connected parts, in the order of their first node.
function parts(nodes: DiagramNode[], links: Link[]): DiagramNode[][] {
  const near = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const [a, b] of links) {
    near.get(a)!.push(b);
    near.get(b)!.push(a);
  }
  const seen = new Set<string>(), out: DiagramNode[][] = [];
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const own = new Set([n.id]);
    for (const id of own) for (const to of near.get(id)!) own.add(to);
    own.forEach((id) => seen.add(id));
    out.push(nodes.filter((m) => own.has(m.id)));
  }
  return out;
}

// Ranks from top to bottom. Lines that skip a rank hold a place in it, so that
// they have a lane of their own between the shapes.
function layered(nodes: DiagramNode[], links: Link[]): Place {
  const GAP = 48, DROP = 62, LANE = 18;
  const out = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const [a, b] of links) out.get(a)!.push(b);
  // Lines that close a loop do not count for the ranks.
  const state = new Map<string, number>(), forward: Link[] = [];
  const visit = (root: string) => {
    const stack: [string, number][] = [[root, 0]];
    state.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const next = out.get(top[0])![top[1]++];
      if (next === undefined) {
        state.set(top[0], 2);
        stack.pop();
      } else if (state.get(next) !== 1) {
        forward.push([top[0], next]);
        if (!state.has(next)) {
          state.set(next, 1);
          stack.push([next, 0]);
        }
      }
    }
  };
  const entered = new Set(links.map(([, b]) => b));
  for (const n of nodes) if (!entered.has(n.id) && !state.has(n.id)) visit(n.id);
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);
  const before = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const after = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const waiting = new Map(nodes.map((n) => [n.id, 0]));
  for (const [a, b] of forward) {
    after.get(a)!.push(b);
    waiting.set(b, waiting.get(b)! + 1);
  }
  const rank = new Map<string, number>();
  const queue = nodes.filter((n) => !waiting.get(n.id)).map((n) => n.id);
  queue.forEach((id) => rank.set(id, 0));
  for (const id of queue)
    for (const to of after.get(id)!) {
      rank.set(to, Math.max(rank.get(to) ?? 0, rank.get(id)! + 1));
      waiting.set(to, waiting.get(to)! - 1);
      if (!waiting.get(to)) queue.push(to);
    }
  // Ranks with the places held by long lines.
  const size = new Map(nodes.map((n) => [n.id, n as { w: number; h: number }]));
  const rows: string[][] = [];
  for (const id of queue) (rows[rank.get(id)!] ??= []).push(id);
  const down = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const join = (a: string, b: string) => {
    down.get(a)!.push(b);
    before.get(b)!.push(a);
  };
  // The main way through: the only line out of a step or the first answer of a
  // condition. It runs straight down and the rest makes room for it.
  const main = new Set<string>(), led = new Set<string>();
  for (const n of nodes) {
    const to = links.find(([a, b]) => a === n.id && rank.get(b)! > rank.get(a)!)?.[1];
    if (!to || led.has(to) || (n.type !== "decision" && after.get(n.id)!.length > 1)) continue;
    led.add(to);
    main.add(n.id + "\u0000" + to);
  }
  const straight = new Set<string>();
  const extra = forward.reduce((n, [a, b]) => n + rank.get(b)! - rank.get(a)! - 1, 0);
  for (const [a, b] of forward) {
    let last = a;
    const firm = main.has(a + "\u0000" + b);
    if (extra <= 2000)
      for (let r = rank.get(a)! + 1; r < rank.get(b)!; r++) {
        const id = `\u0000${a}\u0000${b}\u0000${r}`;
        size.set(id, { w: LANE, h: 0 });
        before.set(id, []);
        down.set(id, []);
        rows[r].push(id);
        join(last, id);
        if (firm) straight.add(last + "\u0001" + id);
        last = id;
      }
    join(last, b);
    if (firm) straight.add(last + "\u0001" + b);
  }
  // Order within a rank: the average place of the neighbours, back and forth.
  const place = new Map<string, number>();
  const number = () => rows.forEach((row) => row.forEach((id, i) => place.set(id, i)));
  const crossings = () => {
    let n = 0;
    for (const row of rows) {
      const ends: [number, number][] = [];
      row.forEach((id, i) => down.get(id)!.forEach((to) => ends.push([i, place.get(to)!])));
      if (ends.length > 400) return 0;
      for (let i = 0; i < ends.length; i++)
        for (let j = i + 1; j < ends.length; j++)
          if ((ends[i][0] - ends[j][0]) * (ends[i][1] - ends[j][1]) < 0) n++;
    }
    return n;
  };
  number();
  let best = rows.map((r) => [...r]), least = crossings();
  for (let sweep = 0; sweep < 10 && least; sweep++) {
    const up = sweep % 2 === 1, to = up ? down : before;
    for (const row of up ? [...rows].reverse() : rows) {
      const key = new Map(
        row.map((id) => {
          const near = to.get(id)!;
          return [id, near.length ? near.reduce((n, x) => n + place.get(x)!, 0) / near.length : place.get(id)!];
        }),
      );
      row.sort((a, b) => key.get(a)! - key.get(b)! || place.get(a)! - place.get(b)!);
      row.forEach((id, i) => place.set(id, i));
    }
    const n = crossings();
    if (n < least) {
      least = n;
      best = rows.map((r) => [...r]);
    }
  }
  // Across: every shape moves towards the middle of its neighbours.
  const x = new Map<string, number>();
  for (const row of best) {
    const sizes = row.map((id) => size.get(id)!.w);
    settle(row.map(() => 0), sizes, GAP).forEach((v, i) => x.set(row[i], v));
  }
  const firm = (a: string, b: string) => straight.has(a + "\u0001" + b) || straight.has(b + "\u0001" + a);
  const pull = (row: string[], to: Map<string, string[]>) => {
    const want = row.map((id) => {
      const all = to.get(id)!, lead = all.filter((v) => firm(id, v));
      const near = lead.length ? lead : all;
      return near.length ? near.reduce((n, v) => n + x.get(v)!, 0) / near.length : x.get(id)!;
    });
    const mass = row.map((id) => (to.get(id)!.some((v) => firm(id, v)) ? 200 : 1));
    settle(want, row.map((id) => size.get(id)!.w), GAP, mass).forEach((v, i) => x.set(row[i], v));
  };
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const row of best) pull(row, before);
    for (const row of [...best].reverse()) pull(row, down);
  }
  // The last word is the children's: a parent stands over their middle.
  const out2: Place = new Map();
  let y = 0;
  for (const row of best) {
    const h = Math.max(...row.map((id) => size.get(id)!.h));
    for (const id of row)
      if (rank.has(id)) {
        const s = size.get(id)!;
        out2.set(id, { x: x.get(id)! - s.w / 2, y: y + (h - s.h) / 2 });
      }
    y += h + DROP;
  }
  return out2;
}

// A tree that grows to both sides of its root. In 'keep' every main branch
// stays on the side where it is now.
function tree(
  nodes: DiagramNode[], links: Link[], root: DiagramNode, across: number, gap: number, keep: boolean,
): Place {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const near = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const [a, b] of links) near.get(a)!.push(b);
  for (const [a, b] of links) near.get(b)!.push(a);
  const kids = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const into = new Set(links.filter(([, b]) => b === root.id).map(([a]) => a));
  const seen = new Set([root.id]);
  const mid = centre(root).x;
  const order = [root.id];
  for (const id of order) {
    const own = near.get(id)!.filter((to) => !seen.has(to) && (seen.add(to), true));
    own.forEach((to) => order.push(to));
    // From top to bottom as they stand now; a new drawing keeps its own order.
    own.sort((a, b) => {
      const m = by.get(a)!, n = by.get(b)!;
      if (id === root.id) {
        // Tables that others refer to stand on the left, as relations are read.
        if (root.type === "entity" && into.has(a) !== into.has(b)) return Number(into.has(a)) - Number(into.has(b));
        const side = Number(centre(m).x < mid) - Number(centre(n).x < mid);
        if (side) return side;
      }
      return centre(m).y - centre(n).y;
    });
    kids.set(id, own);
  }
  // How far a branch reaches above and below the line that its shape hangs on:
  // the middle of a topic, the name of a table.
  const head = (n: DiagramNode) => (n.type === "entity" ? HEAD / 2 : n.h / 2);
  const up = new Map<string, number>(), low = new Map<string, number>();
  const tall = (id: string) => up.get(id)! + low.get(id)!;
  const stacked = (list: string[]) => {
    const sum = list.reduce((n, k) => n + tall(k) + gap, -gap);
    const first = up.get(list[0])!, last = sum - low.get(list[list.length - 1])!;
    return { above: (first + last) / 2, below: sum - (first + last) / 2 };
  };
  for (const id of [...order].reverse()) {
    const own = kids.get(id)!, n = by.get(id)!;
    const list = own.length && id !== root.id ? stacked(own) : { above: 0, below: 0 };
    up.set(id, Math.max(head(n), list.above));
    low.set(id, Math.max(n.h - head(n), list.below));
  }
  const main = kids.get(root.id)!;
  let split = main.length;
  if (keep) split = main.filter((id) => centre(by.get(id)!).x >= mid).length;
  else if (main.length > 1) {
    const sum = (list: string[]) => list.reduce((n, k) => n + tall(k) + gap, 0);
    const all = sum(main);
    let best = Infinity;
    for (let i = 1; i <= main.length; i++) {
      const d = Math.abs(all - 2 * sum(main.slice(0, i)));
      if (d < best) {
        best = d;
        split = i;
      }
    }
  }
  const place: Place = new Map([[root.id, { x: -root.w / 2, y: -head(root) }]]);
  const stack: [string[], DiagramNode, Pt, boolean][] = [
    [main.slice(0, split), root, place.get(root.id)!, true],
    [main.slice(split), root, place.get(root.id)!, false],
  ];
  while (stack.length) {
    const [list, parent, from, toRight] = stack.pop()!;
    if (!list.length) continue;
    let y = from.y + head(parent) - stacked(list).above;
    for (const id of list) {
      const n = by.get(id)!;
      const at = {
        x: toRight ? from.x + parent.w + across : from.x - across - n.w,
        y: y + up.get(id)! - head(n),
      };
      place.set(id, at);
      stack.push([kids.get(id)!, n, at, toRight]);
      y += tall(id) + gap;
    }
  }
  return place;
}

// Places finished parts next to each other in rows.
function shelve(list: { nodes: DiagramNode[]; place: Place }[], gap: number, width: number): Place {
  const out: Place = new Map();
  let x = 0, y = 0, tall = 0;
  for (const { nodes, place } of list) {
    const box = extent(nodes.map((n) => ({ ...place.get(n.id)!, w: n.w, h: n.h })));
    if (x && x + box.w > width) {
      x = 0;
      y += tall + gap;
      tall = 0;
    }
    for (const n of nodes) {
      const p = place.get(n.id)!;
      out.set(n.id, { x: Math.round(p.x - box.x + x), y: Math.round(p.y - box.y + y) });
    }
    x += box.w + gap;
    tall = Math.max(tall, box.h);
  }
  return out;
}

export function mindRoot(nodes: DiagramNode[], edges: Pick<DiagramEdge, "to">[]): DiagramNode {
  const entered = new Set(edges.map((e) => e.to));
  return nodes.find((n) => n.type === "root") ?? nodes.find((n) => !entered.has(n.id)) ?? nodes[0];
}
export function autoLayout(data: DiagramData, keepSides = false): DiagramData {
  if (!data.nodes.length) return data;
  const nodes = data.nodes.map((n) => ({ ...n, ...measure(n) }));
  const known = new Set(nodes.map((n) => n.id));
  const seen = new Set<string>();
  const links = data.edges
    .filter((e) => {
      const key = e.from + "\u0000" + e.to;
      return e.from !== e.to && known.has(e.from) && known.has(e.to) && !seen.has(key) && seen.add(key);
    })
    .map((e): Link => [e.from, e.to]);
  const made = parts(nodes, links).map((part) => {
    const own = new Set(part.map((n) => n.id));
    const inner = links.filter(([a]) => own.has(a));
    if (data.kind === "flowchart") return { nodes: part, place: layered(part, inner) };
    const degree = new Map(part.map((n) => [n.id, 0]));
    for (const [a, b] of inner) {
      degree.set(a, degree.get(a)! + 1);
      degree.set(b, degree.get(b)! + 1);
    }
    const root = data.kind === "mindmap"
      ? mindRoot(part, data.edges.filter((e) => own.has(e.from) && e.from !== e.to))
      : part.reduce((m, n) => (degree.get(n.id)! > degree.get(m.id)! ? n : m));
    return {
      nodes: part,
      place: data.kind === "mindmap"
        ? tree(part, inner, root, 56, 14, keepSides)
        : tree(part, inner, root, 110, 44, false),
    };
  });
  // Linked parts first, so that single shapes fill the rows after them.
  if (data.kind !== "mindmap") made.sort((a, b) => Number(a.nodes.length === 1) - Number(b.nodes.length === 1));
  const biggest = Math.max(...made.map(({ nodes: own, place }) =>
    extent(own.map((n) => ({ ...place.get(n.id)!, w: n.w, h: n.h }))).w));
  const place = shelve(
    made,
    data.kind === "mindmap" ? 70 : data.kind === "erd" ? 90 : 64,
    data.kind === "mindmap" ? 0 : Math.max(1100, biggest),
  );
  const moved: DiagramData = { ...data, nodes: nodes.map((n) => ({ ...n, ...place.get(n.id)! })) };
  // The sides that the lines use follow the new places.
  const by = index(moved);
  const busy = new Map<string, Port[]>();
  const edges = moved.edges.map((e) => {
    const from = by.get(e.from), to = by.get(e.to);
    if (!from || !to || from === to) return e;
    const used = busy.get(from.id) ?? [];
    const ports = bestPorts(moved, from, to, from.type === "decision" ? used : []);
    busy.set(from.id, [...used, ports.fromPort]);
    return { ...e, ...ports };
  });
  return untangle({ ...moved, edges });
}
// Moves everything so that one node is where it was.
function anchor(before: DiagramData, after: DiagramData, id?: string): DiagramData {
  const key = id ?? before.nodes[0]?.id;
  const was = before.nodes.find((n) => n.id === key), now = after.nodes.find((n) => n.id === key);
  if (!was || !now) return after;
  const a = centre(was), b = centre(now);
  const dx = Math.round(a.x - b.x), dy = Math.round(a.y - b.y);
  return dx || dy
    ? { ...after, nodes: after.nodes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })) }
    : after;
}
// The layout without the drawing jumping away from where the user looks.
export function arrange(data: DiagramData): DiagramData {
  const done = autoLayout(data);
  const was = extent(data.nodes), now = extent(done.nodes);
  if (data.kind === "mindmap") return anchor(data, done, mindRoot(data.nodes, data.edges)?.id);
  const dx = Math.round(was.x - now.x), dy = Math.round(was.y - now.y);
  return { ...done, nodes: done.nodes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })) };
}
// A mind map that stands exactly as the layout left it stays tidy while it
// grows. Once something was moved by hand, nothing else is moved.
export function keepTidy(before: DiagramData, after: DiagramData): DiagramData {
  if (before.kind !== "mindmap" || !before.nodes.length || !after.nodes.length) return after;
  const root = mindRoot(before.nodes, before.edges).id;
  if (!after.nodes.some((n) => n.id === root)) return after;
  const ideal = anchor(before, autoLayout(before, true), root);
  const by = index(before);
  const tidy = ideal.nodes.every((n) => {
    const m = by.get(n.id)!;
    return Math.abs(m.x - n.x) <= 2 && Math.abs(m.y - n.y) <= 2;
  });
  return tidy ? anchor(after, autoLayout(after, true), root) : after;
}

// ---- Mind maps -----------------------------------------------------------

export const parentOf = (data: DiagramData, id: string) =>
  data.edges.find((e) => e.to === id)?.from;
export function branchOf(data: DiagramData, id: string): Set<string> {
  const own = new Set([id]);
  for (const at of own) for (const e of data.edges) if (e.from === at) own.add(e.to);
  return own;
}
type Added = { data: DiagramData; id: string; error?: string };
const full = (data: DiagramData): Added => ({
  data, id: "", error: `도형은 ${MAX_NODES}개까지 만들 수 있습니다.`,
});
export function addChildNode(data: DiagramData, parentId: string, label = "새 주제", after = ""): Added {
  const parent = data.nodes.find((n) => n.id === parentId);
  if (!parent) return { data, id: "", error: "상위 주제를 찾을 수 없습니다." };
  if (data.nodes.length >= MAX_NODES || data.edges.length >= MAX_EDGES) return full(data);
  const by = index(data);
  const kids = data.edges.filter((e) => e.from === parentId).map((e) => by.get(e.to)!).filter(Boolean);
  const up = parentOf(data, parentId);
  const grand = up ? by.get(up) : undefined;
  const side = (n: DiagramNode) => centre(n).x >= centre(parent).x;
  const previous = by.get(after);
  // A branch goes on outwards; the root takes the side with fewer branches.
  const right = previous
    ? side(previous)
    : grand
      ? centre(parent).x >= centre(grand).x
      : kids.filter(side).length <= kids.filter((n) => !side(n)).length;
  const node = createNode(parent.type === "root" ? "branch" : "leaf", label);
  const same = kids.filter((n) => side(n) === right);
  const last = previous ?? same.reduce<DiagramNode | undefined>(
    (m, n) => (!m || n.y > m.y ? n : m), undefined);
  const want = {
    x: right ? parent.x + parent.w + 56 : parent.x - 56 - node.w,
    y: last ? last.y + last.h + 14 : centre(parent).y - node.h / 2,
  };
  Object.assign(node, freeSpot(data.nodes, { ...want, w: node.w, h: node.h }, 10));
  const edge: DiagramEdge = {
    id: newId("e"), from: parentId, to: node.id,
    fromPort: right ? "r" : "l", toPort: right ? "l" : "r", arrow: "none",
  };
  const at = previous ? data.edges.findIndex((e) => e.to === after) + 1 : data.edges.length;
  const next = {
    ...data,
    nodes: [...data.nodes, node],
    edges: [...data.edges.slice(0, at), edge, ...data.edges.slice(at)],
  };
  if (!previous) return { data: keepTidy(data, next), id: node.id };
  // The layout goes by the present heights, so a hair below the one before puts
  // it right after that one, however close the next one stands.
  const hair = centre(previous).y + 1 - node.h / 2;
  const close = { ...next, nodes: next.nodes.map((n) => (n.id === node.id ? { ...n, y: hair } : n)) };
  const tidied = keepTidy(data, close);
  return { data: tidied === close ? next : tidied, id: node.id };
}
// The root has no siblings; it gets a child instead.
export function addSiblingNode(data: DiagramData, nodeId: string, label = "새 주제"): Added {
  const parent = parentOf(data, nodeId);
  return parent ? addChildNode(data, parent, label, nodeId) : addChildNode(data, nodeId, label);
}

// ---- Starters ------------------------------------------------------------

function build(
  kind: Kind,
  nodes: [string, NodeType, string, Partial<DiagramNode>?][],
  edges: [string, string, Partial<DiagramEdge>?][],
): DiagramData {
  return autoLayout({
    version: 1,
    kind,
    nodes: nodes.map(([id, type, label, more]) => createNode(type, label, { id, ...more })),
    edges: edges.map(([from, to, more], i) => ({
      id: "e" + (i + 1), from, to, fromPort: "b", toPort: "t",
      arrow: kind === "flowchart" ? "end" : "none",
      ...more,
    })),
  });
}
export const presetFlowchart = () =>
  build(
    "flowchart",
    [
      ["n1", "terminal", "시작"],
      ["n2", "data", "신청서 접수"],
      ["n3", "process", "내용 확인"],
      ["n4", "decision", "승인할까요?"],
      ["n5", "process", "처리 후 결과 안내"],
      ["n6", "process", "보완 요청"],
      ["n7", "terminal", "종료"],
    ],
    [
      ["n1", "n2"], ["n2", "n3"], ["n3", "n4"],
      ["n4", "n5", { label: "예" }],
      ["n4", "n6", { label: "아니요" }],
      ["n5", "n7"],
      ["n6", "n3", { style: "dashed", label: "다시 확인" }],
    ],
  );
export const presetMindmap = () =>
  build(
    "mindmap",
    [
      ["n1", "root", "프로젝트 계획"],
      ["n2", "branch", "목표"],
      ["n3", "branch", "일정"],
      ["n4", "branch", "담당"],
      ["n5", "branch", "위험 요소"],
      ["n6", "leaf", "해결할 문제"],
      ["n7", "leaf", "완료 기준"],
      ["n8", "leaf", "1차 시험"],
      ["n9", "leaf", "정식 적용"],
      ["n10", "leaf", "역할 나누기"],
      ["n11", "leaf", "일정 지연"],
    ],
    [
      ["n1", "n2"], ["n1", "n3"], ["n1", "n4"], ["n1", "n5"],
      ["n2", "n6"], ["n2", "n7"], ["n3", "n8"], ["n3", "n9"],
      ["n4", "n10"], ["n5", "n11"],
    ],
  );
export const presetERD = () => {
  const f = (id: string, name: string, type: string, key = ""): Field => ({
    id, name, type,
    ...(key.includes("P") ? { pk: true } : {}),
    ...(key.includes("F") ? { fk: true } : {}),
  });
  return build(
    "erd",
    [
      ["n1", "entity", "부서", { fields: [f("f1", "dept_id", "INTEGER", "P"), f("f2", "name", "VARCHAR(50)")] }],
      ["n2", "entity", "직원", { fields: [
        f("f1", "emp_id", "INTEGER", "P"), f("f2", "dept_id", "INTEGER", "F"),
        f("f3", "name", "VARCHAR(50)"), f("f4", "joined_at", "DATE"),
      ] }],
      ["n3", "entity", "신청", { fields: [
        f("f1", "request_id", "INTEGER", "P"), f("f2", "emp_id", "INTEGER", "F"),
        f("f3", "title", "VARCHAR(200)"), f("f4", "status", "VARCHAR(20)"),
      ] }],
    ],
    [
      ["n1", "n2", { cardinality: "1:N", label: "소속" }],
      ["n2", "n3", { cardinality: "1:N", label: "작성" }],
    ],
  );
};
export const presets: Record<Kind, () => DiagramData> = {
  flowchart: presetFlowchart,
  mindmap: presetMindmap,
  erd: presetERD,
};
// An empty mind map still needs the topic that everything hangs on.
export const starter = (kind: Kind): DiagramData =>
  kind === "mindmap"
    ? { ...emptyDiagram(kind), nodes: [createNode("root", "중심 주제", { id: "n1" })] }
    : emptyDiagram(kind);

// ---- The file format -----------------------------------------------------

const bytes = (s: string) => new TextEncoder().encode(s).length;
function refuse(text: string): never {
  throw new Error(text);
}
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const COLOR = /^#[0-9a-f]{6}$/i;
// Only what is listed here gets in; anything else in the file is dropped.
function readNode(v: unknown, kind: Kind, i: number): DiagramNode {
  const where = `${i + 1}번째 도형`;
  if (!isObject(v)) refuse(`${where}의 형식이 올바르지 않습니다.`);
  const text = (key: string, max: number, holder: Record<string, unknown> = v) => {
    const s = holder[key];
    if (typeof s !== "string" || [...s].length > max) refuse(`${where}의 ${key} 값이 올바르지 않습니다.`);
    return s as string;
  };
  const number = (key: string, min: number, max: number) => {
    const n = v[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max)
      refuse(`${where}의 ${key} 값이 올바르지 않습니다.`);
    return n as number;
  };
  const id = text("id", 64);
  if (!id) refuse(`${where}의 id 값이 올바르지 않습니다.`);
  if (!nodeTypes[kind].includes(v.type as NodeType))
    refuse(`${where}은(는) ${kindNames[kind]}에서 쓸 수 없는 종류입니다.`);
  const node: DiagramNode = {
    id,
    type: v.type as NodeType,
    x: number("x", -MAX_AT, MAX_AT),
    y: number("y", -MAX_AT, MAX_AT),
    w: number("w", 1, MAX_SIZE),
    h: number("h", 1, MAX_SIZE),
    label: text("label", MAX_LABEL),
  };
  if (v.color !== undefined && v.color !== "") {
    if (typeof v.color !== "string" || !COLOR.test(v.color)) refuse(`${where}의 색상이 올바르지 않습니다.`);
    node.color = (v.color as string).toLowerCase();
  }
  if (node.type === "entity") {
    const list = v.fields ?? [];
    if (!Array.isArray(list) || list.length > MAX_FIELDS)
      refuse(`${where}의 필드는 ${MAX_FIELDS}개까지 쓸 수 있습니다.`);
    const ids = new Set<string>();
    node.fields = (list as unknown[]).map((d) => {
      if (!isObject(d)) refuse(`${where}의 필드 형식이 올바르지 않습니다.`);
      const field: Field = {
        id: text("id", 64, d), name: text("name", MAX_FIELD_TEXT, d), type: text("type", MAX_FIELD_TEXT, d),
      };
      if (!field.id || ids.has(field.id)) refuse(`${where}의 필드 id가 겹치거나 비어 있습니다.`);
      ids.add(field.id);
      for (const key of ["pk", "fk"] as const) {
        if (d[key] !== undefined && typeof d[key] !== "boolean")
          refuse(`${where}의 ${key} 값이 올바르지 않습니다.`);
        if (d[key]) field[key] = true;
      }
      return field;
    });
  }
  // Never smaller than its own text.
  const need = measure(node);
  node.w = Math.max(node.w, need.w);
  node.h = Math.max(node.h, need.h);
  return node;
}
function readEdge(v: unknown, known: Set<string>, i: number): DiagramEdge {
  const where = `${i + 1}번째 연결선`;
  if (!isObject(v)) refuse(`${where}의 형식이 올바르지 않습니다.`);
  const among = <T>(key: string, list: readonly T[], fallback?: T): T => {
    const got = v[key] === undefined && fallback !== undefined ? fallback : v[key];
    if (!list.includes(got as T)) refuse(`${where}의 ${key} 값이 올바르지 않습니다.`);
    return got as T;
  };
  const { id, from, to, label } = v;
  if (typeof id !== "string" || !id || id.length > 64) refuse(`${where}의 id 값이 올바르지 않습니다.`);
  if (typeof from !== "string" || typeof to !== "string" || !known.has(from) || !known.has(to))
    refuse(`${where}이 없는 도형을 가리킵니다.`);
  if (from === to) refuse(`${where}이 같은 도형을 잇고 있습니다.`);
  if (label !== undefined && (typeof label !== "string" || [...label].length > 200))
    refuse(`${where}의 label 값이 올바르지 않습니다.`);
  const edge: DiagramEdge = {
    id, from, to,
    fromPort: among("fromPort", PORTS),
    toPort: among("toPort", PORTS),
    arrow: among("arrow", ["end", "both", "none"] as const),
  };
  if (label) edge.label = label as string;
  if (among("style", ["solid", "dashed"] as const, "solid") === "dashed") edge.style = "dashed";
  const cardinality = among("cardinality", ["", "1:1", "1:N", "N:M"] as const, "");
  if (cardinality) edge.cardinality = cardinality;
  return edge;
}
export function checkDiagram(v: unknown): DiagramData {
  if (!isObject(v)) refuse("다이어그램 JSON 파일이 아닙니다.");
  if (v.version !== 1) refuse("지원하지 않는 다이어그램 버전입니다.");
  const kind = v.kind;
  if (!isKind(kind)) refuse("다이어그램 종류를 알 수 없습니다.");
  const { nodes, edges } = v;
  if (!Array.isArray(nodes) || !Array.isArray(edges)) refuse("다이어그램의 도형이나 연결선 목록이 없습니다.");
  if (nodes.length > MAX_NODES) refuse(`도형은 ${MAX_NODES}개까지 쓸 수 있습니다.`);
  if (edges.length > MAX_EDGES) refuse(`연결선은 ${MAX_EDGES}개까지 쓸 수 있습니다.`);
  const ids = new Set<string>();
  const readNodes = nodes.map((n, i) => {
    const node = readNode(n, kind, i);
    if (ids.has(node.id)) refuse(`${i + 1}번째 도형의 id가 겹칩니다.`);
    ids.add(node.id);
    return node;
  });
  const lines = new Set<string>();
  const readEdges = edges.map((e, i) => {
    const edge = readEdge(e, ids, i);
    if (lines.has(edge.id)) refuse(`${i + 1}번째 연결선의 id가 겹칩니다.`);
    lines.add(edge.id);
    return edge;
  });
  return { version: 1, kind, nodes: readNodes, edges: readEdges };
}
export function parseDiagramJSON(text: string): DiagramData {
  if (bytes(text) > MAX_JSON_BYTES) refuse("다이어그램이 너무 큽니다. (최대 1MiB)");
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch {
    refuse("JSON 형식이 올바르지 않습니다.");
  }
  return checkDiagram(value);
}
export function serializeDiagramJSON(data: DiagramData, pretty = false): string {
  const text = JSON.stringify(checkDiagram(data), null, pretty ? 2 : undefined);
  if (bytes(text) > MAX_JSON_BYTES)
    refuse("다이어그램이 너무 커서 저장할 수 없습니다. 도형이나 글자를 줄이세요. (최대 1MiB)");
  return text;
}

// ---- The picture ---------------------------------------------------------

// Chosen by name on the screen. The picture is always light.
export const COLORS: Record<string, string> = {
  "": "기본",
  "#71717a": "회색",
  "#2563eb": "파랑",
  "#16a34a": "초록",
  "#d97706": "주황",
  "#dc2626": "빨강",
  "#7c3aed": "보라",
};
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function mix(hex: string, part: number, ground = "#ffffff"): string {
  const a = rgb(hex), b = rgb(ground);
  return "#" + a.map((c, i) => Math.round(c * part + b[i] * (1 - part)).toString(16).padStart(2, "0")).join("");
}
// Black or white, whichever reads better on a solid colour.
export function inkOn(hex: string): string {
  const [r, g, b] = rgb(hex).map((c) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0556 ? "#ffffff" : "#111113";
}
const INK = "#111113", MUTED = "#666870", EDGE = "#52525b", BORDER = "#3f3f46";
const FONT = '"Malgun Gothic", "Apple SD Gothic Neo", sans-serif';

// The outline of a shape as points, or the radius of a box.
export function outline(n: DiagramNode): { points?: Pt[]; radius: number } {
  const { x, y, w, h } = n;
  if (n.type === "decision")
    return { radius: 0, points: [{ x: x + w / 2, y }, { x: x + w, y: y + h / 2 }, { x: x + w / 2, y: y + h }, { x, y: y + h / 2 }] };
  if (n.type === "data")
    return { radius: 0, points: [{ x: x + SKEW, y }, { x: x + w, y }, { x: x + w - SKEW, y: y + h }, { x, y: y + h }] };
  if (n.type === "terminal" || n.type === "root") return { radius: Math.min(h / 2, 23) };
  return { radius: n.type === "entity" ? 6 : n.type === "process" ? 5 : 8 };
}
type Ctx = CanvasRenderingContext2D;
function trace(ctx: Ctx, pts: Pt[]) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
}
function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number | number[]) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
function drawNode(ctx: Ctx, n: DiagramNode) {
  const shape = outline(n), f = face(n.type);
  const solid = n.type === "root";
  const line = n.color ?? BORDER;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = line;
  ctx.fillStyle = solid ? (n.color ?? "#18181b") : n.color ? mix(n.color, 0.1) : "#ffffff";
  if (shape.points) trace(ctx, shape.points);
  else box(ctx, n.x, n.y, n.w, n.h, shape.radius);
  ctx.fill();
  if (!solid) ctx.stroke();
  ctx.textBaseline = "middle";
  const lines = labelLines(n);
  if (n.type === "entity") {
    ctx.fillStyle = n.color ? mix(n.color, 0.24) : "#ececef";
    box(ctx, n.x, n.y, n.w, HEAD, [6, 6, 0, 0]);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = "center";
    ctx.font = `700 13px ${FONT}`;
    ctx.fillText(lines[0], n.x + n.w / 2, n.y + HEAD / 2 + 0.5, n.w - 16);
    ctx.textAlign = "left";
    if (!n.fields?.length) {
      ctx.fillStyle = MUTED;
      ctx.font = `400 12px ${FONT}`;
      ctx.fillText("필드 없음", n.x + 12, n.y + HEAD + ROW / 2 + 2);
    }
    n.fields?.forEach((d, i) => {
      const y = n.y + HEAD + i * ROW;
      if (i) {
        ctx.strokeStyle = "#e6e6e9";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(n.x + 1, y + 1.5);
        ctx.lineTo(n.x + n.w - 1, y + 1.5);
        ctx.stroke();
      }
      const mid = y + ROW / 2 + 2;
      ctx.fillStyle = INK;
      ctx.font = `700 10px ${FONT}`;
      ctx.fillText(fieldTag(d), n.x + 10, mid, TAG - 14);
      ctx.font = `${d.pk ? 700 : 400} 12px ${FONT}`;
      ctx.fillText(clipText(d.name, FIELD_NAME, 12), n.x + TAG, mid);
      ctx.fillStyle = MUTED;
      ctx.font = `400 12px ${FONT}`;
      ctx.textAlign = "right";
      ctx.fillText(clipText(d.type, FIELD_TYPE, 12), n.x + n.w - 10, mid);
      ctx.textAlign = "left";
    });
    return;
  }
  ctx.fillStyle = solid ? inkOn(n.color ?? "#18181b") : INK;
  ctx.textAlign = "center";
  ctx.font = `${f.bold ? 700 : 400} ${f.size}px ${FONT}`;
  const c = centre(n);
  lines.forEach((l, i) => ctx.fillText(l, c.x, c.y + (i - (lines.length - 1) / 2) * f.line + 0.5));
}
function drawEdge(ctx: Ctx, data: DiagramData, e: DiagramEdge, r: Route, by: Map<string, DiagramNode>) {
  const from = by.get(e.from)!, to = by.get(e.to)!;
  const ink = (data.kind === "mindmap" && to.color) || EDGE;
  ctx.strokeStyle = ctx.fillStyle = ink;
  ctx.lineWidth = data.kind === "mindmap" ? 2 : 1.5;
  ctx.setLineDash(e.style === "dashed" ? [6, 5] : []);
  ctx.beginPath();
  if (r.curve) {
    const [p, c, d, q] = r.curve;
    ctx.moveTo(p.x, p.y);
    ctx.bezierCurveTo(c.x, c.y, d.x, d.y, q.x, q.y);
  } else {
    ctx.moveTo(r.points[0].x, r.points[0].y);
    for (let i = 1; i < r.points.length - 1; i++) {
      const a = r.points[i - 1], b = r.points[i], c = r.points[i + 1];
      const k = Math.min(TURN, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
      ctx.arcTo(b.x, b.y, c.x, c.y, k);
    }
    const z = r.points[r.points.length - 1];
    ctx.lineTo(z.x, z.y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  if (e.arrow !== "none") {
    trace(ctx, arrowHead(portAt(to, e.toPort), e.toPort));
    ctx.fill();
  }
  if (e.arrow === "both") {
    trace(ctx, arrowHead(portAt(from, e.fromPort), e.fromPort));
    ctx.fill();
  }
}
function drawEdgeWords(ctx: Ctx, e: DiagramEdge, r: Route, by: Map<string, DiagramNode>) {
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const m of cardinalityMarks(e, by.get(e.from)!, by.get(e.to)!) ?? []) {
    ctx.fillStyle = INK;
    ctx.font = `700 12px ${FONT}`;
    ctx.fillText(m.text, m.x, m.y);
  }
  if (!e.label) return;
  const text = clipText(e.label, LABEL, 12), b = labelBox(e.label, r.mid);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(b.x, b.y, b.w, b.h);
  ctx.fillStyle = INK;
  ctx.font = `400 12px ${FONT}`;
  ctx.fillText(text, r.mid.x, r.mid.y + 0.5);
}
// Everything that is drawn, with the lines and the words beside them.
export function drawnArea(data: DiagramData, routes: (Route | undefined)[]): Box {
  const boxes: Box[] = [...data.nodes];
  routes.forEach((r, i) => {
    if (!r) return;
    for (const p of r.curve ?? r.points) boxes.push({ ...p, w: 0, h: 0 });
    const label = data.edges[i].label;
    if (label) boxes.push(labelBox(label, r.mid));
  });
  return extent(boxes);
}
// Twice the size of the screen, less only where a browser could not hold it.
export function pictureSize(area: Box, scale = 2): { w: number; h: number; scale: number } {
  const w = area.w + 64, h = area.h + 64;
  const k = Math.min(scale, 12000 / Math.max(w, h), Math.sqrt(48e6 / (w * h)));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), scale: k };
}
export async function renderDiagramToBlob(data: DiagramData, scale = 2): Promise<Blob> {
  if (!data.nodes.length) throw new Error("그림으로 만들 도형이 없습니다.");
  const by = index(data);
  const routes = routesOf(data);
  const area = drawnArea(data, routes);
  const size = pictureSize(area, scale);
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("이미지를 만들 수 없습니다.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.scale(size.scale, size.scale);
  ctx.translate(32 - area.x, 32 - area.y);
  ctx.lineJoin = "round";
  data.edges.forEach((e, i) => routes[i] && drawEdge(ctx, data, e, routes[i]!, by));
  data.nodes.forEach((n) => drawNode(ctx, n));
  data.edges.forEach((e, i) => routes[i] && drawEdgeWords(ctx, e, routes[i]!, by));
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("이미지를 만들지 못했습니다.");
  return blob;
}
