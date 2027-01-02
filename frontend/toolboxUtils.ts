// Pure logic of the offline mini toolbox. No DOM, no network, no dependencies:
// everything here also runs under `node --test`.

// ---- text diff (line based) ----------------------------------------------------

// Line numbers count from 1; 0 stands for "not on this side". `old` is the left
// text of a line that only counts as equal because something was ignored.
export type DiffLine = { op: " " | "+" | "-"; text: string; a: number; b: number; old?: string };
export type DiffOptions = { space?: boolean; letters?: boolean };
const textLines = (s: string) => (s === "" ? [] : s.split(/\r\n|\r|\n/));

export function diffLines(before: string, after: string, ignore: DiffOptions = {}): DiffLine[] {
  const A = textLines(before), B = textLines(after);
  if (A.length + B.length > 200_000)
    throw Error("줄 수가 너무 많습니다. 두 글을 합쳐 200,000줄 이하로 줄여 주세요.");
  // Equal lines get equal numbers, so that comparing them is cheap.
  const ids = new Map<string, number>();
  const number = (s: string) => {
    if (ignore.space) s = s.replace(/\s+/g, "");
    if (ignore.letters) s = s.toLowerCase();
    let id = ids.get(s);
    if (id === undefined) ids.set(s, (id = ids.size));
    return id;
  };
  const a = A.map(number), b = B.map(number);
  const same = new Int32Array(a.length).fill(-1);
  // Stretches that still have to be compared.
  const open: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (open.length) {
    let [a0, a1, b0, b1] = open.pop()!;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) same[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) same[--a1] = --b1;
    const n = a1 - a0, m = b1 - b0;
    if (!n || !m) continue;
    if (n * m <= 4_000_000) {
      const w = m + 1, table = new Uint32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--)
        for (let j = m - 1; j >= 0; j--)
          table[i * w + j] =
            a[a0 + i] === b[b0 + j]
              ? table[(i + 1) * w + j + 1] + 1
              : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
      for (let i = 0, j = 0; i < n && j < m; )
        if (a[a0 + i] === b[b0 + j]) same[a0 + i++] = b0 + j++;
        else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) i++;
        else j++;
      continue;
    }
    // Too large for a table: lines that occur once on both sides, in the same
    // order, divide it into smaller stretches.
    const seen = new Map<number, [number, number, number, number]>();
    for (let i = a0; i < a1; i++) {
      const s = seen.get(a[i]);
      if (s) s[0]++;
      else seen.set(a[i], [1, i, 0, 0]);
    }
    for (let j = b0; j < b1; j++) {
      const s = seen.get(b[j]);
      if (s) {
        s[2]++;
        s[3] = j;
      }
    }
    const pairs = [...seen.values()].filter((s) => s[0] === 1 && s[2] === 1).map((s) => [s[1], s[3]]);
    const tails: number[] = [], from: number[] = new Array(pairs.length).fill(-1);
    pairs.forEach(([, j], k) => {
      let lo = 0, hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pairs[tails[mid]][1] < j) lo = mid + 1;
        else hi = mid;
      }
      if (lo) from[k] = tails[lo - 1];
      tails[lo] = k;
    });
    if (!tails.length) continue;
    const chain: number[][] = [];
    for (let k = tails[tails.length - 1]; k >= 0; k = from[k]) chain.push(pairs[k]);
    chain.reverse();
    let pa = a0, pb = b0;
    for (const [i, j] of chain) {
      same[i] = j;
      open.push([pa, i, pb, j]);
      [pa, pb] = [i + 1, j + 1];
    }
    open.push([pa, a1, pb, b1]);
  }
  const out: DiffLine[] = [];
  let j = 0;
  for (let i = 0; i <= A.length; i++) {
    const to = i < A.length ? same[i] : B.length;
    if (to < 0) {
      out.push({ op: "-", text: A[i], a: i + 1, b: 0 });
      continue;
    }
    while (j < to) out.push({ op: "+", text: B[j], a: 0, b: ++j });
    if (i < A.length) {
      out.push({ op: " ", text: B[j], a: i + 1, b: j + 1, ...(A[i] !== B[j] ? { old: A[i] } : {}) });
      j++;
    }
  }
  return out;
}

// ---- JSON and XML ----------------------------------------------------------------

export const jsonFormat = (text: string, indent = 2) =>
  JSON.stringify(JSON.parse(text), null, indent);
export const jsonMinify = (text: string) => JSON.stringify(JSON.parse(text));

