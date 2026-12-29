// lt-md-v1 core: one grammar for the read view, the validator and the editor.
// Pure erasable TypeScript, so "node --test" runs it without a build step.
//
// 1. parseWiki      Markdown -> mdast with lt nodes, issues, links and images
// 2. openWiki       Markdown -> editor document (ProseMirror JSON) by block
// 3. saveWiki       editor document -> Markdown; unchanged blocks keep bytes
//
// server/wiki_markup.go is the authority for what is valid. Keep both in step
// through tests/contracts/phase21.json.
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { decodeString } from "micromark-util-decode-string";

export const palettes = {
  color: "default muted teal blue red amber green purple".split(" "),
  bg: "yellow mint blue red purple gray".split(" "),
  cell_bg: "teal yellow red blue gray".split(" "),
  callout: "info warn ok err".split(" "),
  align: "left center right".split(" "),
  valign: "top middle bottom".split(" "),
  img_w: "25 50 75 100".split(" "),
  img_align: "left center right".split(" "),
};
export const bounds = {
  max_body_bytes: 200000,
  max_table_cols: 128,
  max_table_cells: 10000,
  min_col_px: 40,
  max_col_px: 2000,
  min_row_px: 24,
  max_row_px: 2000,
};
const maxDepth = 16;
const scheme = "lantalk-file://";
export const fileHref = (id: string) => scheme + id;
export const fileId = (href: string) =>
  href.startsWith(scheme) && uuid.test(href.slice(scheme.length))
    ? href.slice(scheme.length)
    : "";

export type Format = 0 | 1;
export type Issue = { line: number; text: string };
// A body reference to an attachment: an inline image, or a download link.
export type ImageRef = {
  image: boolean;
  id: string;
  caption: string;
  start: number;
  end: number;
  idStart: number;
  idEnd: number;
};
type Attrs = Record<string, string>;
type Tree = any;

export const normal = (s: string) => s.trim().normalize("NFC");
const size = (s: string) => new TextEncoder().encode(s).length;
const punct = /[!-/:-@[-`{-~]/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------- Syntax

const markRules: Record<string, string[] | null> = {
  color: palettes.color,
  bg: palettes.bg,
  u: null,
  b: null,
  sub: null,
  sup: null,
};
const imageRules = { w: palettes.img_w, align: palettes.img_align };

function readAttrs(raw: string, rules: Record<string, string[] | null>) {
  const out: Attrs = {};
  for (const field of raw.split(/\s+/).filter(Boolean)) {
    const at = field.indexOf("=");
    const key = at < 0 ? field : field.slice(0, at);
    const value = at < 0 ? "" : field.slice(at + 1);
    if (!Object.hasOwn(rules, key) || Object.hasOwn(out, key)) return;
    const allowed = rules[key];
    if (allowed ? !allowed.includes(value) : at >= 0) return;
    out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

type Hit = {
  kind: "mark" | "link" | "image" | "file" | "literal";
  from: number; // label
  to: number;
  firm: number; // cut short from here on is an error, not literal text
  end: number;
  attrs?: Attrs;
  id?: string;
  idStart?: number;
  issue?: string;
};

// Brackets are paired once per source, line by line and outside code spans, so
// long runs of unmatched brackets stay linear and offsets are exact in cells.
function pairs(source: string) {
  const out = new Map<number, number>();
  const ticks = new Map<number, number>();
  const last = new Map<number, number>();
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (c === "\n" || c === "\r") last.clear();
    if (c !== "`") {
      i++;
      continue;
    }
    let j = i + 1;
    while (source[j] === "`") j++;
    const from = last.get(j - i);
    if (from !== undefined) ticks.set(from, j);
    last.set(j - i, i);
    i = j;
  }
  let stack: number[] = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\n" || c === "\r") stack = [];
    else if (c === "\\") {
      if (punct.test(source[i + 1] ?? "")) i++;
    } else if (c === "`") i = (ticks.get(i) ?? i + 1) - 1;
    else if (c === "[") stack.push(i);
    else if (c === "]" && stack.length) out.set(stack.pop()!, i);
  }
  return out;
}

const attrStart = /^\{lt(?=[ \t}]|$)/;

