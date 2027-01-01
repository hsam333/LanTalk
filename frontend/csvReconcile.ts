// Comparing two CSV tables by key. Everything happens on the bytes given here:
// no network, no storage and no dependency, so that the same code runs in a
// worker, in the page and under node --test. Every cell stays a string.

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 100000;
export const MAX_COLS = 300;
export const PAGE = 100;

export type Encoding = "auto" | "utf-8" | "euc-kr";
export type Slot = "a" | "b";
export type Pair = [a: number, b: number];
export type Kind = "changed" | "onlyA" | "onlyB" | "duplicate" | "same";
export const kinds: Record<Kind, string> = {
  changed: "변경됨",
  onlyA: "기준에만 있음",
  onlyB: "비교에만 있음",
  duplicate: "중복 키",
  same: "일치",
};
export type TableInfo = {
  name: string;
  encoding: string;
  delimiter: string;
  rows: number;
  header: string[];
  // The first data row, to recognise a column (and a wrong encoding) by.
  sample: string[];
  // Rows whose number of cells differs from the header's.
  ragged: number;
  // Characters the chosen encoding could not read.
  broken: number;
};
export type Options = {
  // Columns of A and B that stand for each other; new rows are filled by these.
  links: Pair[];
  keys: Pair[];
  compare: Pair[];
  trim: boolean;
  ignoreCase: boolean;
};
export type Summary = Record<Kind, number> & {
  rowsA: number;
  rowsB: number;
  keys: string[];
  columns: string[];
  // How many changed rows differ in each compared column.
  columnChanges: number[];
};
export type ResultRow = {
  kind: Kind;
  key: string[];
  // Row numbers in the files, the header being row 1.
  linesA: number[];
  linesB: number[];
  // Compared values; missing on the side that has no single row for the key.
  a?: string[];
  b?: string[];
  diff: number[];
};
export type PageResult = { rows: ResultRow[]; total: number; page: number };

type Table = TableInfo & { title: string[]; cells: string[][]; lines: number[] };
type Match = { kind: Kind; a: number[]; b: number[]; diff: number[] };

const delimiterNames: Record<string, string> = {
  ",": "쉼표(,)",
  "\t": "탭",
  ";": "세미콜론(;)",
};
const mib = MAX_BYTES / 1024 / 1024;
export const tooLarge = `파일이 너무 큽니다. 한 파일은 ${mib}MB까지 비교할 수 있습니다.`;

export function decode(bytes: Uint8Array, encoding: Encoding = "auto") {
  if (bytes.length > MAX_BYTES) throw Error(tooLarge);
  const read = (label: string, fatal: boolean) =>
    new TextDecoder(label, { fatal }).decode(bytes);
  const count = (text: string) => text.split("\ufffd").length - 1;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (encoding !== "auto") {
    const text = read(encoding, false);
    return {
      text,
      encoding: encoding === "euc-kr" ? "EUC-KR" : bom ? "UTF-8 (BOM)" : "UTF-8",
      broken: count(text),
    };
  }
  // Excel's "유니코드 텍스트" always begins with one of these two marks.
  for (const [label, x, y] of [
    ["utf-16le", 0xff, 0xfe],
    ["utf-16be", 0xfe, 0xff],
  ] as const)
    if (bytes[0] === x && bytes[1] === y) {
      const text = read(label, false);
      return { text, encoding: "UTF-16", broken: count(text) };
    }
  for (const [label, name] of [
    ["utf-8", bom ? "UTF-8 (BOM)" : "UTF-8"],
    ["euc-kr", "EUC-KR"],
  ])
    try {
      return { text: read(label, true), encoding: name, broken: 0 };
    } catch {}
  throw Error(
    "글자 인코딩을 알 수 없습니다. UTF-8 또는 EUC-KR로 저장한 파일인지 확인하세요.",
  );
}

