// The drawing engine behind the whiteboard and the screen capture editor. The
// math (hit tests, history, mosaic, the board format) is pure so Node can test
// it; only renderScene and exportSceneToBlob touch a canvas.

export type Rect = { x: number; y: number; w: number; h: number };
type Base = { id: string; color: string; width: number };
export type CanvasElement =
  | (Base & { type: "rect" | "ellipse" | "diamond" } & Rect)
  | (Base & { type: "arrow" | "line"; x1: number; y1: number; x2: number; y2: number })
  | (Base & { type: "pen"; points: number[] })
  | (Base & { type: "sticky" } & Rect & { text: string })
  | (Base & { type: "text"; x: number; y: number; text: string; size: number })
  | (Base & { type: "mosaic" } & Rect & { block: number });
export type ElementType = CanvasElement["type"];

export const MAX_ELEMENTS = 2000;
export const MAX_PEN_VALUES = 6000;
const TYPES: ElementType[] = [
  "rect", "ellipse", "diamond", "arrow", "line", "pen", "sticky", "text", "mosaic",
];

let counter = 0;
export const newId = () =>
  "e" + Date.now().toString(36) + (counter++).toString(36);

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

// A rough text box: Korean and other wide letters count a full em.
export function textBox(text: string, size: number): { w: number; h: number } {
  const lines = (text || " ").split("\n");
  let w = 0;
  for (const line of lines) {
    let n = 0;
    for (const ch of line) n += ch.charCodeAt(0) > 255 ? 1 : 0.58;
    w = Math.max(w, n * size);
  }
  return { w: Math.max(w, size), h: lines.length * size * 1.3 };
}