function scanner(source: string) {
  let map: Map<number, number> | undefined;
  let deep: Map<number, number> | undefined;
  let lineFrom = 0,
    lineTo = -1;
  const lineEnd = (at: number) => {
    if (at < lineFrom || at > lineTo) {
      lineFrom = at;
      const m = /[\r\n]/g;
      m.lastIndex = at;
      lineTo = m.exec(source)?.index ?? source.length;
    }
    return lineTo;
  };
  const isMark = (close: number, stop: number) =>
    attrStart.test(source.slice(close + 1, Math.min(stop, close + 5)));
  // Nested labels are tokenized once per level, so the depth limit has to be
  // known before that work starts.
  const depths = () => {
    const out = new Map<number, number>(),
      ends: number[] = [];
    for (const [open, close] of [...map!].sort((a, b) => a[0] - b[0])) {
      if (!isMark(close, lineEnd(open))) continue;
      while (ends.length && ends.at(-1)! < open) ends.pop();
      ends.push(close);
      out.set(open, ends.length);
    }
    return out;
  };
  const attrs = (
    from: number,
    stop: number,
    rules: Record<string, string[] | null>,
  ) => {
    const close = source.indexOf("}", from);
    if (close < 0 || close >= stop) return { end: stop };
    return {
      end: close + 1,
      attrs: readAttrs(source.slice(from + 3, close), rules),
    };
  };
  return (at: number): Hit | undefined => {
    map ??= pairs(source);
    const image = source[at] === "!";
    const open = image ? at + 1 : at;
    const close = map.get(open);
    if (close === undefined) return;
    const stop = lineEnd(at);
    const from = open + 1;
    if (image) {
      const start = close + 2 + scheme.length;
      if (!source.startsWith("(" + scheme, close + 1)) return;
      const shut = source.indexOf(")", start);
      const hit: Hit = {
        kind: "image",
        from,
        to: close,
        firm: start,
        end: stop,
        idStart: start,
        id: "",
      };
      if (shut < 0 || shut >= stop)
        return { ...hit, issue: "이미지 참조를 닫아야 합니다." };
      hit.id = source.slice(start, shut);
      hit.end = shut + 1;
      if (!uuid.test(hit.id)) hit.issue = "이미지 ID 형식이 올바르지 않습니다.";
      if (attrStart.test(source.slice(hit.end, Math.min(stop, hit.end + 4)))) {
        const read = attrs(hit.end, stop, imageRules);
        hit.end = read.end;
        hit.attrs = read.attrs;
        if (!read.attrs) hit.issue = "이미지 속성이 올바르지 않습니다.";
      }
      return hit;
    }
    const label = source.slice(from, close);
    const after = source.slice(close + 1, stop);
    // A download link: [label](lantalk-file://uuid). Any other way of writing
    // that address is an error, as on the server.
    const reserved = /^\([ \t<]*lantalk-file:/i.test(after);
    if (reserved) {
      let slashes = 0;
      while (source[at - 2 - slashes] === "\\") slashes++;
      if (source[at - 1] === "!" && slashes % 2) {
        const shut = after.indexOf(")");
        const end = close + 1 + (shut < 0 ? 1 : shut + 1);
        return { kind: "literal", from, to: close, firm: Infinity, end };
      }
      const hit: Hit = {
        kind: "file",
        from,
        to: close,
        firm: close + 2,
        end: stop,
        id: "",
      };
      if (!after.startsWith("(" + scheme))
        return { ...hit, issue: "본문 파일 참조 형식이 올바르지 않습니다." };
      const start = close + 2 + scheme.length;
      const shut = source.indexOf(")", start);
      if (shut < 0 || shut >= stop)
        return { ...hit, issue: "본문 파일 참조를 닫아야 합니다." };
      hit.id = source.slice(start, shut);
      hit.idStart = start;
      hit.end = shut + 1;
      if (!uuid.test(hit.id))
        hit.issue = "본문 파일 ID 형식이 올바르지 않습니다.";
      if (attrStart.test(source.slice(hit.end, Math.min(stop, hit.end + 4)))) {
        hit.end = attrs(hit.end, stop, imageRules).end;
        hit.issue = "본문 파일 속성이 올바르지 않습니다.";
      }
      return hit;
    }
    // [[title]] wins over a mark, as it does on the server.
    if (/^\[[^[\]]+\]$/.test(label)) {
      const title = normal(label.slice(1, -1));
      return title && [...title].length <= 400
        ? { kind: "link", from, to: close, firm: Infinity, end: close + 1 }
        : undefined;
    }
    if (!isMark(close, stop)) return;
    deep ??= depths();
    const read = attrs(close + 1, stop, markRules);
    return {
      kind: "mark",
      from,
      to: close,
      firm: close + 4,
      end: read.end,
      attrs: read.attrs,
      issue: !read.attrs
        ? "글자 서식 속성이 올바르지 않습니다."
        : deep.get(at)! > maxDepth
          ? "중첩 서식 한도 초과"
          : /^\s*(?::::lt-(?:note|toggle|align)|\{lt-table\}?)(?=[ \t]|$)/.test(
                label,
              )
            ? "글자 서식 안에는 블록을 넣을 수 없습니다."
            : undefined,
    };
  };
}

const marker =
  /^(:::lt-(?:note|toggle|align)|\{lt-table\}?|:::(?=$))(?:[ \t]+(.*))?$/s;

// A code span may run over several lines. A marker inside one is still text.
function spans(source: string) {
  if (!source.includes("`") || !/\n[^\n]*(?::::|\{lt-table)/.test(source))
    return [];
  const out: [number, number][] = [];
  const walk = (node: Tree) => {
    if (node.type === "inlineCode") {
      const a = node.position.start,
        b = node.position.end;
      const line = source.slice(source.lastIndexOf("\n", a.offset - 1) + 1);
      if (a.line < b.line && !/^\s*(?::::lt-|\{lt-table)/.test(line))
        out.push([a.offset, b.offset]);
    }
    node.children?.forEach(walk);
  };
  walk(fromMarkdown(source));
  return out;
}

const eol = (code: number | null) => code === null || (code < -2 && code > -6);

function syntax(source: string): any {
  const hitAt = scanner(source);
  let code: [number, number][] | undefined;
  const inline = {
    name: "lt",
    tokenize(this: any, effects: any, ok: any, nok: any) {
      let at = this.now().offset;
      const hit = hitAt(at),
        start = at;
      if (!hit) return nok;
      const token: any = { hit };
      const take = (c: number) => {
        effects.consume(c);
        if (c !== -1) at++; // a tab is one character and some virtual spaces
      };
      const rest = (c: number | null): any => {
        if (at === hit.end && c !== -1) {
          effects.exit("ltText");
          effects.exit("lt");
          return ok(c);
        }
        if (eol(c)) {
          if (at < hit.firm) return nok(c);
          token.hit = { ...hit, issue: "속성을 닫아야 합니다." };
          effects.exit("ltText");
          effects.exit("lt");
          return ok(c);
        }
        take(c!);
        return rest;
      };
      const label = (c: number | null): any => {
        if (at === hit.to && c !== -1) {
          effects.exit("chunkText");
          effects.enter("ltText");
          return rest(c);
        }
        if (eol(c)) return nok(c);
        take(c!);
        return label;
      };
      return (c: number) => {
        effects.enter("lt", token);
        effects.enter("ltText");
        take(c);
        const labelled = hit.kind === "mark" || hit.kind === "file";
        if (!labelled || hit.issue || hit.to === start + 1) return rest;
        effects.exit("ltText");
        return (next: number | null) => {
          effects.enter("chunkText", { contentType: "text" });
          return label(next);
        };
      };
    },
  };
  const line = {
    name: "ltMarker",
    tokenize(this: any, effects: any, ok: any, nok: any) {
      const at = this.now().offset;
      const m = /[^\r\n]*/y;
      m.lastIndex = at;
      const raw = m.exec(source)![0].trim();
      if (!marker.test(raw)) return nok;
      code ??= spans(source);
      if (code.some(([a, b]) => a < at && at < b)) return nok;
      const body = (c: number | null): any => {
        if (eol(c)) {
          effects.exit("ltMarker");
          return ok(c);
        }
        effects.consume(c);
        return body;
      };
      return (c: number) => {
        effects.enter("ltMarker", { raw });
        return body(c);
      };
    },
  };
  const cellBreak = {
    name: "ltBreak",
    tokenize(this: any, effects: any, ok: any, nok: any) {
      if (!source.startsWith("{br}", this.now().offset)) return nok;
      let left = 4;
      const step = (c: number | null): any => {
        if (!left) {
          effects.exit("ltBreak");
          return ok(c);
        }
        if (eol(c)) return nok(c);
        effects.consume(c);
        left--;
        return step;
      };
      return (c: number) => {
        effects.enter("ltBreak");
        return step(c);
      };
    },
  };
  return {
    flow: { 58: line, 123: line },
    text: { 33: inline, 91: inline, 123: cellBreak },
  };
}

function nodes(source: string): any {
  return {
    enter: {
      lt(this: any, token: any) {
        const { kind } = token.hit;
        const type = {
          mark: "ltMark",
          link: "wikiLink",
          image: "ltImage",
          file: "ltFile",
          literal: "ltLiteral",
        }[kind as Hit["kind"]];
        this.enter({ type, hit: token.hit, children: [] }, token);
      },
      ltMarker(this: any, token: any) {
        this.enter({ type: "ltMarker", raw: token.raw }, token);
      },
      ltBreak(this: any, token: any) {
        this.enter({ type: "ltBreak" }, token);
      },
    },
    exit: {
      lt(this: any, token: any) {
        const node = this.stack.at(-1),
          { hit } = node;
        this.exit(token);
        if ((hit.kind !== "mark" && hit.kind !== "file") || hit.issue) return;
        // Micromark drops blanks at the end of nested text; the mark owns them.
        const label = source.slice(hit.from, hit.to),
          end = /[ \t]*$/.exec(label)![0];
        if (end) node.children.push({ type: "text", value: end });
      },
      ltMarker(this: any, token: any) {
        this.exit(token);
      },
      ltBreak(this: any, token: any) {
        this.exit(token);
      },
    },
  };
}

// Pages in the older format keep their exact behaviour: [[title]] only.
type State = (code: number | null) => State | undefined;
function wikiLink(effects: any, ok: State, nok: State): State {
  let size = 0,
    filled = false;
  const close: State = (code) => {
    if (code !== 93) return nok(code);
    effects.consume(code);
    effects.exit("wikiLink");
    return ok;
  };
  const title: State = (code) => {
    if (code === 93 && filled) {
      effects.exit("wikiTitle");
      effects.consume(code);
      return close;
    }
    if (code === null || code < 0 || code === 91 || code === 93 || ++size > 400)
      return nok(code);
    if (code !== 32) filled = true;
    effects.consume(code);
    return title;
  };
  const second: State = (code) => {
    if (code !== 91) return nok(code);
    effects.consume(code);
    effects.enter("wikiTitle");
    return title;
  };
  return (code) => {
    effects.enter("wikiLink");
    effects.consume(code);
    return second;
  };
}
const legacySyntax: any = {
  text: { 91: { name: "wikiLink", tokenize: wikiLink } },
};
const legacyNodes: any = {
  enter: {
    wikiLink(this: any, token: any) {
      this.enter({ type: "wikiLink", children: [] }, token);
    },
  },
  exit: {
    wikiTitle(this: any, token: any) {
      this.stack.at(-1).title = normal(this.sliceSerialize(token));
    },
    wikiLink(this: any, token: any) {
      this.exit(token);
    },
  },
};

// ------------------------------------------------- Directives and tables

export type TableStyle = {
  cols?: number[];
  rows: Record<number, number>;
  bg: Record<string, string>;
  align: Record<number, string>;
  valign: Record<string, string>;
  headercol: boolean;
};
const whole = (s: string, min: number, max: number) =>
  /^(?:0|[1-9]\d{0,8})$/.test(s) && +s >= min && +s <= max;

function tableStyle(raw: string, rows: number, cols: number) {
  if (!raw.endsWith("}")) return;
  const out: TableStyle = {
    rows: {},
    bg: {},
    align: {},
    valign: {},
    headercol: false,
  };
  const seen = new Set<string>();
  for (const field of raw.slice(0, -1).split(/\s+/).filter(Boolean)) {
    const at = field.indexOf("="),
      key = field.slice(0, at),
      value = field.slice(at + 1);
    if (at < 0 || !value || seen.has(key)) return;
    seen.add(key);
    if (key === "cols") {
      const list = value.split(",");
      if (
        list.length !== cols ||
        !list.every((s) => whole(s, bounds.min_col_px, bounds.max_col_px))
      )
        return;
      out.cols = list.map(Number);
    } else if (key === "headercol") {
      if (value !== "1") return;
      out.headercol = true;
    } else if (/^(?:rows|bg|align|valign)$/.test(key)) {
      const into = out[key as "bg"] as Record<string, any>;
      for (const item of value.split(",")) {
        const cut = item.indexOf(":"),
          point = item.slice(0, cut),
          v = item.slice(cut + 1);
        if (cut < 0 || Object.hasOwn(into, point)) return;
        if (key === "rows") {
          if (
            !whole(point, 1, rows) ||
            !whole(v, bounds.min_row_px, bounds.max_row_px)
          )
            return;
          into[point] = +v;
          continue;
        }
        if (key === "align") {
          if (!whole(point, 1, cols) || !palettes.align.includes(v)) return;
        } else {
          const [r, c, more] = point.split(".");
          if (
            more !== undefined ||
            !whole(r, 1, rows) ||
            !whole(c ?? "", 1, cols) ||
            !(key === "bg" ? palettes.cell_bg : palettes.valign).includes(v)
          )
            return;
        }
        into[point] = v;
      }
    } else return;
  }
  return seen.size ? out : undefined;
}

type Span = { r: number; c: number; rows: number; cols: number };

// Every check runs on the declared size first, before short rows are padded.
function checkTable(table: Tree, source: string, raw?: string) {
  const rows = table.children.length,
    cols = table.align.length;
  if (cols > bounds.max_table_cols || rows * cols > bounds.max_table_cells)
    return { issue: "표 크기 한도 초과", huge: true };
  let style: TableStyle | undefined;
  if (raw !== undefined) {
    style = tableStyle(raw, rows, cols);
    if (!style) return { issue: "표 속성이 올바르지 않습니다.", marker: true };
  }
  const anchors: Span[][] = [];
  for (let r = 0; r < rows; r++) {
    anchors.push([]);
    for (let c = 0; c < cols; c++) {
      const kids = table.children[r].children[c]?.children ?? [];
      const text =
        kids.length === 1 && kids[0].type === "text"
          ? source.slice(
              kids[0].position.start.offset,
              kids[0].position.end.offset,
            )
          : "";
      let span: Span = { r, c, rows: 0, cols: 0 };
      if (text === "{<}") {
        if (!c) return { issue: "왼쪽 병합 대상이 없습니다." };
        span = anchors[r][c - 1];
      } else if (text === "{^}") {
        if (r < 2)
          return { issue: "헤더를 넘는 세로 병합은 허용되지 않습니다." };
        span = anchors[r - 1][c];
      }
      anchors[r].push(span);
      span.rows = Math.max(span.rows, r - span.r + 1);
      span.cols = Math.max(span.cols, c - span.c + 1);
    }
  }
  const count = new Map<Span, number>();
  for (const s of anchors.flat()) count.set(s, (count.get(s) ?? 0) + 1);
  for (const [s, n] of count)
    if (s.rows * s.cols !== n)
      return { issue: "병합 셀은 직사각형이어야 합니다." };
  return { style, anchors };
}

// Replaces marker lines by container nodes. Whatever is wrong is reported and
// stays visible as literal text, so a half-typed preview never loses content.
function fold(root: Tree, source: string) {
  const issues: Issue[] = [];
  let open = undefined as
    { node: Tree; parent: Tree; marker: Tree } | undefined;
  const slice = (n: Tree) =>
    source.slice(n.position.start.offset, n.position.end.offset);
  const fail = (n: Tree, text: string) =>
    void issues.push({ line: n.position.start.line, text });
  const literal = (n: Tree) => ({
    type: "paragraph",
    position: n.position,
    children: [{ type: "text", value: n.raw, position: n.position }],
  });
  const broken = new Set<string>();
  if (/lantalk-file:/i.test(source))
    (function find(n: Tree) {
      if (n.type === "definition" && /^lantalk-file:/i.test(n.url))
        broken.add(n.identifier);
      n.children?.forEach(find);
    })(root);

  const walk = (parent: Tree, cell: boolean) => {
    const out: Tree[] = [];
    const put = (n: Tree) =>
      void (open?.parent === parent ? open!.node.children : out).push(n);
    const kids: Tree[] = parent.children;
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      if (n.type === "ltMarker") {
        const [, kind, rest = ""] = marker.exec(n.raw)!;
        const args = rest.trim();
        if (kind.startsWith("{")) {
          const table = kids[i + 1];
          if (
            kind !== "{lt-table" ||
            table?.type !== "table" ||
            table.position.start.line !== n.position.start.line + 1
          ) {
            fail(n, "표 속성 바로 다음에 표가 필요합니다.");
            put(literal(n));
          } else {
            table.marker = n;
            table.args = args;
          }
        } else if (kind === ":::") {
          if (open && open.parent === parent) {
            const done = open.node;
            done.position = {
              start: open.marker.position.start,
              end: n.position.end,
            };
            open = undefined;
            out.push(done);
          } else {
            if (open) fail(n, "블록 경계가 올바르지 않습니다.");
            put(literal(n));
          }
        } else {
          const type = kind.slice(6);
          const good =
            type === "note"
              ? palettes.callout.includes(args)
              : type === "align"
                ? palettes.align.includes(args)
                : !!args;
          if (open) fail(n, "블록 중첩은 허용되지 않습니다.");
          else if (!good) fail(n, "블록 속성이 올바르지 않습니다.");
          if (open || !good) put(literal(n));
          else {
            const node: Tree = { type: "ltBlock", kind: type, children: [] };
            node.value = type === "toggle" ? decodeString(args) : args;
            open = { node, parent, marker: n };
          }
        }
        continue;
      }
      if (n.type === "table") {
        const { marker: mark, args } = n;
        // Surplus cells are not part of a GFM table; see toTable.
        for (const row of n.children)
          if (row.children.length > n.align.length) {
            n.surplus = true;
            row.children.length = n.align.length;
          }
        const at = n.children[0].children[0]?.children[0] ?? n;
        const check = checkTable(n, source, args);
        if (check.issue) {
          fail(check.marker ? mark : at, check.issue);
          if (mark) put(literal(mark));
          if (check.huge) {
            put({ type: "code", value: slice(n), position: n.position });
            continue;
          }
        } else {
          n.style = check.style;
          n.anchors = check.anchors;
          if (mark)
            n.position = { start: mark.position.start, end: n.position.end };
        }
      } else if (n.hit) {
        const { hit } = n;
        if (hit.issue) {
          fail(n, hit.issue);
          put({ type: "text", value: slice(n), position: n.position });
          continue;
        }
        if (n.type === "ltLiteral") {
          const raw = source.slice(n.position.start.offset, hit.end);
          put({
            type: "text",
            value: decodeString(raw),
            position: n.position,
          });
          continue;
        }
        if (n.type === "ltFile") n.id = hit.id;
        else if (n.type === "wikiLink") {
          const title = source.slice(hit.from + 1, hit.to - 1);
          n.title = normal(cell ? title.replaceAll("\\|", "|") : title);
        } else if (n.type === "ltImage") {
          n.id = hit.id;
          n.caption = decodeString(source.slice(hit.from, hit.to));
          n.w = hit.attrs?.w ?? "75";
          n.align = hit.attrs?.align ?? "left";
        } else n.attrs = hit.attrs;
      } else if (n.type === "ltBreak") {
        put(
          cell
            ? { type: "break", position: n.position }
            : { type: "text", value: "{br}", position: n.position },
        );
        continue;
      } else if (
        (n.type === "image" && /^lantalk-file:/i.test(n.url)) ||
        (n.type === "imageReference" && broken.has(n.identifier))
      )
        issues.push({
          line: 1,
          text: "본문 이미지 참조 형식이 올바르지 않습니다.",
        });
      else if (
        (n.type === "link" && /^lantalk-file:/i.test(n.url)) ||
        (n.type === "linkReference" && broken.has(n.identifier))
      )
        issues.push({
          line: 1,
          text: "본문 첨부 링크 형식이 올바르지 않습니다.",
        });
      if (n.children) walk(n, cell || n.type === "tableCell");
      put(n);
    }
    if (open?.parent === parent) {
      const { node, marker: mark } = open!;
      fail(mark, "블록을 닫아야 합니다.");
      open = undefined;
      out.push(literal(mark), ...node.children);
    }
    parent.children = out;
  };
  walk(root, false);
  return issues;
}

// Text the reader sees, spaced like the server's search text.
function visible(root: Tree) {
  let out = "";
  const walk = (n: Tree) => {
    if (n.type === "ltBlock" && n.kind === "toggle") out += n.value + " ";
    if (n.type === "table" && n.anchors) {
      n.children.forEach((row: Tree, r: number) => {
        row.children.slice(0, n.align.length).forEach((c: Tree, i: number) => {
          const a = n.anchors[r][i];
          if (a.r === r && a.c === i) walk(c);
        });
      });
      return;
    }
    if (n.type === "wikiLink") out += n.title;
    else if (n.type === "ltImage") out += n.caption;
    else if (n.type === "image") out += n.alt ?? "";
    else if (n.type === "break") out += " ";
    else if (/^(?:text|inlineCode|code)$/.test(n.type)) out += n.value;
    else n.children?.forEach(walk);
    if (/^(?:paragraph|heading|tableCell|code|listItem)$/.test(n.type))
      out += " ";
  };
  walk(root);
  return normal(out.replace(/\s+/g, " "));
}

export function parseWiki(source: string, format: Format) {
  const v1 = format === 1;
  const tree: Tree = fromMarkdown(source, {
    extensions: [gfm(), v1 ? syntax(source) : legacySyntax],
    mdastExtensions: [gfmFromMarkdown(), v1 ? nodes(source) : legacyNodes],
  });
  const issues = v1 ? fold(tree, source) : [];
  if (size(source) > bounds.max_body_bytes)
    issues.unshift({ line: 1, text: "본문이 200KB를 넘습니다." });
  return { tree, issues };
}

// The facts the server derives on save. Format 0 has none: its text is raw.
export function inspectWiki(source: string, format: Format) {
  const { tree, issues } = parseWiki(source, format);
  const links = new Set<string>(),
    files: ImageRef[] = [];
  if (!format)
    return { issues, search: source, links: [], images: files, files };
  (function walk(n: Tree) {
    if (n.type === "wikiLink") links.add(n.title);
    const image = n.type === "ltImage";
    if (image || (n.type === "ltFile" && !n.hit.issue))
      files.push({
        image,
        id: n.id,
        caption: image ? n.caption : linkText(n),
        start: n.position.start.offset,
        end: n.position.end.offset,
        idStart: n.hit.idStart,
        idEnd: n.hit.idStart + n.id.length,
      });
    n.children?.forEach(walk);
  })(tree);
  files.sort((a, b) => a.start - b.start);
  return {
    issues,
    search: visible(tree),
    links: [...links].sort(),
    images: files.filter((f) => f.image),
    files,
  };
}
const linkText = (n: Tree): string =>
  n.value ?? (n.children ?? []).map(linkText).join("");

// Which attachments the body uses, and how.
export function bodyFiles(source: string, format: Format) {
  const images = new Set<string>(),
    links = new Set<string>(),
    all = new Set<string>();
  if (format && /lantalk-file:/i.test(source))
    for (const ref of inspectWiki(source, format).files) {
      all.add(ref.id);
      (ref.image ? images : links).add(ref.id);
    }
  return { images, links, all };
}

// Only real references are touched; examples in code keep their text.
export function remapImages(
  source: string,
  swap: (ref: ImageRef) => string | undefined,
) {
  const { files } = inspectWiki(source, 1);
  // The ids never overlap, even for an image inside a link label.
  for (const ref of [...files].sort((a, b) => b.idStart - a.idStart)) {
    const id = swap(ref);
    if (id)
      source = source.slice(0, ref.idStart) + id + source.slice(ref.idEnd);
  }
  return source;
}
// Replaces references by a plain note. Images only, unless "links" is given.
export function dropImages(source: string, prefix: string, links?: string) {
  const { files } = inspectWiki(source, 1);
  for (const { image, start, end, caption } of files.reverse()) {
    const lead = image ? prefix : links;
    if (lead === undefined) continue;
    const text = lead + ": " + (caption.trim() || "없음");
    const after = source.slice(end);
    const safe =
      !/[[\]()\\`*_~<>|&{}!:]/.test(caption) && !/^[([{:]/.test(after);
    source =
      source.slice(0, start) +
      (safe ? "[" + text + "]" : escapeAll("[" + text + "]")) +
      after;
  }
  return source;
}
const escapeAll = (s: string) =>
  s.replace(/[\r\n]+/g, " ").replace(/[!-/:-@[-`{-~]/g, "\\$&");

// -------------------------------------------------------------- Read view

const el = (name: string, props: Record<string, any>, children: Tree[]) => ({
  type: "lt",
  data: { hName: name, hProperties: props },
  children,
});

function readTable(n: Tree) {
  const style: TableStyle | undefined = n.style;
  const cells = (row: Tree, r: number) => {
    const out: Tree[] = [];
    for (let c = 0; c < n.align.length; c++) {
      const span: Span = n.anchors[r][c];
      if (span.r !== r || span.c !== c) continue;
      const at = r + 1 + "." + (c + 1);
      const align = style?.align[c + 1] ?? n.align[c];
      const side = style?.headercol && !c && r > 0;
      out.push(
        el(
          !r || side ? "th" : "td",
          {
            colSpan: span.cols > 1 ? span.cols : undefined,
            rowSpan: span.rows > 1 ? span.rows : undefined,
            scope: side ? "row" : undefined,
            align: align || undefined,
            dataBg: style?.bg[at],
            dataValign: style?.valign[at],
          },
          row.children[c]?.children ?? [],
        ),
      );
    }
    const height = style?.rows[r + 1];
    return el("tr", height ? { style: `height:${height}px` } : {}, out);
  };
  const [head, ...body] = n.children.map(cells);
  const cols = style?.cols;
  return el(
    "table",
    cols
      ? {
          className: "ltFixed",
          style: `width:${cols.reduce((a, b) => a + b, 0)}px`,
        }
      : {},
    [
      ...(cols
        ? [
            el(
              "colgroup",
              {},
              cols.map((w) => el("col", { style: `width:${w}px` }, [])),
            ),
          ]
        : []),
      el("thead", {}, [head]),
      ...(body.length ? [el("tbody", {}, body)] : []),
    ],
  );
}

function readMark(attrs: Attrs, children: Tree[]) {
  for (const [key, tag] of [
    ["sub", "sub"],
    ["sup", "sup"],
    ["u", "u"],
    ["b", "strong"],
  ])
    if (key in attrs) children = [el(tag, {}, children)];
  if (attrs.color || attrs.bg)
    children = [
      el(
        "span",
        { className: "ltMark", dataColor: attrs.color, dataBg: attrs.bg },
        children,
      ),
    ];
  return children;
}

function readable(node: Tree) {
  if (!node.children) return;
  node.children = node.children.flatMap((n: Tree) => {
    readable(n);
    if (n.type === "wikiLink") return wikiAnchor(n);
    if (n.type === "ltFile") return el("a", { dataDownload: n.id }, n.children);
    if (n.type === "ltMark") return readMark(n.attrs, n.children);
    if (n.type === "table" && n.anchors) return readTable(n);
    if (n.type === "ltImage")
      return el(
        "img",
        { dataFile: n.id, dataW: n.w, dataAlign: n.align, alt: n.caption },
        [],
      );
    if (n.type !== "ltBlock") return n;
    if (n.kind === "note")
      return el("aside", { dataKind: n.value }, n.children);
    if (n.kind === "align")
      return el(
        "div",
        { className: "ltAlign", dataAlign: n.value },
        n.children,
      );
    return el("details", { className: "ltToggle" }, [
      el("summary", {}, [{ type: "text", value: n.value }]),
      el("div", {}, n.children),
    ]);
  });
}
const wikiAnchor = (n: Tree) =>
  el("a", { dataWiki: n.title }, [{ type: "text", value: n.title }]);

// Unified plugin for react-markdown. The exact source is needed up front.
export function remarkWiki(
  this: any,
  { source, format }: { source: string; format: Format },
) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(
    format ? syntax(source) : legacySyntax,
  );
  (data.fromMarkdownExtensions ??= []).push(
    format ? nodes(source) : legacyNodes,
  );
  return (tree: Tree) => {
    if (format) fold(tree, source);
    readable(tree);
  };
}

// -------------------------------------------------------- Editor document
//
// Block nodes: paragraph, heading{level}, blockquote, codeBlock{language},
//   horizontalRule, bulletList{bullet,loose} > listItem,
//   orderedList{start,delimiter,loose} > listItem,
//   taskList{bullet,loose} > taskItem{checked}, callout{kind}, align{align},
//   details > detailsSummary + detailsContent, rawBlock{source,reason},
//   table{headerCol} > tableRow{height} > tableHeader | tableCell
//   {colspan,rowspan,colwidth,bg,align,valign}; column align is per column.
// Inline: text, hardBreak, wikiLink{title}, wikiImage{id,caption,w,align}.
// Marks: bold italic strike code underline subscript superscript
//   link{href,title} textStyle{color} highlight{color}. Colors are palette
//   keys. "code" combines with other marks, so its "excludes" must be empty.
// Attributes not listed here are ignored; empty paragraphs are not stored.

export type Mark = { type: string; attrs?: Record<string, any> };
export type Doc = {
  type: string;
  attrs?: Record<string, any>;
  content?: Doc[];
  text?: string;
  marks?: Mark[];
};

// Cannot be written in this format. "upgrade" means format 1 can.
class Refused extends Error {
  upgrade: boolean;
  constructor(message: string, upgrade = false) {
    super(message);
    this.upgrade = upgrade;
  }
}

const add = (marks: Mark[], mark: Mark) => [
  ...marks.filter((m) => m.type !== mark.type),
  mark,
];
const withMarks = (n: Doc, marks: Mark[]) =>
  marks.length ? { ...n, marks } : n;

function toInline(list: Tree[], marks: Mark[] = []): Doc[] {
  return list.flatMap((n: Tree): Doc[] => {
    const inside = (mark?: Mark) => {
      if (!n.children.length) throw new Refused("빈 서식");
      return toInline(n.children, mark ? add(marks, mark) : marks);
    };
    switch (n.type) {
      case "text":
        return n.value
          .split(/\r\n|\n|\r/)
          .flatMap((text: string, i: number) => [
            ...(i ? [{ type: "hardBreak" }] : []),
            ...(text ? [withMarks({ type: "text", text }, marks)] : []),
          ]);
      case "break":
        return [{ type: "hardBreak" }];
      case "inlineCode":
        return [
          withMarks(
            { type: "text", text: n.value.replace(/\r\n|\n|\r/g, " ") },
            add(marks, { type: "code" }),
          ),
        ];
      case "strong":
        return inside({ type: "bold" });
      case "emphasis":
        return inside({ type: "italic" });
      case "delete":
        return inside({ type: "strike" });
      case "link":
        return inside({
          type: "link",
          attrs: { href: n.url, title: n.title ?? null },
        });
      case "ltFile":
        return inside({
          type: "link",
          attrs: { href: fileHref(n.id), title: null },
        });
      case "wikiLink":
        return [
          withMarks({ type: "wikiLink", attrs: { title: n.title } }, marks),
        ];
      case "ltImage":
        return [
          withMarks(
            {
              type: "wikiImage",
              attrs: { id: n.id, caption: n.caption, w: n.w, align: n.align },
            },
            marks,
          ),
        ];
      case "ltMark": {
        const { attrs } = n;
        let next = marks;
        if (attrs.color)
          next =
            attrs.color === "default"
              ? next.filter((m) => m.type !== "textStyle")
              : add(next, { type: "textStyle", attrs: { color: attrs.color } });
        if (attrs.bg)
          next = add(next, { type: "highlight", attrs: { color: attrs.bg } });
        for (const [key, type] of [
          ["u", "underline"],
          ["b", "bold"],
          ["sub", "subscript"],
          ["sup", "superscript"],
        ])
          if (key in attrs) next = add(next, { type });
        if (!n.children.length) throw new Refused("빈 서식");
        return toInline(n.children, next);
      }
      default:
        throw new Refused(
          n.type === "html"
            ? "HTML"
            : n.type === "footnoteReference"
              ? "각주"
              : /Reference$/.test(n.type)
                ? "참조 링크"
                : n.type === "image"
                  ? "외부 이미지"
                  : n.type,
        );
    }
  });
}

const paragraph = (content: Doc[]): Doc =>
  content.length ? { type: "paragraph", content } : { type: "paragraph" };
const filled = (content: Doc[]) => (content.length ? content : [paragraph([])]);

function toBlock(n: Tree, source: string): Doc {
  const kids = () =>
    filled(n.children.map((child: Tree) => toBlock(child, source)));
  switch (n.type) {
    case "paragraph":
      return paragraph(toInline(n.children));
    case "heading": {
      const { content } = paragraph(toInline(n.children));
      return {
        type: "heading",
        attrs: { level: n.depth },
        ...(content && { content }),
      };
    }
    case "blockquote":
      return { type: "blockquote", content: kids() };
    case "thematicBreak":
      return { type: "horizontalRule" };
    case "code": {
      const info = [n.lang, n.meta].filter(Boolean).join(" ");
      const text = n.value.replace(/\r\n?/g, "\n");
      return {
        type: "codeBlock",
        attrs: { language: info || null },
        ...(text && { content: [{ type: "text", text }] }),
      };
    }
    case "list": {
      const items: Tree[] = n.children;
      const tasks = items.filter((i) => typeof i.checked === "boolean").length;
      if (tasks && (n.ordered || tasks < items.length))
        throw new Refused("섞인 체크리스트");
      // The marker is kept, so an edited list does not change every line.
      const sign = /^(?:\d+)?(.)/.exec(
        source.slice(items[0].position.start.offset),
      )![1];
      const loose = !!n.spread || items.some((i) => i.spread);
      return {
        type: n.ordered ? "orderedList" : tasks ? "taskList" : "bulletList",
        attrs: n.ordered
          ? { start: n.start ?? 1, delimiter: sign, loose }
          : { bullet: sign, loose },
        content: items.map((item) => {
          const content = filled(
            item.children.map((child: Tree) => toBlock(child, source)),
          );
          // An empty item is stored as a no-break space; see writeList.
          if (item.children[0]?.type === "paragraph" && blankItem(content[0]))
            content[0] = paragraph([]);
          if (!tasks) return { type: "listItem", content };
          return {
            type: "taskItem",
            attrs: { checked: item.checked },
            content,
          };
        }),
      };
    }
    case "ltBlock":
      if (n.kind === "note")
        return { type: "callout", attrs: { kind: n.value }, content: kids() };
      if (n.kind === "align")
        return { type: "align", attrs: { align: n.value }, content: kids() };
      return {
        type: "details",
        content: [
          {
            type: "detailsSummary",
            content: [{ type: "text", text: n.value }],
          },
          { type: "detailsContent", content: kids() },
        ],
      };
    case "table":
      return toTable(n);
    default:
      throw new Refused(
        n.type === "html"
          ? "HTML"
          : n.type === "footnoteDefinition"
            ? "각주"
            : n.type === "definition"
              ? "참조 링크"
              : n.type,
      );
  }
}

function toTable(n: Tree): Doc {
  const cols = n.align.length;
  // GFM drops surplus cells from view. Writing the row back would lose them.
  if (n.surplus || n.children.some((row: Tree) => row.children.length > cols))
    throw new Refused("열보다 셀이 많은 표");
  if (n.children.length * cols > bounds.max_table_cells)
    throw new Refused("표 크기 한도 초과");
  const style: TableStyle | undefined = n.style;
  return {
    type: "table",
    attrs: { headerCol: !!style?.headercol },
    content: n.children.map((row: Tree, r: number): Doc => {
      const content: Doc[] = [];
      for (let c = 0; c < cols; c++) {
        const span: Span = n.anchors?.[r][c] ?? { r, c, rows: 1, cols: 1 };
        if (span.r !== r || span.c !== c) continue;
        const at = r + 1 + "." + (c + 1);
        content.push({
          type: !r || (style?.headercol && !c) ? "tableHeader" : "tableCell",
          attrs: {
            colspan: span.cols,
            rowspan: span.rows,
            colwidth: style?.cols?.slice(c, c + span.cols) ?? null,
            bg: style?.bg[at] ?? null,
            align: style?.align[c + 1] ?? n.align[c] ?? null,
            valign: style?.valign[at] ?? null,
          },
          content: [paragraph(toInline(row.children[c]?.children ?? []))],
        });
      }
      return {
        type: "tableRow",
        attrs: { height: style?.rows[r + 1] ?? null },
        content,
      };
    }),
  };
}

// ----------------------------------------------------------- Normal form
//
// Two documents that Markdown cannot tell apart have the same normal form. It
// decides whether a block was edited and whether written text reads back.

type Item = { k: "text" | "link" | "image" | "break"; v: any; m: string[] };
type Cell = { items: Item[]; bg: string | null; valign: string | null };
type Grid = {
  cols: number;
  widths: number[] | null;
  heights: (number | null)[];
  align: (string | null)[];
  headerCol: boolean;
  cells: (Cell | "<" | "^")[][];
};

const soft = ["bold", "italic", "strike"];
const lt = ["textStyle", "highlight", "underline", "subscript", "superscript"];
const kindOf = (m: string) => m.split("\0", 1)[0];

function markKey({ type, attrs }: Mark) {
  if (type === "link") {
    const href = String(attrs?.href ?? "");
    if (/^lantalk-file:/i.test(href)) {
      if (!fileId(href)) throw new Refused("본문 파일 ID 형식");
      return ["link", href, ""].join("\0");
    }
    return ["link", href, attrs?.title ?? ""].join("\0");
  }
  if (type === "textStyle" || type === "highlight") {
    const color = attrs?.color;
    if (!color || (type === "textStyle" && color === "default")) return "";
    if (!palettes[type === "highlight" ? "bg" : "color"].includes(color))
      throw new Refused("허용되지 않은 색상");
    return type + "\0" + color;
  }
  if (type === "code" || soft.includes(type) || lt.includes(type)) return type;
  throw new Refused("지원하지 않는 서식: " + type);
}
const same = (a: Item, b: Item) =>
  a.k === "text" && b.k === "text" && a.m.join("\n") === b.m.join("\n");
function merged(list: Item[]) {
  const out: Item[] = [];
  for (const item of list) {
    if (item.k === "text" && !item.v) continue;
    const prev = out.at(-1);
    if (prev && same(prev, item)) prev.v += item.v;
    else out.push({ ...item });
  }
  return out;
}
const autoHref = (text: string, m: string) => {
  const [, href, title] = m.split("\0");
  return (
    !title &&
    ((href === text && /^https?:\/\//i.test(text)) ||
      (href === "http://" + text && /^www\./i.test(text)) ||
      (href === "mailto:" + text && text.includes("@")))
  );
};

function normInline(content: Doc[] = []): Item[] {
  const raw = content.flatMap((n): Item[] => {
    if (n.type === "hardBreak") return [{ k: "break", v: "\n", m: [] }];
    const m = [...new Set((n.marks ?? []).map(markKey).filter(Boolean))]
      .filter((key) => key !== "code" || n.type === "text")
      .sort();
    if (n.type === "text") {
      if (m.includes("code"))
        return [{ k: "text", v: n.text!.replace(/[\r\n]+/g, " "), m }];
      return n
        .text!.split(/\r\n|\n|\r/)
        .flatMap((v, i): Item[] => [
          ...(i ? [{ k: "break", v: "\n", m: [] } as Item] : []),
          { k: "text", v, m },
        ]);
    }
    if (n.type === "wikiLink") {
      const title = normal(String(n.attrs?.title ?? ""));
      if (!title || /[[\]\r\n]/.test(title) || [...title].length > 400)
        return [{ k: "text", v: title.replace(/[\r\n]+/g, " "), m }];
      return [{ k: "link", v: title, m }];
    }
    if (n.type === "wikiImage") {
      const { id, caption, w, align } = n.attrs ?? {};
      if (!uuid.test(id)) throw new Refused("이미지 ID 형식");
      const v = [
        id,
        String(caption ?? "").replace(/[\r\n]+/g, " "),
        String(w ?? "75"),
        String(align ?? "left"),
      ];
      if (!palettes.img_w.includes(v[2]) || !palettes.img_align.includes(v[3]))
        throw new Refused("이미지 속성");
      return [{ k: "image", v, m }];
    }
    throw new Refused("지원하지 않는 요소: " + n.type);
  });
  const lines: Item[][] = [[]];
  for (const item of raw)
    if (item.k === "break") lines.push([]);
    else lines.at(-1)!.push(item);
  // Blank edges of a line are not content, and emphasis never covers the blank
  // at its own edge ("**word **" is not emphasis in Markdown).
  const neat = lines.map((line) => {
    const bits = merged(line).flatMap((i): Item[] => {
      if (i.k !== "text" || i.m.includes("code")) return [i];
      const [, a, b, c] = /^(\s*)(.*?)(\s*)$/s.exec(i.v)!;
      return [a, b, c].filter(Boolean).map((v) => ({ ...i, v }));
    });
    const blank = (i?: Item) =>
      !!i && i.k === "text" && !i.m.includes("code") && !i.v.trim();
    let list = merged(
      bits.map((bit, at) => {
        if (!blank(bit)) return bit;
        let a = at - 1,
          b = at + 1;
        while (blank(bits[a])) a--;
        while (blank(bits[b])) b++;
        return {
          ...bit,
          m: bit.m.filter(
            (m) =>
              !soft.includes(m) ||
              (bits[a]?.m.includes(m) && bits[b]?.m.includes(m)),
          ),
        };
      }),
    );
    if (list[0]?.k === "text" && !list[0].m.length)
      list[0].v = list[0].v.replace(/^[ \t]+/, "");
    const end = list.at(-1);
    if (end?.k === "text" && !end.m.length)
      end.v = end.v.replace(/[ \t]+$/, "");
    return merged(list);
  });
  while (neat.length && !neat[0].length) neat.shift();
  while (neat.length && !neat.at(-1)!.length) neat.pop();
  // A blank line inside a paragraph would end it.
  return neat
    .filter((line) => line.length)
    .flatMap((line, i) => [
      ...(i ? [{ k: "break", v: "\n", m: [] } as Item] : []),
      ...line,
    ]);
}

const px = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(n)));

function normTable(table: Doc): Grid {
  const rows = table.content ?? [];
  const cells: (Cell | "<" | "^")[][] = rows.map(() => []);
  const align: (string | null)[] = [],
    widths: (number | undefined)[] = [];
  let side = rows.length > 1;
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row.content ?? []) {
      while (cells[r][c]) c++;
      const a = cell.attrs ?? {};
      const wide = Math.max(1, a.colspan ?? 1),
        tall = Math.min(rows.length - r, Math.max(1, a.rowspan ?? 1));
      if (!r && tall > 1)
        throw new Refused("헤더 행은 아래 행과 병합할 수 없습니다");
      if (c + wide > bounds.max_table_cols)
        throw new Refused("표 크기 한도 초과");
      const items = (cell.content ?? []).flatMap((p, i): Item[] => {
        if (p.type !== "paragraph")
          throw new Refused("표 안에는 글과 이미지만 넣을 수 있습니다");
        const line = normInline(p.content);
        return i && line.length
          ? [{ k: "break", v: "\n", m: [] }, ...line]
          : line;
      });
      if (items[0]?.k === "break") items.shift();
      if (a.bg && !palettes.cell_bg.includes(a.bg))
        throw new Refused("허용되지 않은 음영");
      if (a.valign && !palettes.valign.includes(a.valign))
        throw new Refused("세로 정렬");
      for (let y = 0; y < tall; y++)
        for (let x = 0; x < wide; x++)
          cells[r + y][c + x] = x
            ? "<"
            : y
              ? "^"
              : { items, bg: a.bg || null, valign: a.valign || null };
      if (a.align) {
        if (
          !palettes.align.includes(a.align) ||
          (align[c] ?? a.align) !== a.align
        )
          throw new Refused("가로 정렬은 열 전체에만 적용할 수 있습니다");
        align[c] = a.align;
      }
      if (Array.isArray(a.colwidth))
        a.colwidth.forEach((w: number, x: number) => {
          if (w > 0 && x < wide) widths[c + x] ??= w;
        });
      if (r && !c && cell.type !== "tableHeader") side = false;
      c += wide;
    }
  });
  const cols = Math.max(1, ...cells.map((row) => row.length));
  if (cols * rows.length > bounds.max_table_cells)
    throw new Refused("표 크기 한도 초과");
  const each = Array.from({ length: cols }, (_, c) => c);
  return {
    cols,
    widths: widths.some(Boolean)
      ? each.map((c) => px(widths[c] ?? 120, 40, 2000))
      : null,
    heights: rows.map((row) =>
      row.attrs?.height ? px(row.attrs.height, 24, 2000) : null,
    ),
    align: each.map((c) => align[c] ?? null),
    headerCol: side,
    cells: cells.map((row) =>
      each.map((c) => row[c] ?? { items: [], bg: null, valign: null }),
    ),
  };
}

