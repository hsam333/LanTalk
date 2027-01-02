import React, {
  memo,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  ChevronDown,
  ChevronUp,
  Download,
  FileUp,
  Pause,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import {
  decodeText,
  detectLanguage,
  diffWords,
  highlight,
  highlightPattern,
  pairLines,
  type LangChoice,
  type LangId,
  type Line,
  type Range,
} from "./codeHighlight";
import { CodeLine, CodeText, LangPicker } from "./codeView";
import { Segments, walkChoices } from "./ui";
import { CopyButton } from "./phase4";
import { alertSound, usePrefs } from "./settings";
import {
  onToolboxNav,
  ToolWinBar,
  useSync,
  utilityTools,
  type UtilityTool,
} from "./popup";
import { ToolHelp } from "./toolHelp";
import "./workspace.css";
import "./phase4.css";
import {
  QR_MAX_BYTES,
  base64Decode,
  base64Encode,
  countText,
  diffLines,
  jsonFormat,
  jsonMinify,
  qrEncode,
  runRegex,
  sha256Hex,
  urlDecode,
  urlEncode,
  xmlFormat,
  xmlMinify,
  xmlValidate,
  type DiffLine,
} from "./toolboxUtils";

// Seven small tools that work with no network at all. Everything runs on the
// text typed here; nothing is stored or sent.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Area({
  label,
  value,
  set,
  rows = 6,
  readOnly,
}: {
  label: string;
  value: string;
  set?: (v: string) => void;
  rows?: number;
  readOnly?: boolean;
}) {
  return (
    <label>
      {label}
      <textarea
        rows={rows}
        value={value}
        readOnly={readOnly}
        spellCheck={false}
        onChange={(e) => set?.(e.target.value)}
      />
    </label>
  );
}