const tag = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/?[A-Za-z_][^>]*>|[^<]+/g;
// Throws when tags do not nest. Returns the tokens otherwise.
function xmlTokens(text: string): string[] {
  const tokens = text.match(tag) || [];
  const stack: string[] = [];
  let roots = 0;
  for (const t of tokens) {
    if (t[0] !== "<" || /^<(!|\?)/.test(t)) {
      if (!stack.length && t.trim() && t[0] !== "<")
        throw Error("루트 요소 밖에 텍스트가 있습니다.");
      continue;
    }
    const name = /^<\/?([^\s/>]+)/.exec(t)![1];
    if (t.startsWith("</")) {
      if (stack.pop() !== name)
        throw Error("닫는 태그가 맞지 않습니다: </" + name + ">");
    } else if (!t.endsWith("/>")) {
      if (!stack.length && ++roots > 1)
        throw Error("루트 요소가 둘 이상입니다.");
      stack.push(name);
    } else if (!stack.length && ++roots > 1)
      throw Error("루트 요소가 둘 이상입니다.");
  }
  if (stack.length) throw Error("닫히지 않은 태그: <" + stack.pop() + ">");
  if (!roots) throw Error("XML 요소가 없습니다.");
  return tokens;
}
export function xmlValidate(text: string) {
  xmlTokens(text);
}
export function xmlFormat(text: string, indent = 2): string {
  const tokens = xmlTokens(text.trim());
  const lines: string[] = [];
  let depth = 0;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t[0] !== "<") {
      if (t.trim()) lines.push(" ".repeat(depth * indent) + t.trim());
      continue;
    }
    if (t.startsWith("</")) depth = Math.max(0, depth - 1);
    // <a>text</a> stays on one line.
    const next = tokens[k + 1],
      after = tokens[k + 2];
    if (
      !t.startsWith("</") &&
      !t.endsWith("/>") &&
      !/^<(!|\?)/.test(t) &&
      next &&
      next[0] !== "<" &&
      after &&
      after.startsWith("</")
    ) {
      lines.push(" ".repeat(depth * indent) + t + next.trim() + after);
      k += 2;
      continue;
    }
    lines.push(" ".repeat(depth * indent) + t);
    if (!t.startsWith("</") && !t.endsWith("/>") && !/^<(!|\?)/.test(t))
      depth++;
  }
  return lines.join("\n");
}
export function xmlMinify(text: string): string {
  return xmlTokens(text.trim())
    .map((t) => (t[0] === "<" ? t : t.trim()))
    .filter(Boolean)
    .join("");
}

// ---- encoding and hashing ----------------------------------------------------------

export function base64Encode(text: string): string {
  let raw = "";
  for (const b of new TextEncoder().encode(text)) raw += String.fromCharCode(b);
  return btoa(raw);
}
export function base64Decode(text: string): string {
  const raw = atob(text.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
export const urlEncode = (text: string) => encodeURIComponent(text);
export const urlDecode = (text: string) => decodeURIComponent(text);
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---- regular expressions -------------------------------------------------------------

export type RegexMatch = { index: number; text: string; groups: string[] };
export type RegexResult = { matches: RegexMatch[]; truncated: boolean };
// The pattern runs on the UI thread, so size is bounded instead of timed.
export function runRegex(
  pattern: string,
  flags: string,
  text: string,
  limit = 200,
): RegexResult {
  if (!pattern) return { matches: [], truncated: false };
  if (pattern.length > 300) throw Error("패턴은 300자 이하여야 합니다.");
  if (text.length > 50000) throw Error("대상 텍스트는 50,000자 이하여야 합니다.");
  const clean = [...new Set(flags.replace(/[gy]/g, ""))].join("");
  const re = new RegExp(pattern, clean + "g");
  const matches: RegexMatch[] = [];
  let truncated = false;
  for (const m of text.matchAll(re)) {
    if (matches.length >= limit) {
      truncated = true;
      break;
    }
    matches.push({
      index: m.index ?? 0,
      text: m[0],
      groups: m.slice(1).map((g) => g ?? ""),
    });
  }
  return { matches, truncated };
}

// ---- counting -------------------------------------------------------------------------

export function countText(text: string) {
  return {
    chars: [...text].length,
    noSpace: [...text.replace(/\s/g, "")].length,
    bytes: new TextEncoder().encode(text).length,
    lines: text === "" ? 0 : text.split(/\r?\n/).length,
    words: (text.trim().match(/\S+/g) || []).length,
  };
}

// ---- QR code (ISO/IEC 18004, byte mode, error correction M, versions 1-10) -----------

// [blocks of the short size, short size, blocks of the long size (short + 1)]
const BLOCKS: [number, number, number][] = [
  [0, 0, 0],
  [1, 16, 0],
  [1, 28, 0],
  [1, 44, 0],
  [2, 32, 0],
  [2, 43, 0],
  [4, 27, 0],
  [4, 31, 0],
  [2, 38, 2],
  [3, 36, 2],
  [4, 43, 1],
];
const EC_CODEWORDS = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const ALIGN = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];
export const QR_MAX_BYTES = 213;
export const qrDataCodewords = (v: number) =>
  BLOCKS[v][0] * BLOCKS[v][1] + BLOCKS[v][2] * (BLOCKS[v][1] + 1);
export const qrTotalCodewords = (v: number) =>
  qrDataCodewords(v) + EC_CODEWORDS[v] * (BLOCKS[v][0] + BLOCKS[v][2]);

const EXP = new Uint8Array(512),
  LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a: number, b: number) =>
  a && b ? EXP[LOG[a] + LOG[b]] : 0;