const plainText = (n: Doc): string =>
  n.text ?? (n.content ?? []).map(plainText).join("");
const isList = (n?: Doc) => !!n && /List$/.test(n.type);
const kept = (list: Doc[] = []) =>
  list.filter(
    (n) => n.type !== "paragraph" || normInline(n.content).length > 0,
  );
// Neighbours that need an empty line between them inside a tight list item.
const apart = (a: Doc, b: Doc) =>
  a.type === "heading" || a.type === "codeBlock" || a.type === "horizontalRule"
    ? false
    : a.type !== "paragraph" ||
      !(
        /^(?:bulletList|taskList|codeBlock|blockquote|heading)$/.test(b.type) ||
        (b.type === "orderedList" && (b.attrs?.start ?? 1) === 1)
      );
// A no-break space stands for an item without text; see writeList.
const blankItem = (n: Doc) =>
  n.type === "paragraph" &&
  n.content?.length === 1 &&
  n.content[0].text === "\u00a0";
const itemKids = (item: Doc) => {
  const [first, ...rest] = kept(item.content);
  return !first ? [] : blankItem(first) ? rest : [first, ...rest];
};
const directive = /^(?:callout|align|details)$/;
function isLoose(list: Doc) {
  const items = (list.content ?? []).map(itemKids);
  return (
    items.some((kids) =>
      kids.some(
        (k, i) =>
          (i && apart(kids[i - 1], k)) ||
          // The blank lines in a directive are the item's own.
          (directive.test(k.type) &&
            kept((k.type === "details" ? k.content![1] : k).content).length >
              1),
      ),
    ) ||
    (!!list.attrs?.loose &&
      (items.length > 1 || items.some((kids) => kids.length > 1)))
  );
}