export function bounds(el: CanvasElement): Rect {
  switch (el.type) {
    case "arrow":
    case "line":
      return normalizeRect(el.x1, el.y1, el.x2, el.y2);
    case "pen": {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (let i = 0; i + 1 < el.points.length; i += 2) {
        x1 = Math.min(x1, el.points[i]); x2 = Math.max(x2, el.points[i]);
        y1 = Math.min(y1, el.points[i + 1]); y2 = Math.max(y2, el.points[i + 1]);
      }
      return x1 === Infinity ? { x: 0, y: 0, w: 0, h: 0 } : { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    case "text":
      return { x: el.x, y: el.y, ...textBox(el.text, el.size) };
    default:
      return { x: el.x, y: el.y, w: el.w, h: el.h };
  }
}

function segmentDistance(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitElement(el: CanvasElement, x: number, y: number, tol = 6): boolean {
  const reach = tol + el.width / 2;
  if (el.type === "line" || el.type === "arrow")
    return segmentDistance(x, y, el.x1, el.y1, el.x2, el.y2) <= reach;
  if (el.type === "pen") {
    const p = el.points;
    if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= reach;
    for (let i = 0; i + 3 < p.length; i += 2)
      if (segmentDistance(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= reach) return true;
    return false;
  }
  const b = bounds(el);
  return x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
}

// The topmost element under the point, or "".
export function hitTest(elements: CanvasElement[], x: number, y: number, tol = 6): string {
  for (let i = elements.length - 1; i >= 0; i--)
    if (hitElement(elements[i], x, y, tol)) return elements[i].id;
  return "";
}

export function moveElement(el: CanvasElement, dx: number, dy: number): CanvasElement {
  switch (el.type) {
    case "arrow":
    case "line":
      return { ...el, x1: el.x1 + dx, y1: el.y1 + dy, x2: el.x2 + dx, y2: el.y2 + dy };
    case "pen":
      return { ...el, points: el.points.map((v, i) => v + (i % 2 ? dy : dx)) };
    default:
      return { ...el, x: el.x + dx, y: el.y + dy };
  }
}

// Undo and redo over whole states, at most `limit` steps back.
export class HistoryStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(public present: T, private limit = 50) {}
  push(state: T) {
    this.past.push(this.present);
    if (this.past.length > this.limit) this.past.shift();
    this.present = state;
    this.future = [];
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  undo(): T {
    const prev = this.past.pop();
    if (prev !== undefined) { this.future.push(this.present); this.present = prev; }
    return this.present;
  }
  redo(): T {
    const next = this.future.pop();
    if (next !== undefined) { this.past.push(this.present); this.present = next; }
    return this.present;
  }
  reset(state: T) { this.past = []; this.future = []; this.present = state; }
}

// Averages block x block cells inside rect, in place, on an RGBA buffer that is
// imgW x imgH. Alpha is averaged too.
export function pixelateBlock(
  rgba: Uint8ClampedArray | Uint8Array,
  imgW: number,
  imgH: number,
  rect: Rect,
  blockSize: number,
): Uint8ClampedArray | Uint8Array {
  const block = Math.max(1, Math.floor(blockSize));
  const x0 = Math.max(0, Math.floor(rect.x)), y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(imgW, Math.ceil(rect.x + rect.w)), y1 = Math.min(imgH, Math.ceil(rect.y + rect.h));
  for (let by = y0; by < y1; by += block) {
    for (let bx = x0; bx < x1; bx += block) {
      const ex = Math.min(bx + block, x1), ey = Math.min(by + block, y1);
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = by; y < ey; y++)
        for (let x = bx; x < ex; x++) {
          const i = (y * imgW + x) * 4;
          r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; a += rgba[i + 3]; n++;
        }
      if (!n) continue;
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n); a = Math.round(a / n);
      for (let y = by; y < ey; y++)
        for (let x = bx; x < ex; x++) {
          const i = (y * imgW + x) * 4;
          rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
        }
    }
  }
  return rgba;
}

export type Board = {
  v: 1;
  w: number;
  h: number;
  grid: boolean;
  bg: string;
  elements: CanvasElement[];
};

export function serializeBoard(board: Omit<Board, "v">): string {
  return JSON.stringify({ v: 1, ...board });
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const COLOR = /^#[0-9a-fA-F]{3,8}$/;

function validElement(raw: any): CanvasElement {
  if (!raw || typeof raw !== "object" || !TYPES.includes(raw.type)) throw Error("지원하지 않는 도형입니다.");
  if (typeof raw.id !== "string" || !raw.id || raw.id.length > 40) throw Error("도형 번호가 올바르지 않습니다.");
  const color = typeof raw.color === "string" && COLOR.test(raw.color) ? raw.color : "#1f2937";
  const width = num(raw.width) ? Math.max(1, Math.min(40, raw.width)) : 3;
  const base = { id: raw.id, color, width };
  const need = (...keys: string[]) => {
    for (const k of keys) if (!num(raw[k])) throw Error("도형 값이 올바르지 않습니다.");
  };
  switch (raw.type as ElementType) {
    case "rect": case "ellipse": case "diamond":
      need("x", "y", "w", "h");
      return { ...base, type: raw.type, x: raw.x, y: raw.y, w: raw.w, h: raw.h };
    case "arrow": case "line":
      need("x1", "y1", "x2", "y2");
      return { ...base, type: raw.type, x1: raw.x1, y1: raw.y1, x2: raw.x2, y2: raw.y2 };
    case "pen":
      if (!Array.isArray(raw.points) || raw.points.length < 2 || raw.points.length % 2 || raw.points.length > MAX_PEN_VALUES || !raw.points.every(num))
        throw Error("펜 경로가 올바르지 않습니다.");
      return { ...base, type: "pen", points: raw.points.slice() };
    case "sticky":
      need("x", "y", "w", "h");
      return { ...base, type: "sticky", x: raw.x, y: raw.y, w: raw.w, h: raw.h, text: String(raw.text ?? "").slice(0, 2000) };
    case "text":
      need("x", "y", "size");
      return { ...base, type: "text", x: raw.x, y: raw.y, size: Math.max(8, Math.min(120, raw.size)), text: String(raw.text ?? "").slice(0, 2000) };
    case "mosaic":
      need("x", "y", "w", "h");
      return { ...base, type: "mosaic", x: raw.x, y: raw.y, w: raw.w, h: raw.h, block: num(raw.block) ? Math.max(2, Math.min(64, raw.block)) : 12 };
  }
}

export function parseBoard(json: string): Board {
  let raw: any;
  try { raw = JSON.parse(json); } catch { throw Error("화이트보드 데이터를 읽을 수 없습니다."); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("화이트보드 데이터를 읽을 수 없습니다.");
  const list = raw.elements === undefined ? [] : raw.elements;
  if (!Array.isArray(list) || list.length > MAX_ELEMENTS) throw Error("도형이 너무 많습니다.");
  const w = num(raw.w) ? Math.max(200, Math.min(4000, raw.w)) : 1600;
  const h = num(raw.h) ? Math.max(200, Math.min(4000, raw.h)) : 1000;
  const bg = typeof raw.bg === "string" && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]*$/.test(raw.bg) ? raw.bg : "";
  return { v: 1, w, h, grid: raw.grid === true, bg, elements: list.map(validElement) };
}

export type RenderOptions = {
  width: number;
  height: number;
  background?: CanvasImageSource | null;
  backgroundColor?: string;
  grid?: boolean;
  selected?: string;
};

function arrowHead(ctx: CanvasRenderingContext2D, el: { x1: number; y1: number; x2: number; y2: number; width: number }) {
  const a = Math.atan2(el.y2 - el.y1, el.x2 - el.x1), len = 10 + el.width * 2.5;
  ctx.beginPath();
  ctx.moveTo(el.x2, el.y2);
  ctx.lineTo(el.x2 - len * Math.cos(a - 0.45), el.y2 - len * Math.sin(a - 0.45));
  ctx.moveTo(el.x2, el.y2);
  ctx.lineTo(el.x2 - len * Math.cos(a + 0.45), el.y2 - len * Math.sin(a + 0.45));
  ctx.stroke();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const ch of para) {
      if (line && ctx.measureText(line + ch).width > max) { out.push(line); line = ch; }
      else line += ch;
    }
    out.push(line);
  }
  return out;
}

export function renderElement(ctx: CanvasRenderingContext2D, el: CanvasElement, width: number, height: number) {
  ctx.save();
  ctx.strokeStyle = el.color;
  ctx.fillStyle = el.color;
  ctx.lineWidth = el.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  switch (el.type) {
    case "rect":
      ctx.strokeRect(el.x, el.y, el.w, el.h);
      break;
    case "ellipse":
      ctx.beginPath();
      ctx.ellipse(el.x + el.w / 2, el.y + el.h / 2, Math.abs(el.w / 2), Math.abs(el.h / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "diamond":
      ctx.beginPath();
      ctx.moveTo(el.x + el.w / 2, el.y);
      ctx.lineTo(el.x + el.w, el.y + el.h / 2);
      ctx.lineTo(el.x + el.w / 2, el.y + el.h);
      ctx.lineTo(el.x, el.y + el.h / 2);
      ctx.closePath();
      ctx.stroke();
      break;
    case "line":
    case "arrow":
      ctx.beginPath();
      ctx.moveTo(el.x1, el.y1);
      ctx.lineTo(el.x2, el.y2);
      ctx.stroke();
      if (el.type === "arrow") arrowHead(ctx, el);
      break;
    case "pen":
      ctx.beginPath();
      ctx.moveTo(el.points[0], el.points[1]);
      if (el.points.length === 2) ctx.lineTo(el.points[0] + 0.01, el.points[1]);
      for (let i = 2; i + 1 < el.points.length; i += 2) ctx.lineTo(el.points[i], el.points[i + 1]);
      ctx.stroke();
      break;
    case "sticky": {
      ctx.fillStyle = "#fff0a6";
      ctx.strokeStyle = "#d4b94a";
      ctx.lineWidth = 1.5;
      ctx.fillRect(el.x, el.y, el.w, el.h);
      ctx.strokeRect(el.x, el.y, el.w, el.h);
      ctx.fillStyle = "#1f2937";
      ctx.font = "20px sans-serif";
      ctx.textBaseline = "top";
      ctx.beginPath();
      ctx.rect(el.x, el.y, el.w, el.h);
      ctx.clip();
      wrap(ctx, el.text, el.w - 16).forEach((line, i) => ctx.fillText(line, el.x + 8, el.y + 8 + i * 26));
      break;
    }
    case "text":
      ctx.font = el.size + "px sans-serif";
      ctx.textBaseline = "top";
      el.text.split("\n").forEach((line, i) => ctx.fillText(line, el.x, el.y + i * el.size * 1.3));
      break;
    case "mosaic": {
      const x = Math.max(0, Math.floor(el.x)), y = Math.max(0, Math.floor(el.y));
      const w = Math.min(width, Math.ceil(el.x + el.w)) - x, h = Math.min(height, Math.ceil(el.y + el.h)) - y;
      if (w > 0 && h > 0) {
        const img = ctx.getImageData(x, y, w, h);
        pixelateBlock(img.data, w, h, { x: 0, y: 0, w, h }, el.block);
        ctx.putImageData(img, x, y);
      }
      break;
    }
  }
  ctx.restore();
}

export function renderScene(ctx: CanvasRenderingContext2D, elements: CanvasElement[], opts: RenderOptions) {
  const { width, height } = opts;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = opts.backgroundColor ?? "#ffffff";
  ctx.fillRect(0, 0, width, height);
  if (opts.background) ctx.drawImage(opts.background, 0, 0, width, height);
  if (opts.grid) {
    ctx.strokeStyle = "rgba(100,116,139,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 40) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, height); }
    for (let y = 0; y <= height; y += 40) { ctx.moveTo(0, y + 0.5); ctx.lineTo(width, y + 0.5); }
    ctx.stroke();
  }
  for (const el of elements) renderElement(ctx, el, width, height);
  const sel = opts.selected && elements.find((e) => e.id === opts.selected);
  if (sel) {
    const b = bounds(sel);
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
  }
  ctx.restore();
}

export function exportSceneToBlob(elements: CanvasElement[], opts: RenderOptions): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(Error("그림을 만들 수 없습니다."));
  renderScene(ctx, elements, { ...opts, selected: "", grid: opts.grid });
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error("PNG를 만들 수 없습니다."))), "image/png"),
  );
}