// RFC 4180 with any single-character delimiter and any line ending. Lines that
// are blank are skipped but still counted, as a spreadsheet numbers them.
export function parse(text: string, delimiter: string, limit = Infinity) {
  const cells: string[][] = [],
    lines: number[] = [];
  let row: string[] = [],
    at = text.charCodeAt(0) === 0xfeff ? 1 : 0,
    line = 1;
  const size = text.length;
  while (at < size && cells.length < limit) {
    let value: string,
      quoted = false;
    if (text[at] === '"') {
      quoted = true;
      value = "";
      const from = line;
      for (let start = at + 1; ; ) {
        const end = text.indexOf('"', start);
        if (end < 0)
          throw Error(`${from}행에서 시작한 큰따옴표가 닫히지 않았습니다.`);
        value += text.slice(start, end);
        if (text[end + 1] === '"') {
          value += '"';
          start = end + 2;
          continue;
        }
        at = end + 1;
        break;
      }
    } else value = "";
    // Up to the next separator; text after a closing quote is kept as it is.
    let end = at;
    while (end < size) {
      const c = text[end];
      if (c === delimiter || c === "\n" || c === "\r") break;
      end++;
    }
    value += text.slice(at, end);
    row.push(value);
    at = end;
    if (text[at] === delimiter) {
      at++;
      // A delimiter at the very end still opens one more, empty, cell.
      if (at < size) continue;
      row.push("");
    } else if (at < size) at += text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1;
    if (row.length > 1 || row[0] !== "" || quoted) {
      cells.push(row);
      lines.push(line);
    }
    row = [];
    line++;
  }
  return { cells, lines };
}

// The delimiter that gives the first rows the same number of cells, and the
// most of them.
export function guessDelimiter(text: string) {
  let best = ",",
    score = 0;
  for (const d of [",", "\t", ";"]) {
    let rows: string[][];
    try {
      rows = parse(text, d, 20).cells;
    } catch {
      continue;
    }
    const width = rows[0]?.length ?? 0;
    if (width < 2) continue;
    const even = rows.filter((r) => r.length === width).length / rows.length;
    if (even * 1000 + width > score) {
      score = even * 1000 + width;
      best = d;
    }
  }
  return best;
}

function table(name: string, text: string, encoding: string, broken: number): Table {
  const delimiter = guessDelimiter(text);
  const { cells, lines } = parse(text, delimiter, MAX_ROWS + 2);
  if (!cells.length) throw Error("내용이 없는 파일입니다.");
  if (cells.length > MAX_ROWS + 1)
    throw Error(
      `행이 너무 많습니다. 한 파일은 ${MAX_ROWS.toLocaleString("ko-KR")}행까지 비교할 수 있습니다.`,
    );
  const title = cells.shift()!;
  lines.shift();
  if (!cells.length) throw Error("제목 행만 있고 데이터가 없습니다.");
  const own = title.length;
  let ragged = 0,
    width = own;
  for (const r of cells) {
    if (r.length !== own) ragged++;
    if (r.length > width) width = r.length;
  }
  if (width > MAX_COLS)
    throw Error(`열이 너무 많습니다. 한 파일은 ${MAX_COLS}열까지 비교할 수 있습니다.`);
  while (title.length < width) title.push("");
  for (const r of cells) while (r.length < width) r.push("");
  // Shown names are never blank and never the same twice.
  const seen = new Map<string, number>();
  const header = title.map((t, i) => {
    const plain = t.trim() || `(${i + 1}번째 열)`;
    const n = (seen.get(plain) ?? 0) + 1;
    seen.set(plain, n);
    return n > 1 ? `${plain} (${n})` : plain;
  });
  return {
    name,
    encoding,
    delimiter: delimiterNames[delimiter],
    rows: cells.length,
    header,
    sample: cells[0].map((v) => v.slice(0, 60)),
    ragged,
    broken,
    title,
    cells,
    lines,
  };
}
const info = ({ title, cells, lines, ...rest }: Table): TableInfo => rest;

const normal = (v: string, o: Options) => {
  if (o.trim) v = v.trim();
  return o.ignoreCase ? v.toLowerCase() : v;
};
// Lengths keep ("ab", "c") and ("a", "bc") apart.
const keyOf = (row: string[], at: number[], o: Options) => {
  let key = "";
  for (const i of at) {
    const v = normal(row[i], o);
    key += v.length + ":" + v;
  }
  return key;
};