// Micromark reads the first of two lists in a quote as a loose one.
const quoted = (list?: Doc[]) =>
  kept(list).map((n, i, all) =>
    isList(n) && isList(all[i + 1])
      ? { ...n, attrs: { ...n.attrs, loose: true } }
      : n,
  );

function norm(n: Doc): any {
  const kids = (list?: Doc[]) => kept(list).map(norm);
  const a = n.attrs ?? {};
  switch (n.type) {
    case "paragraph":
      return ["p", normInline(n.content)];
    case "heading":
      return ["h", a.level, title(n)];
    case "blockquote":
      return ["q", quoted(n.content).map(norm)];
    case "horizontalRule":
      return ["hr"];
    case "codeBlock":
      return ["pre", (a.language || "").trim(), plainText(n)];
    case "bulletList":
      return ["ul", isLoose(n), n.content!.map((i) => itemKids(i).map(norm))];
    case "orderedList":
      return [
        "ol",
        a.start ?? 1,
        isLoose(n),
        n.content!.map((i) => itemKids(i).map(norm)),
      ];
    case "taskList":
      return [
        "todo",
        isLoose(n),
        n.content!.map((i) => [!!i.attrs?.checked, itemKids(i).map(norm)]),
      ];
    case "callout":
      return ["note", a.kind, kids(n.content)];
    case "align":
      return ["align", a.align, kids(n.content)];
    case "details":
      return ["toggle", summary(n), kids(n.content?.[1]?.content)];
    case "table":
      return ["table", normTable(n)];
    case "rawBlock":
      return ["raw", a.source];
  }
  throw new Refused("지원하지 않는 블록: " + n.type);
}
const summary = (n: Doc) =>
  plainText(n.content?.[0] ?? { type: "" })
    .replace(/\s+/g, " ")
    .trim() || "펼치기";
