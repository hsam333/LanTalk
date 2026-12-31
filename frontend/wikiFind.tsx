// Find and replace inside the wiki editor. One bar serves the rich editor and
// the Markdown source; each supplies a Finder.
import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

export type Finder = {
  // Looks the text up again and returns how often it occurs.
  scan: (query: string) => number;
  // Highlights one occurrence; with scroll it is also brought into view.
  show: (index: number, scroll: boolean) => void;
  replace: (index: number, text: string) => void;
  replaceAll: (text: string) => number;
  // Removes the highlight and hands the cursor back to the editor.
  close: (index: number) => void;
};

// Every occurrence, ignoring case, without overlaps.
export function occurrences(text: string, query: string) {
  const out: number[] = [];
  if (!query) return out;
  // A few characters change length in lower case, which would shift positions.
  const fold = (s: string) => {
    const low = s.toLowerCase();
    return low.length === s.length ? low : s;
  };
  const hay = fold(text),
    needle = fold(query);
  for (let at = hay.indexOf(needle); at >= 0;) {
    out.push(at);
    at = hay.indexOf(needle, at + needle.length);
  }
  return out;
}

export function FindBar({
  replacing,
  seed,
  request,
  version,
  finder,
  close,
}: {
  replacing: boolean;
  seed: string;
  // Changes each time the shortcut is pressed again.
  request: number;
  // Changes with the document.
  version: unknown;
  finder: () => Finder | undefined;
  close: () => void;
}) {
  const [query, setQuery] = useState(seed),
    [text, setText] = useState(""),
    [at, setAt] = useState(0),
    [count, setCount] = useState(0),
    [done, say] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const last = useRef("");
  const current = useRef(0);
  current.current = at;
  useEffect(() => {
    if (seed) setQuery(seed);
    input.current?.focus();
    input.current?.select();
  }, [request]);
  useEffect(() => {
    const target = finder();
    if (!target) return;
    const fresh = last.current !== query;
    last.current = query;
    const n = target.scan(query);
    const next = fresh ? 0 : Math.max(0, Math.min(current.current, n - 1));
    setCount(n);
    setAt(next);
    if (n) target.show(next, fresh);
  }, [query, version]);
  function step(by: number) {
    if (!count) return;
    const next = (at + by + count) % count;
    setAt(next);
    finder()?.show(next, true);
  }
  function rescan(next: number) {
    const target = finder()!;
    const n = target.scan(query);
    const index = n ? next % n : 0;
    setCount(n);
    setAt(index);
    if (n) target.show(index, true);
  }
  function one() {
    if (!count) return;
    finder()!.replace(at, text);
    say("");
    // A replacement that contains the query is stepped over, not found again.
    rescan(at + occurrences(text, query).length);
    input.current?.focus();
  }
  function every() {
    if (!count) return;
    const n = finder()!.replaceAll(text);
    say(n + "개를 바꿨습니다.");
    rescan(0);
    input.current?.focus();
  }
  function leave() {
    finder()?.close(at);
    close();
  }
  return (
    <div
      className="wikiFind"
      role="search"
      aria-label="본문 찾기"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          leave();
        }
      }}
    >
      <div>
        <input
          ref={input}
          aria-label="찾을 내용"
          placeholder="찾기"
          value={query}
          onChange={(e) => {
            say("");
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
        <small aria-live="polite">
          {count ? at + 1 : 0} / {count}
        </small>
        <button
          type="button"
          aria-label="이전 찾기"
          title="이전 찾기"
          disabled={!count}
          onClick={() => step(-1)}
        >
          <ChevronUp />
        </button>
        <button
          type="button"
          aria-label="다음 찾기"
          title="다음 찾기"
          disabled={!count}
          onClick={() => step(1)}
        >
          <ChevronDown />
        </button>
        <button type="button" aria-label="찾기 닫기" onClick={leave}>
          <X />
        </button>
      </div>
      {replacing && (
        <div>
          <input
            aria-label="바꿀 내용"
            placeholder="바꾸기"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                one();
              }
            }}
          />
          <button type="button" disabled={!count} onClick={one}>
            바꾸기
          </button>
          <button type="button" disabled={!count} onClick={every}>
            모두 바꾸기
          </button>
        </div>
      )}
      {done && <small role="status">{done}</small>}
    </div>
  );
}

// Where a range of a textarea is drawn, measured with a copy of its text.
export function textareaBox(el: HTMLTextAreaElement, from: number, to: number) {
  const style = getComputedStyle(el);
  const copy = document.createElement("div");
  for (const key of [
    "font",
    "letter-spacing",
    "line-height",
    "padding",
    "tab-size",
    "text-indent",
    "word-break",
    "overflow-wrap",
  ])
    copy.style.setProperty(key, style.getPropertyValue(key));
  Object.assign(copy.style, {
    position: "absolute",
    visibility: "hidden",
    boxSizing: "border-box",
    whiteSpace: "pre-wrap",
    width: el.clientWidth + "px",
    left: "0",
    top: "0",
  });
  copy.textContent = el.value.slice(0, from);
  const mark = document.createElement("span");
  mark.textContent = el.value.slice(from, to) || "\u200b";
  copy.appendChild(mark);
  (el.closest("dialog") || document.body).appendChild(copy);
  const box = {
    top: mark.offsetTop,
    left: mark.offsetLeft,
    width: mark.offsetWidth,
    height: mark.offsetHeight,
  };
  copy.remove();
  return box;
}
