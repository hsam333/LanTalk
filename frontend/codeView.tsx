import React, {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, ChevronUp, Copy, Check } from "lucide-react";
import {
  decodeText,
  detectLanguage,
  highlight,
  isPlainTag,
  languageName,
  languages,
  MAX_PREVIEW,
  paint,
  resolveLangAlias,
  splitFences,
  splitLines,
  type LangChoice,
  type LangId,
  type Line,
  type Range,
} from "./codeHighlight";
import { useCopy } from "./copy";
import { Attachment } from "./extras";
import { bytes } from "./fileManager";
import { CopyButton } from "./phase4";
import { desktop, type FileMeta } from "./transport";
import { Modal, Toast } from "./ui";
import "./combo.css";
import "./codeHighlight.css";

// Code as the reader sees it: one line of tokens, a block with its language and
// a copy button, the choice of a language, and a viewer for text files. Tokens
// become ordinary elements, never markup.

const span = (kind: string, text: string, key: number) =>
  kind === "plain" ? text : (
    <span key={key} className={"syn-" + kind}>
      {text}
    </span>
  );
// `on` is the range that is looked at right now, counted from 1.
export const CodeLine = memo(function CodeLine({
  line,
  ranges,
  on,
}: {
  line: Line;
  ranges?: Range[];
  on?: number;
}) {
  if (!ranges?.length) return <>{line.map(([k, t], i) => span(k, t, i))}</>;
  return (
    <>
      {paint(line, ranges).map(([k, t, mark], i) =>
        mark ? (
          <mark key={i} data-on={mark === on || undefined} data-odd={mark % 2 || undefined}>
            {span(k, t, 0)}
          </mark>
        ) : (
          span(k, t, i)
        ),
      )}
    </>
  );
});
const Lines = memo(function Lines({ text, lang }: { text: string; lang: LangId }) {
  const lines = useMemo(() => highlight(text, lang), [text, lang]);
  return (
    <>
      {lines.map((line, i) => (
        <React.Fragment key={i}>
          {i > 0 && "\n"}
          <CodeLine line={line} />
        </React.Fragment>
      ))}
    </>
  );
});
export function CodeText({
  text,
  lang,
  ...rest
}: { text: string; lang: LangId } & React.HTMLAttributes<HTMLPreElement>) {
  return (
    <pre {...rest} data-lang={lang}>
      <code>
        <Lines text={text} lang={lang} />
      </code>
    </pre>
  );
}