// A heading is one line. A break inside it is written as a blank.
const title = (n: Doc) =>
  normInline(
    n.content?.map((i) =>
      i.type === "hardBreak" ? { type: "text", text: " " } : i,
    ),
  );
const keyOf = (n: Doc) => JSON.stringify(norm(n));

// --------------------------------------------------------------- Writing

type Way = { em: "*" | "_" | "lt"; all: boolean };
type Context = {
  format: Format;
  refs: boolean; // the page has reference definitions, so "[x]" can be a link
  way?: Way; // undefined: find one by reading the text back
  cell?: boolean;
  inside?: boolean; // in a directive, which cannot hold another one
  marker?: string; // list markers the neighbours already use
  rows?: Map<string, string>; // unchanged table rows of the edited page
  exact?: boolean;
};

const word = /[\p{L}\p{N}]/u;
const entity = /^&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{0,31});/i;

// "more": other inline content follows directly.
function escapeText(s: string, ctx: Context, way: Way, more: boolean) {
  const v1 = ctx.format === 1,
    tildes = s.split("~").length > 2;
  return s.replace(/[!-/:-@[-`{-~]/g, (c, i: number) => {
    const next = s[i + 1],
      prev = s[i - 1],
      rest = s.slice(i, i + 40);
    let hit =
      way.all &&
      (/[\\`*_[\]<>&~|{}!:#@]/.test(c) ||
        (c === "." && /(?:^|\W)www$/i.test(s.slice(Math.max(0, i - 4), i))));
    if (c === "\\") hit ||= next === undefined || punct.test(next);
    else if (c === "`") hit = true;
    else if (c === "*")
      hit ||= !(/\s/.test(prev ?? "x") && /\s/.test(next ?? "x"));
    else if (c === "_")
      hit ||= !(
        (word.test(prev ?? "") && word.test(next ?? "")) ||
        (/\s/.test(prev ?? "x") && /\s/.test(next ?? "x"))
      );
    else if (c === "[") hit ||= ctx.refs || next === "[" || next === "^";
    else if (c === "]")
      hit ||= /^\](?:[([:]|\{lt)/.test(rest) || (next === undefined && more);
    else if (c === "<") hit ||= /^<[a-z/!?]/i.test(rest);
    else if (c === "&") hit ||= entity.test(rest);
    else if (c === "~") hit ||= tildes;
    else if (c === "|") hit ||= !!ctx.cell;
    else if (c === "{") hit ||= v1 && /^\{(?:lt|br\}|<\}|\^\})/.test(rest);
    return hit ? "\\" + c : c;
  });
}
// Characters that only mean something at the start of a line.
function escapeStart(s: string, v1: boolean) {
  if (
    /^(?:#{1,6}|[-+*])(?=[ \t]|$)/.test(s) ||
    /^(?:>|~~~|\[[ xX]\](?:\s|$))/.test(s) ||
    /^(?:=+|-+)[ \t]*$/.test(s) ||
    /^([-_*])(?:[ \t]*\1){2,}[ \t]*$/.test(s) ||
    (v1 && /^:::(?:lt-|\s*$)/.test(s))
  )
    return "\\" + s;
  return s.replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, "$1\\$2");
}
const fence = (s: string, min: number) =>
  "`".repeat(
    Math.max(
      min,
      1 + Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length)),
    ),
  );