function generator(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= mul(g[j], EXP[i]);
    }
    g = next;
  }
  return g; // highest degree first, monic
}
export function reedSolomon(data: number[], degree: number): number[] {
  const g = generator(degree);
  const rem = new Array(degree).fill(0);
  for (const d of data) {
    const factor = d ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= mul(g[i + 1], factor);
  }
  return rem;
}

export function qrVersionFor(length: number): number {
  for (let v = 1; v <= 10; v++) {
    const bits = 4 + (v < 10 ? 8 : 16) + length * 8;
    if (bits <= qrDataCodewords(v) * 8) return v;
  }
  throw Error("QR로 만들기에는 너무 깁니다 (최대 " + QR_MAX_BYTES + "바이트).");
}

export function qrCodewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const capacity = qrDataCodewords(version) * 8;
  put(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < qrDataCodewords(version); pad ^= 0xec ^ 0x11)
    data.push(pad);
  const [n1, size, n2] = BLOCKS[version];
  const ec = EC_CODEWORDS[version];
  const blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  for (let k = 0; k < n1 + n2; k++) {
    const length = size + (k >= n1 ? 1 : 0);
    const part = data.slice(at, at + length);
    at += length;
    blocks.push({ data: part, ec: reedSolomon(part, ec) });
  }
  const out: number[] = [];
  for (let i = 0; i < size + 1; i++)
    for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.ec[i]);
  return out;
}

const bit = (value: number, i: number) => ((value >>> i) & 1) === 1;
const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

export function qrFormatBits(mask: number): number {
  const data = (0b00 << 3) | mask; // error correction level M
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) if (bit(rem, i)) rem ^= 0x537 << (i - 10);
  return ((data << 10) | rem) ^ 0x5412;
}

type Grid = { size: number; dark: boolean[][]; fixed: boolean[][] };
function frame(version: number): Grid {
  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (c: number, r: number, v: boolean) => {
    dark[r][c] = v;
    fixed[r][c] = true;
  };
  for (let i = 0; i < size; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx,
          y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
      }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  const spots = ALIGN[version];
  for (const cy of spots)
    for (const cx of spots) {
      if (
        (cx === 6 && cy === 6) ||
        (cx === 6 && cy === spots[spots.length - 1]) ||
        (cx === spots[spots.length - 1] && cy === 6)
      )
        continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++)
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  drawFormat(0, set, size);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3),
        b = Math.floor(i / 3);
      set(a, b, bit(bits, i));
      set(b, a, bit(bits, i));
    }
  }
  return { size, dark, fixed };
}
function drawFormat(
  mask: number,
  set: (c: number, r: number, v: boolean) => void,
  size: number,
) {
  const bits = qrFormatBits(mask);
  for (let i = 0; i <= 5; i++) set(8, i, bit(bits, i));
  set(8, 7, bit(bits, 6));
  set(8, 8, bit(bits, 7));
  set(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(bits, i));
  set(8, size - 8, true);
}

