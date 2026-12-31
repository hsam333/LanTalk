import React, { useEffect, useMemo, useRef, useState } from "react";
import { Download, Pause, Play, RotateCcw, Wrench } from "lucide-react";
import { Segments, walkChoices } from "./ui";
import { CopyButton } from "./phase4";
import { alertSound, usePrefs } from "./settings";
import { ToolWinBar, useSync } from "./popup";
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
} from "./toolboxUtils";

// Seven small tools that work with no network at all. Everything runs on the
// text typed here; nothing is stored or sent.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tools = {
  diff: "텍스트 비교",
  json: "JSON / XML",
  encode: "인코딩 · 해시",
  regex: "정규식",
  count: "글자 · 바이트",
  qr: "QR 생성",
  timer: "타이머",
};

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

function Diff() {
  const [a, setA] = useState(""),
    [b, setB] = useState("");
  const result = useMemo(() => {
    try {
      return { lines: diffLines(a, b), err: "" };
    } catch (e) {
      return { lines: [], err: message(e) };
    }
  }, [a, b]);
  const changed = result.lines.filter((l) => l.op !== " ").length;
  return (
    <>
      <div className="toolPair">
        <Area label="원본" value={a} set={setA} />
        <Area label="비교 대상" value={b} set={setB} />
      </div>
      {result.err && (
        <p role="alert" className="warning">
          {result.err}
        </p>
      )}
      <small>변경 {changed}줄</small>
      <pre className="diffView" aria-label="비교 결과">
        {result.lines.map((l, i) => (
          <div key={i} data-op={l.op}>
            <b>{l.op}</b>
            {l.text}
          </div>
        ))}
      </pre>
    </>
  );
}

function Structured() {
  const [kind, setKind] = useState("json"),
    [text, setText] = useState(""),
    [out, setOut] = useState(""),
    [note, setNote] = useState({ ok: true, text: "" });
  function run(job: (t: string) => string | void, done: string) {
    try {
      const result = job(text);
      if (typeof result === "string") setOut(result);
      setNote({ ok: true, text: done });
    } catch (e) {
      setNote({ ok: false, text: message(e) });
    }
  }
  const json = kind === "json";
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
      <Area label="결과" value={out} readOnly />
      {out && <CopyButton text={out} label="결과 복사" />}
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
      <Area label="대상 텍스트" value={text} set={setText} />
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

// The toolbox in its own window. It needs the server only to know that the
// session is still there, so a lost connection changes nothing here.
export function ToolboxApp({ exit }: { exit: () => void }) {
  usePrefs();
  useSync(exit, () => {});
  const [tool, setTool] = useState<keyof typeof tools>("diff");
  const View = {
    diff: Diff,
    json: Structured,
    encode: Encoding,
    regex: Regex,
    count: Counter,
    qr: Qr,
    timer: Timer,
  }[tool];
  return (
    <div className="workspace toolWin toolboxWin">
      <ToolWinBar icon={<Wrench aria-hidden="true" />} title="미니 툴박스" />
      <div className="modalBar">
        <div
          className="chipList"
          role="tablist"
          aria-label="도구"
          onKeyDown={walkChoices}
        >
          {(Object.entries(tools) as [keyof typeof tools, string][]).map(
            ([id, name]) => (
              <button
                type="button"
                role="tab"
                aria-selected={tool === id}
                tabIndex={tool === id ? 0 : -1}
                key={id}
                onClick={() => setTool(id)}
              >
                {name}
              </button>
            ),
          )}
        </div>
      </div>
      <div className="modalBody">
        <div className="toolBody" role="tabpanel" aria-label={tools[tool]} key={tool}>
          <View />
        </div>
      </div>
    </div>
  );
}
