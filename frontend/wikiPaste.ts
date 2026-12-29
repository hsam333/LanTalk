// Spreadsheet and web tables become sanitized editor tables. The HTML is only
// parsed by DOMParser (inert), and nothing but text and safe marks is copied, so
// pasting never requests an image or runs anything.
import type { Doc } from "./wikiConv";

const swatches: Record<string, [number, number, number]> = {
  teal: [180, 225, 215],
  yellow: [255, 230, 130],
  red: [250, 190, 180],
  blue: [185, 210, 250],
  gray: [217, 217, 217],
};
function rgb(value: string): number[] | undefined {
  const v = value.trim().toLowerCase();
  const hex = /^#([\da-f]{3}|[\da-f]{6})\b/.exec(v)?.[1];
  if (hex) {
    const full = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  }
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(v);
  if (m) return m.slice(1, 4).map(Number);
  return (
    { yellow: [255, 255, 0], red: [255, 0, 0], silver: [192, 192, 192] } as any
  )[v];
}
export function nearestShade(value: string) {
  const c = rgb(value);
  if (!c || c.every((n) => n > 244) || c.every((n) => n < 30)) return null;
  // Compare the hue more than the lightness.
  const chroma = (x: number[]) => {
    const mean = (x[0] + x[1] + x[2]) / 3;
    return x.map((n) => n - mean);
  };
  const a = chroma(c);
  if (Math.max(...a.map(Math.abs)) < 12) return "gray";
  let best = "",
    near = Infinity;
  for (const [name, s] of Object.entries(swatches)) {
    if (name === "gray") continue;
    const b = chroma(s);
    const dot = a.reduce((n, x, i) => n + x * b[i], 0);
    const d = 1 - dot / (Math.hypot(...a) * Math.hypot(...b) || 1);
    if (d < near) ((near = d), (best = name));
  }
  return best;
}

type Style = Record<string, string>;
const declarations = (css: string) =>
  Object.fromEntries(
    css
      .split(";")
      .map((d) => d.split(":"))
      .filter((d) => d.length > 1)
      .map(([k, ...v]) => [k.trim().toLowerCase(), v.join(":").trim()]),
  ) as Style;
// Excel keeps cell colours in class rules inside <style>.
function sheet(doc: Document) {
  const rules: Record<string, Style> = {};
  for (const el of doc.querySelectorAll("style"))
    for (const m of (el.textContent ?? "").matchAll(
      /\.([\w-]+)\s*\{([^}]*)\}/g,
    ))
      rules[m[1]] = declarations(m[2]);
  return rules;
}
function styleOf(el: Element, rules: Record<string, Style>): Style {
  return {
    ...Object.assign({}, ...[...el.classList].map((c) => rules[c] ?? {})),
    ...declarations(el.getAttribute("style") ?? ""),
  };
}