function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const lineScore = (get: (i: number) => boolean) => {
    let run = 1,
      s = 0;
    for (let i = 1; i < n; i++) {
      if (get(i) === get(i - 1)) run++;
      else {
        if (run >= 5) s += run - 2;
        run = 1;
      }
    }
    if (run >= 5) s += run - 2;
    return s;
  };
  for (let k = 0; k < n; k++) {
    score += lineScore((i) => m[k][i]) + lineScore((i) => m[i][k]);
  }
  for (let r = 0; r < n - 1; r++)
    for (let c = 0; c < n - 1; c++)
      if (
        m[r][c] === m[r][c + 1] &&
        m[r][c] === m[r + 1][c] &&
        m[r][c] === m[r + 1][c + 1]
      )
        score += 3;
  const pattern = [true, false, true, true, true, false, true];
  const hit = (get: (i: number) => boolean, at: number) => {
    for (let i = 0; i < 7; i++) if (get(at + i) !== pattern[i]) return false;
    const light = (a: number, b: number) => {
      for (let i = a; i < b; i++) if (i >= 0 && i < n && get(i)) return false;
      return true;
    };
    return light(at - 4, at) || light(at + 7, at + 11);
  };
  for (let k = 0; k < n; k++)
    for (let at = 0; at + 7 <= n; at++) {
      if (hit((i) => m[k][i], at)) score += 40;
      if (hit((i) => m[i][k], at)) score += 40;
    }
  let on = 0;
  for (const row of m) for (const v of row) if (v) on++;
  score += Math.floor(Math.abs((on * 20) / (n * n) - 10)) * 10;
  return score;
}

export type Qr = { version: number; size: number; mask: number; modules: boolean[][] };

export function qrEncode(text: string): Qr {
  const bytes = new TextEncoder().encode(text);
  if (!bytes.length) throw Error("내용을 입력하세요.");
  const version = qrVersionFor(bytes.length);
  const words = qrCodewords(bytes, version);
  const grid = frame(version);
  const { size, dark, fixed } = grid;
  // Zigzag placement of the data bits.
  const data: boolean[][] = Array.from({ length: size }, () =>
    new Array(size).fill(false),
  );
  let k = 0;
  const total = words.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++)
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const up = ((right + 1) & 2) === 0;
        const r = up ? size - 1 - v : v;
        if (!fixed[r][c] && k < total) {
          data[r][c] = bit(words[k >>> 3], 7 - (k & 7));
          k++;
        }
      }
  }
  let best: boolean[][] | undefined,
    bestMask = 0,
    bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = dark.map((row, r) =>
      row.map((v, c) => (fixed[r][c] ? v : data[r][c] !== MASKS[mask](r, c))),
    );
    const set = (c: number, r: number, v: boolean) => {
      m[r][c] = v;
    };
    drawFormat(mask, set, size);
    const s = penalty(m);
    if (s < bestScore) {
      bestScore = s;
      best = m;
      bestMask = mask;
    }
  }
  return { version, size, mask: bestMask, modules: best! };
}

// The reverse direction, used by the tests: unmask and read the codewords back.
export function qrReadBytes(qr: Qr): Uint8Array {
  const { version, size, mask, modules } = qr;
  const { fixed } = frame(version);
  const words: number[] = [];
  let acc = 0,
    n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++)
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const up = ((right + 1) & 2) === 0;
        const r = up ? size - 1 - v : v;
        if (!fixed[r][c] && words.length < qrTotalCodewords(version)) {
          const b = modules[r][c] !== MASKS[mask](r, c);
          acc = (acc << 1) | (b ? 1 : 0);
          if (++n === 8) {
            words.push(acc);
            acc = n = 0;
          }
        }
      }
  }
  const [n1, short, n2] = BLOCKS[version];
  const ec = EC_CODEWORDS[version];
  const count = n1 + n2;
  const blocks: { data: number[]; ec: number[] }[] = Array.from(
    { length: count },
    () => ({ data: [], ec: [] }),
  );
  let at = 0;
  for (let i = 0; i < short + 1; i++)
    for (let b = 0; b < count; b++)
      if (i < short + (b >= n1 ? 1 : 0)) blocks[b].data.push(words[at++]);
  for (let i = 0; i < ec; i++) for (let b = 0; b < count; b++) blocks[b].ec.push(words[at++]);
  for (const b of blocks) {
    const expect = reedSolomon(b.data, ec);
    if (expect.some((x, i) => x !== b.ec[i]))
      throw Error("오류 정정 코드가 맞지 않습니다.");
  }
  const flat = blocks.flatMap((b) => b.data);
  let p = 0;
  const take = (len: number) => {
    let v = 0;
    for (let i = 0; i < len; i++, p++)
      v = (v << 1) | ((flat[p >>> 3] >>> (7 - (p & 7))) & 1);
    return v;
  };
  if (take(4) !== 0b0100) throw Error("바이트 모드가 아닙니다.");
  const length = take(version < 10 ? 8 : 16);
  return Uint8Array.from({ length }, () => take(8));
}