function match(a: Table, b: Table, o: Options): Match[] {
  const index = (t: Table, at: number[]) => {
    const map = new Map<string, number[]>();
    t.cells.forEach((row, i) => {
      const key = keyOf(row, at, o);
      const list = map.get(key);
      if (list) list.push(i);
      else map.set(key, [i]);
    });
    return map;
  };
  const left = index(a, o.keys.map((k) => k[0])),
    right = index(b, o.keys.map((k) => k[1]));
  const out: Match[] = [];
  for (const [key, rows] of left) {
    const other = right.get(key) ?? [];
    if (rows.length > 1 || other.length > 1)
      out.push({ kind: "duplicate", a: rows, b: other, diff: [] });
    else if (!other.length) out.push({ kind: "onlyA", a: rows, b: [], diff: [] });
    else {
      const x = a.cells[rows[0]],
        y = b.cells[other[0]],
        diff: number[] = [];
      o.compare.forEach(([i, j], n) => {
        if (x[i] !== y[j] && normal(x[i], o) !== normal(y[j], o)) diff.push(n);
      });
      out.push({ kind: diff.length ? "changed" : "same", a: rows, b: other, diff });
    }
  }
  for (const [key, rows] of right)
    if (!left.has(key))
      out.push({
        kind: rows.length > 1 ? "duplicate" : "onlyB",
        a: [],
        b: rows,
        diff: [],
      });
  return out;
}