// One of the two texts: typed, pasted, or from a file. A file also says by its
// name which language it is in.
type Slot = { text: string; name: string; encoding: string };
const MAX_FILE = 2 * 1024 * 1024;
function DiffSlot({
  label,
  slot,
  set,
}: {
  label: string;
  slot: Slot;
  set: (s: Slot) => void;
}) {
  const [over, hover] = useState(false),
    [err, fail] = useState("");
  const input = useRef<HTMLInputElement>(null);
  async function load(file?: File) {
    if (!file) return;
    try {
      if (file.size > MAX_FILE) throw Error("2MB 이하 파일만 비교할 수 있습니다.");
      const { text, encoding } = decodeText(new Uint8Array(await file.arrayBuffer()));
      set({ text, encoding, name: file.name });
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }
  return (
    <section
      className="toolSlot"
      aria-label={label + " 입력"}
      data-over={over || undefined}
      onDragEnter={(e) => e.dataTransfer.types.includes("Files") && hover(true)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) hover(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        // Read right here; the window's own handler would upload it.
        e.preventDefault();
        e.stopPropagation();
        hover(false);
        void load(e.dataTransfer.files[0]);
      }}
    >
      <header>
        <b>{label}</b>
        {err ? (
          <small role="alert" title={err}>
            {err}
          </small>
        ) : (
          <small title={slot.name}>{slot.name && slot.name + " · " + slot.encoding}</small>
        )}
        <button
          type="button"
          aria-label={label + " 파일 열기"}
          title="파일 열기 (끌어 놓아도 됩니다)"
          onClick={() => input.current?.click()}
        >
          <FileUp /> 파일
        </button>
        {(slot.text || slot.name) && (
          <button
            type="button"
            aria-label={label + " 지우기"}
            title="지우기"
            onClick={() => {
              set(blank);
              fail("");
            }}
          >
            <X />
          </button>
        )}
        <input
          ref={input}
          hidden
          type="file"
          aria-label={label + " 파일 선택"}
          onChange={(e) => {
            void load(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </header>
      <textarea
        aria-label={label}
        value={slot.text}
        spellCheck={false}
        wrap="off"
        onChange={(e) => set({ ...slot, text: e.target.value })}
      />
    </section>
  );
}
const blank: Slot = { text: "", name: "", encoding: "" };

// What is drawn: a line that is on both sides, a changed line with the words
// that changed, or a fold of unchanged lines.
type Side = { no: number; line: Line; ranges?: Range[] };
type Item =
  | { kind: "row"; op: " " | "+" | "-"; a?: Side; b?: Side; block: number }
  | { kind: "gap"; at: number; size: number };
const AROUND = 3, PAGE = 2000;

function diffItems(
  rows: DiffLine[], left: Line[], right: Line[], split: boolean, only: boolean, opened: Set<number>,
): { items: Item[]; starts: number[] } {
  const items: Item[] = [], starts: number[] = [];
  const a = (r: DiffLine, ranges?: Range[]): Side => ({ no: r.a, line: left[r.a - 1] ?? [], ranges });
  const b = (r: DiffLine, ranges?: Range[]): Side => ({ no: r.b, line: right[r.b - 1] ?? [], ranges });
  for (let i = 0; i < rows.length; ) {
    let end = i;
    while (end < rows.length && rows[end].op === " ") end++;
    if (end > i) {
      const from = i ? i + AROUND : i, to = end < rows.length ? end - AROUND : end;
      const fold = only && to - from > 1 && !opened.has(i);
      for (let k = i; k < end; k++) {
        if (fold && k === from) {
          items.push({ kind: "gap", at: i, size: to - from });
          k = to - 1;
          continue;
        }
        items.push({ kind: "row", op: " ", a: a(rows[k]), b: b(rows[k]), block: -1 });
      }
      i = end;
      continue;
    }
    while (end < rows.length && rows[end].op !== " ") end++;
    const dels = rows.slice(i, end).filter((r) => r.op === "-"), adds = rows.slice(i, end).filter((r) => r.op === "+");
    const block = starts.length;
    starts.push(items.length);
    const pairs = pairLines(dels.map((r) => r.text), adds.map((r) => r.text));
    const inDel = new Map<number, Range[]>(), inAdd = new Map<number, Range[]>();
    for (const [x, y] of pairs) {
      const d = diffWords(dels[x].text, adds[y].text);
      if (!d) continue;
      inDel.set(x, d.before);
      inAdd.set(y, d.after);
    }
    if (!split) {
      dels.forEach((r, k) => items.push({ kind: "row", op: "-", a: a(r, inDel.get(k)), block }));
      adds.forEach((r, k) => items.push({ kind: "row", op: "+", b: b(r, inAdd.get(k)), block }));
    } else {
      // Lines that belong together stand side by side, the others fill up.
      let x = 0, y = 0;
      for (const [px, py] of [...pairs, [dels.length, adds.length]]) {
        while (x < px || y < py)
          items.push({
            kind: "row", op: "-", block,
            a: x < px ? a(dels[x], inDel.get(x++)) : undefined,
            b: y < py ? b(adds[y], inAdd.get(y++)) : undefined,
          });
        if (px < dels.length)
          items.push({ kind: "row", op: "-", block, a: a(dels[x], inDel.get(x++)), b: b(adds[y], inAdd.get(y++)) });
      }
    }
    i = end;
  }
  return { items, starts };
}
const DiffRow = memo(function DiffRow({ item, split, here }: { item: Item & { kind: "row" }; split: boolean; here: boolean }) {
  const cell = (s?: Side) => <span>{s && <CodeLine line={s.line} ranges={s.ranges} />}</span>;
  if (!split)
    return (
      <div className="diffRow" data-op={item.op} data-here={here || undefined}>
        <i>{item.a?.no}</i>
        <i>{item.b?.no}</i>
        <b aria-label={{ " ": "", "+": "추가", "-": "삭제" }[item.op]}>{{ " ": " ", "+": "+", "-": "−" }[item.op]}</b>
        {cell(item.op === "-" ? item.a : item.b)}
      </div>
    );
  const same = item.op === " ";
  return (
    <div className="diffRow" data-here={here || undefined}>
      <i>{item.a?.no}</i>
      <span data-op={same ? undefined : item.a ? "-" : "0"}>
        {item.a && <CodeLine line={item.a.line} ranges={item.a.ranges} />}
      </span>
      <i>{item.b?.no}</i>
      <span data-op={same ? undefined : item.b ? "+" : "0"}>
        {item.b && <CodeLine line={item.b.line} ranges={item.b.ranges} />}
      </span>
    </div>
  );
});

function Diff() {
  const [a, setA] = useState(blank),
    [b, setB] = useState(blank),
    [view, setView] = useState("unified"),
    [choice, choose] = useState<LangChoice>("auto"),
    [space, setSpace] = useState(false),
    [letters, setLetters] = useState(false),
    [only, setOnly] = useState(false),
    [opened, open] = useState<Set<number>>(new Set()),
    [room, more] = useState(PAGE),
    [at, go] = useState(-1);
  const pane = useRef<HTMLDivElement>(null);
  // Typing stays quick: the comparison follows when there is time.
  const left = useDeferredValue(a), right = useDeferredValue(b);
  const result = useMemo(() => {
    try {
      return { rows: diffLines(left.text, right.text, { space, letters }), err: "" };
    } catch (e) {
      return { rows: [], err: message(e) };
    }
  }, [left.text, right.text, space, letters]);
  const foundA = useMemo(() => detectLanguage(left.text, left.name), [left]),
    foundB = useMemo(() => detectLanguage(right.text, right.name), [right]);
  const linesA = useMemo(() => highlight(left.text, choice === "auto" ? foundA : choice), [left.text, choice, foundA]),
    linesB = useMemo(() => highlight(right.text, choice === "auto" ? foundB : choice), [right.text, choice, foundB]);
  const split = view === "split";
  const { items, starts } = useMemo(
    () => diffItems(result.rows, linesA, linesB, split, only, opened),
    [result, linesA, linesB, split, only, opened],
  );
  useEffect(() => {
    open(new Set());
    more(PAGE);
    go(-1);
    if (pane.current) pane.current.scrollTop = 0;
  }, [result]);
  const added = result.rows.filter((r) => r.op === "+").length,
    removed = result.rows.filter((r) => r.op === "-").length;
  function jump(d: number) {
    if (!starts.length) return;
    const to = at < 0 ? (d > 0 ? 0 : starts.length - 1) : (at + d + starts.length) % starts.length;
    flushSync(() => {
      go(to);
      more((n) => Math.max(n, starts[to] + 200));
    });
    pane.current?.querySelector("[data-here]")?.scrollIntoView({ block: "center" });
  }
  const digits = String(Math.max(linesA.length, linesB.length, 10)).length;
  const any = !!(left.text || right.text);
  return (
    <>
      <div className="toolPair">
        <DiffSlot label="원본" slot={a} set={setA} />
        <DiffSlot label="비교 대상" slot={b} set={setB} />
      </div>
      {result.err && (
        <p role="alert" className="warning">
          {result.err}
        </p>
      )}
      <div className="toolButtons diffBar">
        <Segments
          label="보기"
          choices={{ unified: "통합 보기", split: "좌우 분할" }}
          value={view}
          onChange={setView}
        />
        <LangPicker
          value={choice}
          found={foundA === "none" ? foundB : foundA}
          onChange={choose}
        />
        {(
          [
            ["공백 무시", space, setSpace],
            ["대소문자 무시", letters, setLetters],
            ["변경만 보기", only, setOnly],
          ] as const
        ).map(([name, on, set]) => (
          <button type="button" key={name} aria-pressed={on} onClick={() => set(!on)}>
            {name}
          </button>
        ))}
        <small className="pushed" role="status">
          {starts.length
            ? `변경 ${at < 0 ? "" : at + 1 + " / "}${starts.length}곳 · +${added} −${removed}`
            : any && !result.err && "차이 없음"}
        </small>
        <button type="button" aria-label="이전 변경" title="이전 변경" disabled={!starts.length} onClick={() => jump(-1)}>
          <ChevronUp />
        </button>
        <button type="button" aria-label="다음 변경" title="다음 변경" disabled={!starts.length} onClick={() => jump(1)}>
          <ChevronDown />
        </button>
        {any && !result.err && (
          <CopyButton text={() => result.rows.map((r) => r.op + " " + r.text).join("\n")} label="결과 복사" />
        )}
      </div>
      <div
        ref={pane}
        className="diffPane diffView"
        data-view={view}
        role="region"
        aria-label="비교 결과"
        tabIndex={0}
        style={{ ["--digits" as string]: digits + "ch" }}
      >
        {!any && <p>두 글을 입력하거나 파일을 끌어 놓으면 여기에서 비교합니다.</p>}
        {items.slice(0, room).map((it, i) =>
          it.kind === "gap" ? (
            <button
              type="button"
              key={"gap" + it.at}
              onClick={() => open(new Set(opened).add(it.at))}
            >
              … {it.size.toLocaleString("ko-KR")}줄 펼치기
            </button>
          ) : (
            <DiffRow key={i} item={it} split={split} here={at >= 0 && it.block === at} />
          ),
        )}
        {items.length > room && (
          <button type="button" onClick={() => more(room + PAGE)}>
            다음 {Math.min(PAGE, items.length - room).toLocaleString("ko-KR")}줄 보기 (남은{" "}
            {(items.length - room).toLocaleString("ko-KR")}줄)
          </button>
        )}
      </div>
    </>
  );
}

// A result with its colours; the text itself is what gets copied.
function Result({ text, found }: { text: string; found: LangId }) {
  const [choice, choose] = useState<LangChoice>("auto");
  return (
    <section className="toolResult">
      <header>
        <b>결과</b>
        <LangPicker value={choice} found={text ? found : "none"} onChange={choose} />
        {text && <CopyButton text={text} label="결과 복사" />}
      </header>
      <CodeText
        text={text}
        lang={choice === "auto" ? found : choice}
        tabIndex={0}
        role="region"
        aria-label="결과"
      />
    </section>
  );
}

function Structured() {
  const [kind, setKind] = useState("json"),
    [text, setText] = useState(""),
    [out, setOut] = useState(""),
    [made, setMade] = useState<LangId>("json"),
    [note, setNote] = useState({ ok: true, text: "" });
  const json = kind === "json";
  function run(job: (t: string) => string | void, done: string) {
    try {
      const result = job(text);
      if (typeof result === "string") {
        setOut(result);
        setMade(json ? "json" : "xml");
      }
      setNote({ ok: true, text: done });
    } catch (e) {
      setNote({ ok: false, text: message(e) });
    }
  }
  return (
    <>
      <Segments
        label="형식"
        choices={{ json: "JSON", xml: "XML" }}
        value={kind}
        onChange={(v) => {
          setKind(v);
          setNote({ ok: true, text: "" });
        }}
      />
      <Area label="입력" value={text} set={setText} />
      <div className="toolButtons">
        <button
          type="button"
          onClick={() =>
            run(json ? (t) => jsonFormat(t) : (t) => xmlFormat(t), "정리했습니다.")
          }
        >
          정리(포맷)
        </button>
        <button
          type="button"
          onClick={() =>
            run(json ? jsonMinify : xmlMinify, "한 줄로 줄였습니다.")
          }
        >
          압축(minify)
        </button>
        <button
          type="button"
          onClick={() =>
            run(
              json ? (t) => void JSON.parse(t) : (t) => xmlValidate(t),
              "올바른 " + (json ? "JSON" : "XML") + "입니다.",
            )
          }
        >
          검증
        </button>
      </div>
      {note.text && (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? "" : "warning"}>
          {note.text}
        </p>
      )}
      <Result text={out} found={made} />
    </>
  );
}

function Encoding() {
  const [text, setText] = useState(""),
    [out, setOut] = useState(""),
    [err, setErr] = useState("");
  async function run(job: () => string | Promise<string>) {
    try {
      setOut(await job());
      setErr("");
    } catch (e) {
      setOut("");
      setErr(message(e));
    }
  }
  return (
    <>
      <Area label="입력" value={text} set={setText} />
      <div className="toolButtons">
        <button type="button" onClick={() => void run(() => base64Encode(text))}>
          Base64 인코딩
        </button>
        <button type="button" onClick={() => void run(() => base64Decode(text))}>
          Base64 디코딩
        </button>
        <button type="button" onClick={() => void run(() => urlEncode(text))}>
          URL 인코딩
        </button>
        <button type="button" onClick={() => void run(() => urlDecode(text))}>
          URL 디코딩
        </button>
        <button type="button" onClick={() => void run(() => sha256Hex(text))}>
          SHA-256
        </button>
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <Area label="결과" value={out} readOnly rows={4} />
      {out && <CopyButton text={out} label="결과 복사" />}
    </>
  );
}

function Regex() {
  const [pattern, setPattern] = useState(""),
    [flags, setFlags] = useState("g"),
    [text, setText] = useState("");
  const result = useMemo(() => {
    try {
      return { ...runRegex(pattern, flags, text), err: "" };
    } catch (e) {
      return { matches: [], truncated: false, err: message(e) };
    }
  }, [pattern, flags, text]);
  const toggle = (f: string) =>
    setFlags(flags.includes(f) ? flags.replace(f, "") : flags + f);
  const parts = useMemo(() => highlightPattern(pattern.slice(0, 300)), [pattern]);
  // Where the matches are; an empty match has nothing to mark.
  const marks = useMemo(
    () =>
      result.matches
        .filter((m) => m.text)
        .map((m): Range => [m.index, m.index + m.text.length]),
    [result],
  );
  return (
    <>
      <div className="toolPair">
        <label>
          패턴
          <input
            aria-label="정규식 패턴"
            value={pattern}
            spellCheck={false}
            onChange={(e) => setPattern(e.target.value)}
          />
        </label>
        <div className="toolFlags" role="group" aria-label="플래그">
          {["i", "m", "s", "u"].map((f) => (
            <button
              type="button"
              key={f}
              aria-pressed={flags.includes(f)}
              onClick={() => toggle(f)}
            >
              {f}
            </button>
          ))}
        </div>
      </div>
      {pattern && (
        <div className="regexParts" role="group" aria-label="패턴 구조">
          <code>
            <CodeLine line={parts} />
          </code>
          {[
            ["kw", "그룹"],
            ["str", "문자 집합"],
            ["num", "반복"],
            ["fn", "이스케이프"],
            ["warn", "위치"],
          ]
            .filter(([k]) => parts.some(([p]) => p === k))
            .map(([k, name]) => (
              <small key={k} className={"syn-" + k}>
                {name}
              </small>
            ))}
        </div>
      )}
      <Area label="대상 텍스트" value={text} set={setText} />
      {marks.length > 0 && (
        <pre className="regexText" aria-label="일치한 부분">
          <CodeLine line={[["plain", text]]} ranges={marks} />
        </pre>
      )}
      {result.err ? (
        <p role="alert" className="warning">
          {result.err}
        </p>
      ) : (
        <small>
          일치 {result.matches.length}건{result.truncated && " 이상 (200건까지 표시)"}
        </small>
      )}
      <ul className="extraList">
        {result.matches.map((m, i) => (
          <li key={i}>
            <b>
              #{i + 1} · 위치 {m.index}
            </b>
            <p>{m.text || "(빈 문자열)"}</p>
            {m.groups.map((g, k) => (
              <small key={k}>
                그룹 {k + 1}: {g || "(없음)"}
              </small>
            ))}
          </li>
        ))}
      </ul>
    </>
  );
}

function Counter() {
  const [text, setText] = useState("");
  const c = countText(text);
  return (
    <>
      <Area label="텍스트" value={text} set={setText} rows={8} />
      <dl className="toolStats">
        {(
          [
            ["글자 수", c.chars],
            ["공백 제외", c.noSpace],
            ["UTF-8 바이트", c.bytes],
            ["줄 수", c.lines],
            ["단어 수", c.words],
          ] as const
        ).map(([name, n]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{n.toLocaleString("ko-KR")}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Qr() {
  const [text, setText] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const qr = useMemo(() => {
    if (!text) return { err: "" };
    try {
      return { code: qrEncode(text), err: "" };
    } catch (e) {
      return { err: message(e) };
    }
  }, [text]);
  useEffect(() => {
    const el = canvas.current,
      code = "code" in qr ? qr.code : undefined;
    const g = el?.getContext("2d");
    if (!el || !g) return;
    const scale = 6,
      quiet = 4;
    const side = ((code?.size ?? 21) + quiet * 2) * scale;
    el.width = el.height = side;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, side, side);
    if (!code) return;
    g.fillStyle = "#000";
    code.modules.forEach((row, r) =>
      row.forEach((v, c) => {
        if (v) g.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }),
    );
  }, [qr]);
  const ready = "code" in qr && !!qr.code;
  return (
    <>
      <Area label="QR로 만들 내용" value={text} set={setText} rows={4} />
      <small>
        UTF-8 {new TextEncoder().encode(text).length} / {QR_MAX_BYTES}바이트 · 오류 정정 M
      </small>
      {qr.err && (
        <p role="alert" className="warning">
          {qr.err}
        </p>
      )}
      <div className="qrBox">
        <canvas
          ref={canvas}
          className="qrCanvas"
          aria-label="QR 코드"
          data-ready={ready || undefined}
        />
        {!text && <p className="emptyState">내용을 입력하면 QR 코드가 여기에 표시됩니다.</p>}
      </div>
      <div className="toolButtons">
      <button
        type="button"
        disabled={!ready}
        onClick={() =>
          canvas.current?.toBlob((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "qr.png";
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
          })
        }
      >
        <Download />
        PNG 저장
      </button>
      </div>
    </>
  );
}

const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
};

function Timer() {
  const [total, setTotal] = useState(5 * 60000),
    [left, setLeft] = useState(5 * 60000),
    [running, setRunning] = useState(false),
    [custom, setCustom] = useState("");
  const end = useRef(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      const rest = end.current - Date.now();
      if (rest <= 0) {
        clearInterval(timer);
        setLeft(0);
        setRunning(false);
        alertSound();
      } else setLeft(rest);
    }, 250);
    return () => clearInterval(timer);
  }, [running]);
  function choose(minutes: number) {
    if (!(minutes > 0 && minutes <= 600)) return;
    setRunning(false);
    setTotal(minutes * 60000);
    setLeft(minutes * 60000);
  }
  function toggle() {
    if (running) return setRunning(false);
    const from = left > 0 ? left : total;
    end.current = Date.now() + from;
    setLeft(from);
    setRunning(true);
  }
  return (
    <>
      <div className="toolButtons" role="group" aria-label="타이머 시간">
        {[5, 15, 25, 45].map((m) => (
          <button
            type="button"
            key={m}
            aria-pressed={total === m * 60000}
            onClick={() => choose(m)}
          >
            {m}분
          </button>
        ))}
        <input
          aria-label="직접 입력(분)"
          inputMode="numeric"
          placeholder="직접(분)"
          value={custom}
          onChange={(e) => setCustom(e.target.value.replace(/\D/g, "").slice(0, 3))}
          onKeyDown={(e) => e.key === "Enter" && choose(Number(custom))}
          onBlur={() => custom && choose(Number(custom))}
        />
      </div>
      <output className="timerFace" role="timer" aria-live="off">
        {clock(left)}
      </output>
      <div className="toolButtons">
        <button type="button" className="solid" onClick={toggle}>
          {running ? <Pause /> : <Play />}
          {running ? "일시정지" : left === 0 ? "다시 시작" : "시작"}
        </button>
        <button
          type="button"
          onClick={() => {
            setRunning(false);
            setLeft(total);
          }}
        >
          <RotateCcw />
          초기화
        </button>
      </div>
      {left === 0 && !running && <p role="status">시간이 끝났습니다.</p>}
    </>
  );
}

const views: Record<UtilityTool, () => React.ReactNode> = {
  diff: Diff,
  json: Structured,
  encode: Encoding,
  regex: Regex,
  count: Counter,
  qr: Qr,
  timer: Timer,
};

// The seven tools share one window, which is named after the one it shows. It
// needs the server only to know that the session is still there, so a lost
// connection changes nothing here.
export function ToolboxApp({ exit }: { exit: () => void }) {
  usePrefs();
  useSync(exit, () => {});
  const [tool, turn] = useState<UtilityTool>("diff"),
    // A tool that was opened stays: what was typed and a running timer survive
    // a look at another one.
    [opened, keep] = useState<UtilityTool[]>([]);
  function go(next: UtilityTool) {
    turn(next);
    keep((old) => (old.includes(next) ? old : [...old, next]));
  }
  // Before the first paint, so that the tool asked for is the first one seen.
  useLayoutEffect(() => {
    let asked = false;
    const stop = onToolboxNav((next) => {
      asked = true;
      go(next);
    });
    if (!asked) go("diff");
    return stop;
  }, []);
  const { name, Icon } = utilityTools[tool];
  useEffect(() => {
    document.title = name + " · 랜톡";
    (window as any).runtime?.WindowSetTitle?.(document.title);
  }, [name]);
  return (
    <div className="workspace toolWin toolboxWin">
      <ToolWinBar icon={<Icon aria-hidden="true" />} title={name} />
      <div className="modalBar">
        <div
          className="chipList"
          role="tablist"
          aria-label="도구"
          onKeyDown={walkChoices}
        >
          {(Object.keys(utilityTools) as UtilityTool[]).map((id) => (
            <button
              type="button"
              role="tab"
              aria-selected={tool === id}
              tabIndex={tool === id ? 0 : -1}
              key={id}
              onClick={() => go(id)}
            >
              {utilityTools[id].name}
            </button>
          ))}
        </div>
      </div>
      <ToolHelp key={tool} tool={tool} />
      <div className="modalBody">
        {opened.map((id) => {
          const View = views[id];
          return (
            <div
              className="toolBody"
              role="tabpanel"
              aria-label={utilityTools[id].name}
              key={id}
              data-tool={id}
              hidden={tool !== id}
            >
              <View />
            </div>
          );
        })}
      </div>
    </div>
  );
}