const markTags: Record<string, string> = {
  B: "bold",
  STRONG: "bold",
  I: "italic",
  EM: "italic",
  U: "underline",
  S: "strike",
  DEL: "strike",
  CODE: "code",
};
// Inline content of one cell: lines, simple emphasis, never images or links.
function inline(root: Element, state: { lists: boolean }) {
  const out: Doc[] = [];
  const br = () => {
    if (out.length && out.at(-1)!.type !== "hardBreak")
      out.push({ type: "hardBreak" });
  };
  const walk = (node: Node, marks: string[]) => {
    if (node.nodeType === 3) {
      const text = node.textContent!.replace(/[ \t\r\n\u00a0]+/g, " ");
      if (!text || (!text.trim() && (!out.length || !text))) return;
      out.push({
        type: "text",
        text,
        ...(marks.length && { marks: marks.map((type) => ({ type })) }),
      });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (/^(?:STYLE|SCRIPT|IMG|TEMPLATE|IFRAME|OBJECT|SVG)$/i.test(el.tagName))
      return;
    if (el.tagName === "BR") return br();
    if (/^(?:UL|OL|LI|TABLE)$/.test(el.tagName)) state.lists = true;
    const block = /^(?:P|DIV|LI|TR)$/.test(el.tagName);
    if (block) br();
    const css = declarations(el.getAttribute("style") ?? "");
    const next = new Set(marks);
    if (markTags[el.tagName]) next.add(markTags[el.tagName]);
    if (/^(?:bold|[6-9]00)/.test(css["font-weight"] ?? "")) next.add("bold");
    if (css["font-style"] === "italic") next.add("italic");
    el.childNodes.forEach((c) => walk(c, [...next]));
  };
  root.childNodes.forEach((c) => walk(c, []));
  while (out.at(-1)?.type === "hardBreak" || out.at(-1)?.text === " ")
    out.pop();
  return out;
}

type Cell = { content: Doc[]; bg: string | null; align: string | null };
type Grid = (Cell & { w: number; h: number })[][];

const paragraph = (content: Doc[]): Doc =>
  content.length ? { type: "paragraph", content } : { type: "paragraph" };

// rows -> the editor's table node. The first row is the header of the format,
// so a vertical merge cannot start there.
function build(grid: Grid): Doc {
  return {
    type: "table",
    content: grid.map((row, r) => ({
      type: "tableRow",
      content: row.map((c) => ({
        type: r ? "tableCell" : "tableHeader",
        attrs: {
          colspan: c.w,
          rowspan: c.h,
          bg: c.bg,
          align: c.align,
        },
        content: [paragraph(c.content)],
      })),
    })),
  };
}

function fromElement(
  table: HTMLTableElement,
  rules: Record<string, Style>,
  state: { lists: boolean },
): Doc | undefined {
  const rows = [...table.rows].slice(0, 2000);
  if (!rows.length) return;
  type Slot = { cell: Cell; r: number; c: number };
  const slots: (Slot | undefined)[][] = rows.map(() => []);
  rows.forEach((tr, r) => {
    let c = 0;
    for (const td of tr.cells) {
      while (slots[r][c]) c++;
      const css = { ...styleOf(tr, rules), ...styleOf(td, rules) };
      const align = css["text-align"] ?? td.getAttribute("align") ?? "";
      const cell: Cell = {
        content: inline(td, state),
        bg: nearestShade(
          css["background-color"] ??
            css.background ??
            td.getAttribute("bgcolor") ??
            "",
        ),
        align: /^(?:left|center|right)$/.test(align) ? align : null,
      };
      const w = Math.min(Math.max(1, td.colSpan), 128 - c);
      const h = Math.min(Math.max(1, td.rowSpan), rows.length - r);
      if (w < 1) break;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) slots[r + y][c + x] ??= { cell, r, c };
      c += w;
    }
  });
  const cols = Math.max(...slots.map((row) => row.length));
  if (!cols || cols * rows.length > 10000) return;
  // Column alignment is one value per column in the format.
  const align = Array.from({ length: cols }, (_, c) => {
    for (const row of slots.slice(rows.length > 1 ? 1 : 0))
      if (row[c]?.cell.align) return row[c]!.cell.align;
    return slots[0][c]?.cell.align ?? null;
  });
  const grid: Grid = slots.map(() => []);
  const done = new Set<Slot["cell"]>();
  for (let r = 0; r < rows.length; r++)
    for (let c = 0; c < cols; c++) {
      const s = slots[r][c];
      if (!s) {
        grid[r].push({ content: [], bg: null, align: align[c], w: 1, h: 1 });
        continue;
      }
      // A header cell that reached down is cut; the rows below get blanks.
      if (s.r === 0 && r > 0) {
        if (s.c === c) {
          let w = 1;
          while (slots[r][c + w] === s || slots[r][c + w]?.cell === s.cell) w++;
          grid[r].push({
            content: [],
            bg: s.cell.bg,
            align: align[c],
            w,
            h: 1,
          });
          c += w - 1;
        }
        continue;
      }
      if (done.has(s.cell) || s.r !== r || s.c !== c) continue;
      done.add(s.cell);
      let w = 1,
        h = 1;
      while (slots[r][c + w]?.cell === s.cell) w++;
      while (r && slots[r + h]?.[c]?.cell === s.cell) h++;
      grid[r].push({ ...s.cell, align: align[c], w, h });
    }
  return build(grid);
}

export function tablesFromHtml(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const rules = sheet(doc);
  const state = { lists: false };
  const out: Doc[] = [];
  const walk = (el: Element) => {
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        const text = child.textContent!.trim();
        if (text) out.push(paragraph([{ type: "text", text }]));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const node = child as Element;
      if (node.tagName === "TABLE") {
        const table = fromElement(node as HTMLTableElement, rules, state);
        if (table) out.push(table);
      } else if (node.querySelector("table")) walk(node);
      else if (!/^(?:STYLE|SCRIPT|IMG|META|LINK)$/.test(node.tagName)) {
        const content = inline(node, state);
        if (content.length) out.push(paragraph(content));
      }
    }
  };
  walk(doc.body);
  return out.some((n) => n.type === "table")
    ? { blocks: out, flattened: state.lists }
    : undefined;
}

// Tab separated text from a spreadsheet: at least two columns on every line.
export function tableFromTsv(text: string): Doc | undefined {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  const rows = lines.map((l) => l.split("\t"));
  const cols = rows[0]?.length ?? 0;
  if (
    cols < 2 ||
    cols > 128 ||
    rows.length * cols > 10000 ||
    rows.some((r) => r.length !== cols) ||
    // Indented code or lists use leading tabs.
    rows.every((r) => !r[0])
  )
    return;
  return build(
    rows.map((row) =>
      row.map((v) => ({
        content: v.trim() ? [{ type: "text", text: v.trim() }] : [],
        bg: null,
        align: null,
        w: 1,
        h: 1,
      })),
    ),
  );
}