const cell = (v: string) =>
  /[",\r\n]|^\s|\s$/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v;
export const toCsv = (rows: string[][]) =>
  new TextEncoder().encode(
    "\ufeff" + rows.map((r) => r.map(cell).join(",") + "\r\n").join(""),
  );

// Holds both tables and the last result. All of its methods take and return
// plain data, because in the app they are called through a worker.
export class Engine {
  private raw: Partial<Record<Slot, { name: string; data: Uint8Array | string }>> = {};
  private tables: Partial<Record<Slot, Table>> = {};
  private options?: Options;
  private result: Match[] = [];

  load(slot: Slot, name: string, data: Uint8Array | string, encoding: Encoding = "auto") {
    const { text, encoding: label, broken } =
      typeof data === "string"
        ? { text: data, encoding: "붙여넣기", broken: 0 }
        : decode(data, encoding);
    if (text.length > MAX_BYTES) throw Error(tooLarge);
    const next = table(name, text, label, broken);
    this.raw[slot] = { name, data };
    this.tables[slot] = next;
    this.forget();
    return info(next);
  }
  // The same file again, read in another encoding.
  reread(slot: Slot, encoding: Encoding) {
    const was = this.raw[slot];
    if (!was) throw Error("파일을 먼저 선택하세요.");
    return this.load(slot, was.name, was.data, encoding);
  }
  clear(slot: Slot) {
    delete this.raw[slot];
    delete this.tables[slot];
    this.forget();
  }
  private forget() {
    this.options = undefined;
    this.result = [];
  }
  private both() {
    const { a, b } = this.tables;
    if (!a || !b) throw Error("기준 파일과 비교 파일을 모두 선택하세요.");
    return { a, b };
  }

  // Columns with the same name, and the one of them most likely to be the key:
  // it tells almost every row of A apart. A name such as 사번 or 코드 counts for
  // more than being perfectly unique, since repeated keys are worth finding.
  suggest() {
    const { a, b } = this.both();
    const links: Pair[] = [];
    a.header.forEach((h, i) => {
      const j = b.header.indexOf(h);
      if (j >= 0) links.push([i, j]);
    });
    let key = -1,
      best = -1;
    for (const [i] of links) {
      const seen = new Set<string>();
      for (const r of a.cells) if (r[i].trim()) seen.add(r[i]);
      const score =
        seen.size / a.rows + (/번호|사번|코드|아이디|\b(id|key|no|code)\b|_id$/i.test(a.header[i]) ? 0.2 : 0);
      if (score > best) {
        best = score;
        key = i;
      }
    }
    return { links, key };
  }

  compare(o: Options): Summary {
    const { a, b } = this.both();
    if (!o.keys.length) throw Error("키로 사용할 열을 하나 이상 선택하세요.");
    this.options = o;
    this.result = match(a, b, o);
    const sum: Summary = {
      changed: 0,
      onlyA: 0,
      onlyB: 0,
      duplicate: 0,
      same: 0,
      rowsA: a.rows,
      rowsB: b.rows,
      keys: o.keys.map(([i]) => a.header[i]),
      columns: o.compare.map(([i]) => a.header[i]),
      columnChanges: o.compare.map(() => 0),
    };
    for (const m of this.result) {
      sum[m.kind]++;
      for (const n of m.diff) sum.columnChanges[n]++;
    }
    return sum;
  }

  private row(m: Match): ResultRow {
    const { a, b } = this.both(),
      o = this.options!;
    const single = m.kind !== "duplicate";
    const x = single && m.a.length ? a.cells[m.a[0]] : undefined,
      y = single && m.b.length ? b.cells[m.b[0]] : undefined;
    return {
      kind: m.kind,
      key: m.a.length
        ? o.keys.map(([i]) => a.cells[m.a[0]][i])
        : o.keys.map(([, j]) => b.cells[m.b[0]][j]),
      linesA: m.a.map((i) => a.lines[i]),
      linesB: m.b.map((i) => b.lines[i]),
      a: x && o.compare.map(([i]) => x[i]),
      b: y && o.compare.map(([, j]) => y[j]),
      diff: m.diff,
    };
  }
  page(kind: Kind | "all", query: string, page: number): PageResult {
    if (!this.options) return { rows: [], total: 0, page: 0 };
    const { a, b } = this.both(),
      { keys, compare } = this.options;
    const left = [...keys, ...compare].map((p) => p[0]),
      right = [...keys, ...compare].map((p) => p[1]);
    const find = query.trim().toLowerCase();
    const has = (row: string[], at: number[]) =>
      at.some((i) => row[i].toLowerCase().includes(find));
    const found = this.result.filter(
      (m) =>
        (kind === "all" || m.kind === kind) &&
        (!find ||
          m.a.some((i) => has(a.cells[i], left)) ||
          m.b.some((i) => has(b.cells[i], right))),
    );
    const last = Math.max(0, Math.ceil(found.length / PAGE) - 1);
    const at = Math.min(Math.max(0, page), last);
    return {
      rows: found.slice(at * PAGE, (at + 1) * PAGE).map((m) => this.row(m)),
      total: found.length,
      page: at,
    };
  }

  // Everything but the rows that agree. A repeated key gives each of its rows,
  // so that nothing has to be looked up in the files again.
  exportDiff() {
    const { a, b } = this.both(),
      o = this.options;
    if (!o) throw Error("비교를 먼저 실행하세요.");
    const names = o.compare.map(([i]) => a.header[i]);
    const rows: string[][] = [
      [
        "상태",
        ...o.keys.map(([i]) => a.header[i]),
        "변경 컬럼",
        ...names.flatMap((n) => [n + " (기준)", n + " (비교)"]),
        "기준 행",
        "비교 행",
      ],
    ];
    const line = (m: Match, i?: number, j?: number) => {
      const x = i === undefined ? undefined : a.cells[i],
        y = j === undefined ? undefined : b.cells[j];
      rows.push([
        kinds[m.kind],
        ...o.keys.map(([p, q]) => (x ? x[p] : y![q])),
        m.diff.map((n) => names[n]).join(", "),
        ...o.compare.flatMap(([p, q]) => [x ? x[p] : "", y ? y[q] : ""]),
        i === undefined ? "" : String(a.lines[i]),
        j === undefined ? "" : String(b.lines[j]),
      ]);
    };
    for (const m of this.result) {
      if (m.kind === "same") continue;
      if (m.kind === "duplicate") {
        for (const i of m.a) line(m, i);
        for (const j of m.b) line(m, undefined, j);
      } else line(m, m.a[0], m.b[0]);
    }
    return toCsv(rows);
  }

  // A's table with B's values where they differ. Rows only in A stay, rows only
  // in B are added on request, and repeated keys are left exactly as they are.
  exportMerged(added: boolean) {
    const { a, b } = this.both(),
      o = this.options;
    if (!o) throw Error("비교를 먼저 실행하세요.");
    const rows = [a.title, ...a.cells];
    const counts = { updated: 0, added: 0, duplicates: 0 };
    for (const m of this.result) {
      if (m.kind === "changed") {
        const next = [...a.cells[m.a[0]]];
        for (const n of m.diff) {
          const [i, j] = o.compare[n];
          next[i] = b.cells[m.b[0]][j];
        }
        rows[m.a[0] + 1] = next;
        counts.updated++;
      } else if (m.kind === "onlyB" && added) {
        const next = a.title.map(() => "");
        for (const [i, j] of [...o.links, ...o.compare, ...o.keys])
          next[i] = b.cells[m.b[0]][j];
        rows.push(next);
        counts.added++;
      } else if (m.kind === "duplicate") counts.duplicates++;
    }
    return { data: toCsv(rows), ...counts };
  }
}