function codeSpan(s: string, cell: boolean) {
  const runs = new Set((s.match(/`+/g) ?? []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const pad =
    /^`|`$/.test(s) || (/^ .* $/s.test(s) && s.trim() !== "") ? " " : "";
  const out = "`".repeat(n) + pad + s + pad + "`".repeat(n);
  return cell ? out.replaceAll("|", "\\|") : out;
}

function writeRun(
  items: Item[],
  ctx: Context,
  way: Way,
  before = "",
  after = "",
  color = "default",
): string {
  const v1 = ctx.format === 1;
  const peek = (i: number) => {
    const n = items[i];
    if (!n) return after;
    const kinds = n.m.map(kindOf);
    if (kinds.includes("link") || kinds.some((k) => lt.includes(k))) return "[";
    if (kinds.some((k) => soft.includes(k))) return "*";
    if (kinds.includes("code")) return "`";
    return n.k === "text" ? n.v[0] : n.k === "link" ? "[" : "!";
  };
  let out = "";
  for (let i = 0; i < items.length;) {
    const item = items[i];
    const free = item.m.filter((m) => m !== "code");
    if (!free.length) {
      if (item.k === "link") {
        const cell = ctx.cell && item.v.includes("|");
        if (cell && !v1 && /(^|[^\\])\|/.test(item.v))
          throw new Refused("표 안 문서 링크의 | 기호", true);
        out +=
          "[[" + (cell && v1 ? item.v.replaceAll("|", "\\|") : item.v) + "]]";
      } else if (item.k === "image") {
        if (!v1) throw new Refused("본문 이미지", true);
        const [id, caption, w, align] = item.v;
        const attrs = [
          w !== "75" && "w=" + w,
          align !== "left" && "align=" + align,
        ].filter(Boolean);
        out +=
          "![" +
          caption.replace(/[\\`[\]|]|&(?=[#\w]+;)/g, "\\$&") +
          "](" +
          scheme +
          id +
          ")" +
          (attrs.length ? "{lt " + attrs.join(" ") + "}" : "");
      } else if (item.m.includes("code")) out += codeSpan(item.v, !!ctx.cell);
      else out += escapeText(item.v, ctx, way, !!peek(i + 1));
      i++;
      continue;
    }
    // Open the marks that reach furthest first.
    const reach = (m: string) => {
      let j = i;
      while (items[j]?.m.includes(m)) j++;
      return j;
    };
    const end = Math.max(...free.map(reach));
    const far = free.filter((m) => reach(m) === end);
    const styles = far.filter((m) => lt.includes(kindOf(m)));
    const link = far.find((m) => kindOf(m) === "link");
    const prev = out.at(-1) ?? before,
      next = peek(end);
    const inner = (drop: string[], a: string, b: string) =>
      writeRun(
        items
          .slice(i, end)
          .map((n) => ({ ...n, m: n.m.filter((m) => !drop.includes(m)) })),
        ctx,
        way,
        a,
        b,
        styles
          .find((m) => drop.includes(m) && kindOf(m) === "textStyle")
          ?.split("\0")[1] ?? color,
      );
    if (link && !v1 && link.includes(scheme))
      throw new Refused("첨부 링크", true);
    if (link) {
      const text = items
        .slice(i, end)
        .map((n) => (n.k === "text" && n.m.length === 1 ? n.v : "\0"))
        .join("");
      const [, href, title] = link.split("\0");
      if (
        autoHref(text, link) &&
        !/[\\`*[\]<>|~]/.test(text) &&
        (!prev || /[\s(*_~]/.test(prev)) &&
        // An address runs on to the next blank, except for closing marks.
        (items[end]
          ? !items[end].m.length &&
            items[end].k === "text" &&
            (/^[.,;:!?'")]*\s/.test(items[end].v) ||
              (/^[.,;:!?'")]*$/.test(items[end].v) &&
                !items[end + 1] &&
                !after))
          : !after)
      )
        out += text;
      else {
        const bar = (s: string) => (ctx.cell ? s.replaceAll("|", "\\|") : s);
        const url = href.replace(/[\r\n]/g, "").replace(/&(?=[#\w]+;)/g, "\\&");
        const dest =
          !url || /[\s<>()\\\0-\x1f]/.test(url)
            ? "<" + url.replace(/[<>]|\\(?!&)/g, "\\$&") + ">"
            : url;
        const note = title
          ? ' "' + title.replace(/["\\]|&(?=[#\w]+;)/g, "\\$&") + '"'
          : "";
        out += "[" + inner([link], "[", "]") + "](" + bar(dest + note) + ")";
      }
    } else if (styles.length) {
      if (!v1) throw new Refused("확장 서식", true);
      const bold = far.includes("bold");
      const value = (kind: string) =>
        styles.find((m) => kindOf(m) === kind)?.split("\0")[1];
      const attrs = [
        value("textStyle") && "color=" + value("textStyle"),
        value("highlight") && "bg=" + value("highlight"),
        styles.includes("underline") && "u",
        bold && "b",
        styles.includes("subscript") && "sub",
        styles.includes("superscript") && "sup",
      ].filter(Boolean);
      out +=
        "[" +
        inner(bold ? [...styles, "bold"] : styles, "", "") +
        "]{lt " +
        attrs.join(" ") +
        "}";
    } else {
      const m = soft.find((s) => far.includes(s))!;
      const sign = way.em === "_" ? "_" : "*";
      const delim = m === "bold" ? sign + sign : m === "italic" ? sign : "~~";
      const body = inner([m], delim[0], delim[0]);
      // CommonMark flanking: "**(주의)**를" does not close, because the mark
      // sits between punctuation and a letter.
      const core = body.replace(/^[*_~]+|[*_~]+$/g, "") || body;
      const sides = (inside: string, outside: string) =>
        !/[\p{P}\p{S}]/u.test(inside) ||
        !outside ||
        /[\s\p{P}\p{S}]/u.test(outside);
      const fits =
        way.em !== "lt" &&
        sides([...core][0], prev) &&
        sides([...core].at(-1)!, next);
      if (fits || !v1) out += delim + body + delim;
      else if (m === "bold") out += "[" + inner([m], "", "") + "]{lt b}";
      // There is no lt mark for these. A label is read on its own, so its
      // edges always fit; repeating the colour in effect changes nothing.
      else out += "[" + delim + body + delim + "]{lt color=" + color + "}";
    }
    i = end;
  }
  return out;
}

const plainWay: Way = { em: "*", all: false };
const ways = (format: Format): Way[] =>
  (format ? ["*", "_", "lt", "*!", "lt!"] : ["*", "_", "*!", "_!"]).map(
    (s) => ({ em: s.replace("!", "") as Way["em"], all: s.endsWith("!") }),
  );

const itemsKey = (items: Item[], links = true) =>
  JSON.stringify(
    links
      ? items
      : merged(
          items.map((i) => ({
            ...i,
            m: i.m.filter((m) => kindOf(m) !== "link" || !autoHref(i.v, m)),
          })),
        ),
  );

function writeInline(
  items: Item[],
  ctx: Context,
  place: "p" | "h" | "cell",
): string {
  if (!items.length) return "";
  const text = (way: Way) => {
    const lines: Item[][] = [[]];
    for (const item of items)
      if (item.k === "break") lines.push([]);
      else lines.at(-1)!.push(item);
    const out = lines.map((line) => writeRun(line, ctx, way));
    if (place === "cell") {
      if (out.length > 1 && !ctx.format) throw new Refused("셀 줄바꿈", true);
      return out.join("{br}");
    }
    return out
      .map((s) => (place === "p" ? escapeStart(s, ctx.format === 1) : s))
      .join("\n");
  };
  if (ctx.way) return text(ctx.way);
  const read = (s: string): Item[] | undefined => {
    const source =
      place === "p" ? s : place === "h" ? "# " + s : `| ${s} |\n| --- |`;
    const { tree, issues } = parseWiki(source, ctx.format);
    if (issues.length || tree.children.length !== 1) return;
    let node = tree.children[0];
    if (node.type === "table") node = node.children[0].children[0];
    else if (node.type !== (place === "h" ? "heading" : "paragraph")) return;
    try {
      return normInline(toInline(node.children));
    } catch {
      return;
    }
  };
  const want = itemsKey(items);
  const tries = ways(ctx.format).map((way) => {
    const s = text(way);
    return { s, got: read(s) };
  });
  const exact = tries.find(({ got }) => got && itemsKey(got) === want);
  if (exact) return exact.s;
  // An address typed as plain text turns into a link when it is read back.
  const near = tries.find(
    ({ got }) => got && itemsKey(got, false) === itemsKey(items, false),
  );
  if (near) return near.s;
  throw new Refused(
    "이 서식 조합은 저장할 수 없습니다",
    !ctx.format && items.some((i) => i.m.some((m) => soft.includes(m))),
  );
}

const indent = (s: string, pad: string) => s.replace(/\n(?!\n|$)/g, "\n" + pad);

function writeList(n: Doc, ctx: Context): string {
  const a = n.attrs ?? {},
    loose = isLoose(n),
    ordered = n.type === "orderedList",
    task = n.type === "taskList";
  const sign = [ordered ? a.delimiter : a.bullet, ...(ordered ? ".)" : "-*+")]
    .filter((s) => (ordered ? /^[.)]$/ : /^[-*+]$/).test(s ?? ""))
    .find((s) => !ctx.marker?.includes(s!))!;
  const start = a.start ?? 1;
  return n
    .content!.map((item, i) => {
      const lead = ordered ? start + i + sign : sign;
      const kids = itemKids(item);
      const box = !task ? "" : item.attrs?.checked ? "[x] " : "[ ] ";
      let body = writeBlocks(kids, { ...ctx, marker: undefined }, loose);
      // Without text there is no task, and the server's parser ends the list.
      if (!body || (task && kids[0].type !== "paragraph"))
        body = "&nbsp;" + (body && (loose ? "\n\n" : "\n") + body);
      // "- ---" is a rule, not an item with a rule in it.
      if (kids[0]?.type === "horizontalRule") body = body.replace("---", "___");
      return lead + " " + box + indent(body, " ".repeat(lead.length + 1));
    })
    .join(loose ? "\n\n" : "\n");
}

function writeBlocks(list: Doc[], ctx: Context, loose = true) {
  let out = "",
    marker: string | undefined;
  kept(list).forEach((n, i, all) => {
    const prev = all[i - 1];
    // Two lists in a row only stay two lists with different markers.
    const next = {
      ...ctx,
      marker: isList(prev) && isList(n) ? marker : undefined,
    };
    const text = writeBlock(n, next);
    marker = isList(n) ? /^\d*(.)/.exec(text)![1] : undefined;
    out += (i ? (loose || apart(prev, n) ? "\n\n" : "\n") : "") + text;
  });
  return out;
}

const rowKey = (row: Grid["cells"][0]) =>
  JSON.stringify(row.map((c) => (typeof c === "string" ? c : c.items)));
const styleLine = (g: Grid) => {
  const cells = (pick: (c: Cell) => string | null) =>
    g.cells.flatMap((row, r) =>
      row.flatMap((c, i) => {
        const v = typeof c === "string" ? null : pick(c);
        return v ? [`${r + 1}.${i + 1}:${v}`] : [];
      }),
    );
  const parts = [
    ["cols", g.widths ?? []],
    ["rows", g.heights.flatMap((h, r) => (h ? [r + 1 + ":" + h] : []))],
    ["bg", cells((c) => c.bg)],
    ["valign", cells((c) => c.valign)],
    ["headercol", g.headerCol ? [1] : []],
  ].flatMap(([key, v]) =>
    v.length ? [key + "=" + (v as any[]).join(",")] : [],
  );
  return parts.length ? "{lt-table " + parts.join(" ") + "}" : "";
};
const ruleLine = (g: Grid) =>
  "| " +
  g.align
    .map((a) =>
      a === "left" ? ":---" : a === "center" ? ":---:" : a ? "---:" : "---",
    )
    .join(" | ") +
  " |";

function writeTable(n: Doc, ctx: Context) {
  const g = normTable(n),
    style = styleLine(g);
  if (
    !ctx.format &&
    (style || g.cells.flat().some((c) => typeof c === "string"))
  )
    throw new Refused("확장 표", true);
  const rows = g.cells.map(
    (row) =>
      ctx.rows?.get(rowKey(row)) ??
      "| " +
        row
          .map((c) =>
            typeof c === "string"
              ? "{" + c + "}"
              : writeInline(c.items, { ...ctx, cell: true }, "cell"),
          )
          .join(" | ") +
        " |",
  );
  const rule = ruleLine(g);
  rows.splice(1, 0, ctx.rows?.get(rule) ?? rule);
  if (style) rows.unshift(ctx.rows?.get(style) ?? style);
  return rows.join("\n");
}

function writeBlock(n: Doc, ctx: Context): string {
  const a = n.attrs ?? {};
  const wrap = (head: string, body?: Doc[]) => {
    if (!ctx.format) throw new Refused("확장 블록", true);
    if (ctx.inside)
      throw new Refused(
        "안내 상자·접기·정렬 블록은 서로 겹쳐 넣을 수 없습니다",
      );
    const inner = writeBlocks(body ?? [], { ...ctx, inside: true });
    return ":::lt-" + head + "\n" + (inner && inner + "\n") + ":::";
  };
  switch (n.type) {
    case "paragraph":
      return writeInline(normInline(n.content), ctx, "p");
    case "heading":
      return (
        "#".repeat(a.level) +
        " " +
        writeInline(title(n), ctx, "h")
      ).replace(/[ \t]+$/, "");
    case "blockquote": {
      const inner = writeBlocks(quoted(n.content), ctx);
      return inner
        .split("\n")
        .map((line) => (line ? "> " + line : ">"))
        .join("\n");
    }
    case "horizontalRule":
      return "---";
    case "codeBlock": {
      const text = plainText(n).replace(/\r\n?/g, "\n"),
        info = (a.language || "").trim().replace(/[\\]|&(?=[#\w]+;)/g, "\\$&");
      const mark = info.includes("`")
        ? "~".repeat(
            1 + Math.max(2, ...(text.match(/~+/g) ?? []).map((r) => r.length)),
          )
        : fence(text, 3);
      return mark + info + "\n" + (text && text + "\n") + mark;
    }
    case "bulletList":
    case "orderedList":
    case "taskList":
      return writeList(n, ctx);
    case "callout":
      if (!palettes.callout.includes(a.kind))
        throw new Refused("안내 상자 종류");
      return wrap("note " + a.kind, n.content);
    case "align":
      if (!palettes.align.includes(a.align)) throw new Refused("정렬 종류");
      return wrap("align " + a.align, n.content);
    case "details":
      return wrap(
        "toggle " + summary(n).replace(/[\\`]|&(?=[#\w]+;)/g, "\\$&"),
        n.content?.[1]?.content,
      );
    case "table":
      return writeTable(n, ctx);
  }
  throw new Refused("지원하지 않는 블록: " + n.type);
}

// ------------------------------------------------------- Page and session

type Block = { start: number; end: number; key: string; node: Doc };
export type WikiSession = {
  source: string;
  format: Format;
  eol: string;
  refs: boolean;
  issues: Issue[];
  blocks: Block[];
  doc: Doc;
};

// Whole lines belong to a block, so blocks and the blank lines between them
// always add up to the exact source.
function readBlocks(source: string, format: Format) {
  const bom = source.startsWith("\ufeff") ? 1 : 0;
  const body = source.slice(bom);
  const { tree, issues } = parseWiki(body, format);
  const blocks: Block[] = [];
  let refs = false,
    at = 0;
  const raw = (start: number, end: number, reason: string) => {
    const text = body.slice(start, end);
    const node = { type: "rawBlock", attrs: { source: text, reason } };
    blocks.push({
      start: start + bom,
      end: end + bom,
      node,
      key: JSON.stringify(["raw", text]),
    });
  };
  const gap = (end: number) => {
    const text = body.slice(at, end);
    if (!text.trim()) return;
    const lead = /^(?:[ \t]*(?:\r\n|\n|\r))*/.exec(text)![0].length;
    raw(at + lead, at + text.trimEnd().length, "알 수 없는 내용");
  };
  (function find(n: Tree) {
    if (/^(?:definition|footnoteDefinition)$/.test(n.type)) refs = true;
    n.children?.forEach(find);
  })(tree);
  for (const n of tree.children) {
    const from = n.position.start.offset;
    let start = from;
    while (start > at && !/[\r\n]/.test(body[start - 1])) start--;
    let end = n.position.end.offset;
    while (end < body.length && !/[\r\n]/.test(body[end])) end++;
    while (end > start && /[\r\n]/.test(body[end - 1])) end--;
    gap(start);
    try {
      const node = toBlock(n, body);
      blocks.push({
        start: start + bom,
        end: end + bom,
        node,
        key: keyOf(node),
      });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      raw(start, end, e.message);
    }
    at = end;
  }
  gap(body.length);
  return { blocks, issues, refs };
}

const lf = (s: string) => s.replace(/\r\n?/g, "\n");

// Writes one top-level block and proves that it reads back as the same block.
function writeTop(n: Doc, ctx: Context, key: string): string {
  const reads = (s: string) => {
    const { blocks, issues } = readBlocks(s, ctx.format);
    return !issues.length && blocks.length === 1 ? blocks[0] : undefined;
  };
  let first: string | undefined;
  try {
    first = writeBlock(n, { ...ctx, way: plainWay });
    if (reads(first)?.key === key) return first;
  } catch (e) {
    if (!(e instanceof Refused) || e.upgrade) throw e;
  }
  const text = writeBlock(n, ctx);
  const got = reads(text);
  if (got && (got.key === key || looseKey(got.node) === looseKey(n)))
    return text;
  throw new Refused("이 블록은 저장 형식으로 옮길 수 없습니다");
}
// Same, but an address counts the same with and without its automatic link.
const looseKey = (n: Doc) => {
  const strip = (v: any): any =>
    Array.isArray(v)
      ? v.length && v[0]?.k
        ? itemsKey(v, false)
        : v.map(strip)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]))
        : v;
  return JSON.stringify(strip(norm(n)));
};

// A block that could not be written back opens as read-only source.
export function openWiki(source: string, format: Format): WikiSession {
  const { blocks, issues, refs } = readBlocks(source, format);
  for (const b of blocks) {
    if (b.node.type === "rawBlock") continue;
    const text = source.slice(b.start, b.end);
    try {
      try {
        writeTop(b.node, { format, refs }, b.key);
      } catch (e) {
        if (!(e instanceof Refused) || !e.upgrade) throw e;
        writeTop(b.node, { format: 1, refs }, b.key);
      }
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      b.node = { type: "rawBlock", attrs: { source: text, reason: e.message } };
      b.key = JSON.stringify(["raw", text]);
    }
  }
  const crlf = source.split("\r\n").length * 2 > source.split("\n").length;
  return {
    source,
    format,
    eol: crlf && source.includes("\r\n") ? "\r\n" : "\n",
    refs,
    issues,
    blocks,
    doc: { type: "doc", content: filled(blocks.map((b) => b.node)) },
  };
}

export type Saved = {
  ok: boolean;
  source: string;
  format: Format;
  issues: Issue[];
};

// Never throws for content. When ok is false the editor keeps its draft and
// offers the Markdown source mode; "issues" says why.
export function saveWiki(session: WikiSession, doc: Doc): Saved {
  for (const format of [session.format, 1] as Format[]) {
    try {
      return compose(session, doc, format);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (e.upgrade && !format) continue;
      return {
        ok: false,
        source: session.source,
        format,
        issues: [{ line: 0, text: e.message }],
      };
    }
  }
  throw Error("unreachable");
}

type Piece = {
  gap: string;
  text: string;
  key: string;
  node: Doc;
  from?: number;
};

function compose(session: WikiSession, doc: Doc, format: Format): Saved {
  const { source, blocks, eol: nl } = session;
  const list = kept(doc.content).map((node) => ({ node, key: keyOf(node) }));
  // Match unchanged blocks from both ends, then in order in between.
  const from: (number | undefined)[] = list.map(() => undefined);
  let a = 0,
    b = 0;
  while (a < list.length && a < blocks.length && list[a].key === blocks[a].key)
    from[a] = a++;
  while (
    b < list.length - a &&
    b < blocks.length - a &&
    list[list.length - 1 - b].key === blocks[blocks.length - 1 - b].key
  ) {
    from[list.length - 1 - b] = blocks.length - 1 - b;
    b++;
  }
  const where = new Map<string, number[]>();
  for (let i = a; i < blocks.length - b; i++)
    where.set(blocks[i].key, [...(where.get(blocks[i].key) ?? []), i]);
  for (let i = a, last = -1; i < list.length - b; i++) {
    const found = where.get(list[i].key);
    if (!found) continue;
    from[i] = found.find((n) => n > last) ?? found[0];
    last = from[i]!;
  }

  // Text from the older format may only be reused if it still means the same.
  const slice = (i: number) => source.slice(blocks[i].start, blocks[i].end);
  const usable = blocks.map((block, i) => {
    if (format === session.format) return true;
    const text = slice(i);
    if (block.node.type === "rawBlock")
      return !/\{lt|:::|\{(?:br|<|\^)\}|lantalk-file:/.test(text);
    const read = readBlocks(text, format);
    return (
      !read.issues.length &&
      read.blocks.length === 1 &&
      read.blocks[0].key === block.key
    );
  });

  // Rows of edited tables that are still the same keep their line.
  const used = new Set(from);
  const rows = new Map<string, string>();
  blocks.forEach((block, i) => {
    if (used.has(i) || !usable[i] || block.node.type !== "table") return;
    const lines = lf(slice(i)).split("\n"),
      grid = normTable(block.node);
    if (lines.some((line) => /^\s/.test(line))) return;
    const extra = lines.length - grid.cells.length - 1;
    const style = styleLine(grid);
    if (extra && style) rows.set(style, lines[0]);
    rows.set(ruleLine(grid), lines[extra + 1]);
    grid.cells.forEach((row, r) =>
      rows.set(rowKey(row), lines[extra + (r ? r + 1 : 0)]),
    );
  });

  const write = (n: Doc, key: string, marker?: string) => {
    if (n.type === "rawBlock")
      throw new Refused("원문 보존 블록에 새 형식과 겹치는 표기가 있습니다");
    return writeTop(n, { format, refs: session.refs, marker, rows }, key);
  };
  const lineEnds = (s: string) => (nl === "\n" ? s : s.replaceAll("\n", nl));
  const signOf = (p?: Piece) =>
    p && isList(p.node) ? /^\s*\d*(.)/.exec(p.text)![1] : undefined;
  // Two neighbours must not run into each other across this gap.
  const joins = (x: string, gap: string, y: string) =>
    readBlocks(x + gap + y, format).blocks[1]?.start === x.length + gap.length;
  const gapAfter = (i: number) =>
    source.slice(blocks[i].end, blocks[i + 1]?.start ?? source.length);

  const pieces: Piece[] = [];
  list.forEach(({ node, key }, i) => {
    const origin = from[i],
      verbatim = origin !== undefined && usable[origin];
    const prev = pieces.at(-1);
    const next = list[i + 1];
    const taken = [
      signOf(prev),
      next && isList(next.node) && isList(node)
        ? (next.node.attrs?.bullet ?? next.node.attrs?.delimiter)
        : undefined,
    ].join("");
    let text = verbatim ? slice(origin) : lineEnds(write(node, key, taken));
    let gap = "";
    if (prev && verbatim && prev.from === origin - 1)
      gap = gapAfter(origin - 1);
    else if (prev) {
      const near =
        prev.from !== undefined
          ? gapAfter(prev.from)
          : origin
            ? gapAfter(origin - 1)
            : i < blocks.length
              ? gapAfter(i - 1)
              : "";
      const found = [near, nl + nl].find((g) => joins(prev.text, g, text));
      gap = found ?? nl + nl;
      // Two lists that now meet: one of them takes another marker.
      if (found === undefined) {
        if (node.type !== "rawBlock")
          text = lineEnds(write(node, key, signOf(prev)));
        else if (prev.node.type !== "rawBlock") {
          const own = /^\s*(?:\d+)?([-*+.)])/.exec(text)?.[1] ?? "";
          const signs = own + (signOf(pieces.at(-2)) ?? "");
          prev.text = lineEnds(write(prev.node, prev.key, signs));
          prev.from = undefined;
        }
        if (!joins(prev.text, gap, text))
          throw new Refused("이어진 두 블록을 나누어 저장할 수 없습니다");
      }
    }
    pieces.push({ gap, text, key, node, from: verbatim ? origin : undefined });
  });
  const head = /^\ufeff?(?:[ \t]*(?:\r\n|\n|\r))*/.exec(source)![0];
  const out =
    (blocks.length ? head : head.startsWith("\ufeff") ? "\ufeff" : "") +
    pieces.map((piece) => piece.gap + piece.text).join("") +
    (pieces.length && blocks.length ? gapAfter(blocks.length - 1) : "");

  // Last proof on the whole page: the same blocks, in order, and no issues.
  const read = readBlocks(out, format);
  const issues = [...read.issues];
  const good =
    read.blocks.length === pieces.length &&
    read.blocks.every(
      (block, i) =>
        out.slice(block.start, block.end) === pieces[i].text &&
        (block.key === pieces[i].key ||
          pieces[i].node.type === "rawBlock" ||
          looseKey(block.node) === looseKey(pieces[i].node)),
    );
  if (!good && !issues.length)
    issues.push({ line: 0, text: "저장 전 확인에서 내용이 달라졌습니다" });
  return { ok: !issues.length, source: out, format, issues };
}