const choices: [LangChoice, string][] = [
  ["auto", "자동"],
  ["none", "없음"],
  ...(languages as unknown as [LangChoice, string][]),
];
// Always the same three ways: found out, chosen, or no colours at all.
export function LangPicker({
  value,
  found = "none",
  written,
  onChange,
  label = "코드 언어",
}: {
  value: LangChoice;
  // A language that somebody named but that has no colours here.
  written?: string;
  // What "자동" came to.
  found?: LangId;
  onChange: (v: LangChoice) => void;
  label?: string;
}) {
  const id = useId();
  const [open, show] = useState(false),
    [at, focus] = useState(0);
  const button = useRef<HTMLButtonElement>(null),
    list = useRef<HTMLDivElement>(null),
    typed = useRef({ text: "", time: 0 });
  const auto = "자동" + (found === "none" ? "" : ` (${languageName(found)})`);
  const name = (v: LangChoice) => (v === "auto" ? auto : languageName(v));
  const shown = value === "none" && written && !isPlainTag(written) ? written : name(value);
  function expand() {
    focus(Math.max(0, choices.findIndex(([v]) => v === value)));
    show(true);
  }
  function pick(i: number) {
    show(false);
    onChange(choices[i][0]);
  }
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    el.showPopover?.();
    const r = button.current!.getBoundingClientRect();
    const below = innerHeight - r.bottom - 10, above = r.top - 10;
    const up = below < 200 && above > below;
    el.style.maxHeight = Math.min(330, Math.max(90, up ? above : below)) + "px";
    el.style.left = Math.max(6, Math.min(r.left, innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top = up ? "auto" : r.bottom + 4 + "px";
    el.style.bottom = up ? innerHeight - r.top + 4 + "px" : "auto";
    const away = (e: Event) => e.target !== el && show(false);
    window.addEventListener("resize", away);
    document.addEventListener("scroll", away, true);
    return () => {
      window.removeEventListener("resize", away);
      document.removeEventListener("scroll", away, true);
      if (el.isConnected) el.hidePopover?.();
    };
  }, [open]);
  useEffect(() => {
    if (open) list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [open, at]);
  return (
    <span className="langPicker">
      <button
        ref={button}
        type="button"
        role="combobox"
        aria-label={`${label}: ${shown}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-activedescendant={open ? id + "-" + at : undefined}
        onClick={(e) => {
          e.stopPropagation();
          // Safari and a WebView without focus do not do it on a press.
          e.currentTarget.focus({ preventScroll: true });
          if (open) show(false);
          else expand();
        }}
        onBlur={() => show(false)}
        onKeyDown={(e) => {
          const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (move) {
            e.preventDefault();
            e.stopPropagation();
            if (open) focus((at + move + choices.length) % choices.length);
            else expand();
          } else if (!open) return;
          else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            focus(e.key === "Home" ? 0 : choices.length - 1);
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            pick(at);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            show(false);
          } else if (e.key.length === 1) {
            const now = Date.now(), t = typed.current;
            t.text = (now - t.time < 800 ? t.text : "") + e.key.toLowerCase();
            t.time = now;
            const to = choices.findIndex(([, n]) => n.toLowerCase().startsWith(t.text));
            if (to >= 0) focus(to);
          }
        }}
      >
        {shown}
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={list}
          id={id}
          role="listbox"
          aria-label={label}
          popover="manual"
          className="comboList langList"
          onMouseDown={(e) => e.preventDefault()}
        >
          {choices.map(([v], i) => (
            <div
              key={v}
              id={id + "-" + i}
              role="option"
              aria-selected={i === at}
              data-chosen={v === value || undefined}
              onMouseMove={() => i !== at && focus(i)}
              onClick={(e) => {
                e.stopPropagation();
                pick(i);
              }}
            >
              <span>{name(v)}</span>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

// A ``` block. `tag` is the word behind the fence, respected as it was written;
// the picker changes only what this reader sees.
export const CodeBlock = memo(function CodeBlock({
  text,
  tag,
}: {
  text: string;
  tag?: string;
}) {
  const [picked, pick] = useState<LangChoice>();
  const choice = picked ?? resolveLangAlias(tag) ?? "auto";
  const found = useMemo(() => detectLanguage(text), [text]);
  const lang = choice === "auto" ? found : choice;
  return (
    <div className="codeBlock">
      <header>
        <LangPicker value={choice} found={found} written={picked ? undefined : tag} onChange={pick} />
        <CopyButton text={text} code />
      </header>
      <CodeText text={text} lang={lang} tabIndex={0} />
    </div>
  );
});
// What react-markdown hands to <pre>: one <code> with the language as a class.
export function FencedCode({ children }: { children?: React.ReactNode }) {
  const { children: inner, className } = (
    children as React.ReactElement<{ children?: React.ReactNode; className?: string }>
  ).props;
  return (
    <CodeBlock
      text={String(inner ?? "").replace(/\n$/, "")}
      tag={/(?:^|\s)language-(\S+)/.exec(className ?? "")?.[1]}
    />
  );
}
// A note of plain text in which only ``` blocks are special.
export const NoteText = memo(function NoteText({
  text,
  className,
  lead,
}: {
  text: string;
  className?: string;
  lead?: string;
}) {
  const parts = useMemo(() => splitFences(text), [text]);
  return (
    <>
      {lead && parts[0]?.code && <p className={className}>{lead}</p>}
      {parts.map((p, i) =>
        p.code ? (
          <CodeBlock key={i} text={p.text} tag={p.lang} />
        ) : (
          <p key={i} className={className}>
            {i === 0 && lead}
            {p.text}
          </p>
        ),
      )}
    </>
  );
});

// ---- Text files ----------------------------------------------------------

const tooLarge = "미리보기는 1MB 이하 텍스트 파일만 지원합니다.";
async function readFile(id: string, signal: AbortSignal): Promise<Uint8Array> {
  if (desktop) {
    const raw = atob(await desktop.PreviewText(id));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  const r = await fetch("/api/v1/files/" + id, { signal });
  if (!r.ok || !r.body)
    throw Error(
      r.status === 403 || r.status === 404
        ? "파일이 삭제되었거나 볼 권한이 없습니다."
        : "파일을 열 수 없습니다.",
    );
  if (Number(r.headers.get("content-length")) > MAX_PREVIEW) {
    void r.body.cancel();
    throw Error(tooLarge);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PREVIEW) {
      void reader.cancel();
      throw Error(tooLarge);
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const ROW = 19, WIDE = 1000, MANY = 10000;
// Columns of the fixed-width font; Korean and the like take about two.
const columns = (s: string) => {
  let n = 0;
  for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) > 0x10ff ? 2 : s[i] === "\t" ? 8 : 1;
  return n;
};
type Row = { no: number; from: number; to: number; line: Line };
// A row for every line, and more for one that is too long for a single element.
function rowsOf(text: string, lang: LangId): Row[] {
  const out: Row[] = [];
  let at = 0;
  highlight(text, lang, { chars: MAX_PREVIEW * 2, lines: 60_000 }).forEach((line, i) => {
    const size = line.reduce((n, t) => n + t[1].length, 0);
    if (size <= WIDE) out.push({ no: i + 1, from: at, to: at + size, line });
    else {
      let row: Line = [], from = at, here = at, no = i + 1;
      const end = () => {
        out.push({ no, from, to: here, line: row });
        row = [];
        from = here;
        no = 0;
      };
      for (const [kind, s] of line)
        for (let k = 0; k < s.length; ) {
          const piece = s.slice(k, k + WIDE - (here - from));
          row.push([kind, piece]);
          k += piece.length;
          here += piece.length;
          if (here - from >= WIDE) end();
        }
      if (row.length) end();
    }
    at += size + 1;
  });
  return out;
}

export function TextViewer({ file, close }: { file: FileMeta; close: () => void }) {
  const [got, set] = useState<{ text: string; encoding: string }>(),
    [err, fail] = useState(""),
    [choice, choose] = useState<LangChoice>("auto"),
    [query, search] = useState(""),
    [at, go] = useState(0),
    [top, scroll] = useState(0),
    [tall, size] = useState(600);
  const box = useRef<HTMLDivElement>(null),
    field = useRef<HTMLInputElement>(null);
  const { note, copy } = useCopy("복사했습니다.");
  useEffect(() => {
    const stop = new AbortController();
    readFile(file.id, stop.signal)
      .then((b) => {
        if (stop.signal.aborted) return;
        const { text, encoding } = decodeText(b);
        set({ text: splitLines(text).join("\n"), encoding });
      })
      .catch((e) => {
        if (stop.signal.aborted) return;
        fail(
          e instanceof TypeError
            ? "서버에 연결할 수 없습니다."
            : String(e instanceof Error ? e.message : e).replace(/^Error: /, ""),
        );
      });
    return () => stop.abort();
  }, [file.id]);
  const text = got?.text ?? "";
  const found = useMemo(() => detectLanguage(text, file.name), [text, file.name]);
  const lang = choice === "auto" ? found : choice;
  const rows = useMemo(() => (got ? rowsOf(text, lang) : []), [got, lang]);
  const wide = useMemo(
    () => splitLines(text).reduce((n, l) => Math.max(n, columns(l.slice(0, WIDE))), 0),
    [text],
  );
  const hits = useMemo(() => {
    const out: Range[] = [];
    if (!query) return out;
    const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    for (const m of text.matchAll(re)) {
      out.push([m.index, m.index + m[0].length]);
      if (out.length >= MANY) break;
    }
    return out;
  }, [text, query]);
  const rowAt = (pos: number) => {
    let a = 0, b = rows.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (rows[m].from <= pos) a = m;
      else b = m - 1;
    }
    return a;
  };
  const jump = useRef(false);
  const step = (d: number) => {
    if (!hits.length) return;
    jump.current = true;
    go((at + d + hits.length) % hits.length);
  };
  // To the match: first its row, then sideways once it is there.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !hits.length || !jump.current) return;
    jump.current = false;
    const y = rowAt(hits[Math.min(at, hits.length - 1)][0]) * ROW;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - ROW * 2) {
      el.scrollTop = Math.max(0, y - el.clientHeight / 2);
      scroll(el.scrollTop);
    }
    const t = setTimeout(
      () => el.querySelector("mark[data-on]")?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      30,
    );
    return () => clearTimeout(t);
  }, [at, hits]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(() => size(el.clientHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, [!!got]);
  const first = Math.max(0, Math.floor(top / ROW) - 15),
    shown = rows.slice(first, first + Math.ceil(tall / ROW) + 30);
  const digits = String(rows.length ? splitLines(text).length : 0).length;
  return (
    <Modal
      label={file.name + " 내용"}
      className="panel textViewer"
      close={close}
      title={file.name}
      bar={
        <div className="textBar">
          <small>
            {bytes(file.size)}
            {got && " · " + got.encoding}
          </small>
          <LangPicker value={choice} found={found} onChange={choose} />
          <span className="textFind">
            <input
              ref={field}
              aria-label="내용에서 찾기"
              placeholder="찾기"
              value={query}
              disabled={!got}
              onChange={(e) => {
                jump.current = true;
                go(0);
                search(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              }}
            />
            <small role="status">
              {query &&
                (hits.length
                  ? `${at + 1} / ${hits.length.toLocaleString("ko-KR")}${hits.length >= MANY ? "+" : ""}`
                  : "없음")}
            </small>
            <button type="button" aria-label="이전 찾기" title="이전 (Shift+Enter)" disabled={!hits.length} onClick={() => step(-1)}>
              <ChevronUp />
            </button>
            <button type="button" aria-label="다음 찾기" title="다음 (Enter)" disabled={!hits.length} onClick={() => step(1)}>
              <ChevronDown />
            </button>
          </span>
        </div>
      }
      foot={
        <>
          <Attachment compact file={file} />
          <button type="button" disabled={!text} onClick={() => void copy(text)}>
            {note?.ok ? <Check className="copied" /> : <Copy />}
            복사
          </button>
          <button type="button" data-dismiss>
            닫기
          </button>
          {note && <Toast key={note.time} text={note.text} />}
        </>
      }
    >
      {err ? (
        <p role="alert" className="warning">
          {err}
        </p>
      ) : !got ? (
        <p className="emptyState" role="status">
          불러오는 중
        </p>
      ) : !text ? (
        <p className="emptyState">내용이 없는 파일입니다.</p>
      ) : (
        <div
          ref={box}
          className="textLines"
          tabIndex={0}
          role="document"
          aria-label="파일 내용"
          data-lang={lang}
          onScroll={(e) => scroll(e.currentTarget.scrollTop)}
          onKeyDown={(e) => {
            if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f") return;
            e.preventDefault();
            e.stopPropagation();
            field.current?.select();
          }}
        >
          <div
            style={{
              height: rows.length * ROW,
              minWidth: `calc(${Math.min(wide, WIDE * 2) + digits}ch + 44px)`,
              ["--digits" as string]: digits + "ch",
            }}
          >
            <div style={{ transform: `translateY(${first * ROW}px)` }}>
              {shown.map((r, i) => {
                const marks: Range[] = [];
                let on: number | undefined;
                if (hits.length) {
                  // The first match that ends behind the start of this row.
                  let a = 0, b = hits.length;
                  while (a < b) {
                    const m = (a + b) >> 1;
                    if (hits[m][1] <= r.from) a = m + 1;
                    else b = m;
                  }
                  for (; a < hits.length && hits[a][0] < r.to; a++) {
                    if (a === at) on = marks.length + 1;
                    marks.push([Math.max(0, hits[a][0] - r.from), hits[a][1] - r.from]);
                  }
                }
                return (
                  <div key={first + i} className="textRow">
                    <i aria-hidden="true">{r.no || ""}</i>
                    <code>
                      <CodeLine line={r.line} ranges={marks} on={on} />
                    </code>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
