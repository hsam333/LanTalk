import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Post } from "./transport";

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
export function motionEnabled() {
  return (
    !document.hidden &&
    document.hasFocus() &&
    !reduced.matches &&
    document.documentElement.dataset.reduce !== "yes"
  );
}

// One lifecycle for the entire window, including the pre-login screen.
export function useMotion() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    function sync() {
      const paused = !motionEnabled();
      root.toggleAttribute("data-still", paused);
      if (paused) clearStretch();
      if (paused)
        document
          .querySelectorAll<HTMLElement>("[data-arrival]")
          .forEach((el) => delete el.dataset.arrival);
    }
    function wheel(e: WheelEvent) {
      if (!(e.target instanceof Element) || e.target.closest("dialog")) return;
      if (dialogs.length) {
        e.preventDefault();
        return;
      }
      const box = e.target.closest<HTMLElement>(
        ".groups,.timeline,.wikiScroll",
      );
      if (box) scrollWheel(e, box);
    }

    // Transitions that react to a breakpoint (drawer) must not play while the
    // window is being resized.
    let resizing = 0;
    function resize() {
      root.setAttribute("data-resizing", "");
      clearTimeout(resizing);
      resizing = window.setTimeout(
        () => root.removeAttribute("data-resizing"),
        160,
      );
    }
    window.addEventListener("resize", resize);
    document.addEventListener("wheel", wheel, { passive: false });
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-reduce"],
    });
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    reduced.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      clearTimeout(resizing);
      root.removeAttribute("data-resizing");
      window.removeEventListener("resize", resize);
      document.removeEventListener("wheel", wheel);
      clearStretch();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      reduced.removeEventListener("change", sync);
    };
  }, []);
}

const PILL_VARS = [
  "x",
  "y",
  "w",
  "h",
  "dx",
  "sx",
  "bg",
  "bd",
  "bw",
  "r",
  "sh",
].map((n) => "--pill-" + n);
function clearPill(box: HTMLElement) {
  delete box.dataset.pill;
  for (const name of PILL_VARS) box.style.removeProperty(name);
}
// A thumb that slides between the buttons of a short, single-row group. One
// shot: the CSS animation (never el.animate) runs from the previous button's
// box to the next one's and is dropped on animationend. The resting
// background stays on the button itself, so there is nothing to observe, and
// a resize, reduced motion or data-still simply cancels it.
export function usePill(ref: React.RefObject<HTMLElement | null>) {
  const last = useRef(-1);
  const timer = useRef(0);
  const frame = useRef(0);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const buttons = [
      ...box.querySelectorAll<HTMLElement>("button[aria-pressed]"),
    ];
    const next = buttons.findIndex(
      (b) => b.getAttribute("aria-pressed") === "true",
    );
    const prev = last.current;
    last.current = next;
    if (prev === next) return;
    clearTimeout(timer.current);
    cancelAnimationFrame(frame.current);
    clearPill(box);
    const a = buttons[prev],
      b = buttons[next];
    if (
      !a ||
      !b ||
      !motionEnabled() ||
      document.documentElement.hasAttribute("data-still") ||
      box.closest(".scheduleEditor,.fbRow,.fileOps") ||
      buttons.some((x) => x.offsetTop !== b.offsetTop || !x.offsetWidth)
    )
      return;
    // The resting look of the new button, without its own colour transition.
    b.style.transition = "none";
    const cs = getComputedStyle(b);
    const look = {
      bg: cs.backgroundColor,
      bd: cs.borderTopColor,
      bw: cs.borderTopWidth,
      r: cs.borderTopLeftRadius,
      sh: cs.boxShadow,
    };
    b.style.removeProperty("transition");
    const set = (name: string, v: number | string) =>
      box.style.setProperty(
        "--pill-" + name,
        typeof v === "number" ? v + "px" : v,
      );
    // Offsets, unlike client rects, ignore a dialog's opening animation.
    set("x", b.offsetLeft);
    set("y", b.offsetTop);
    set("w", b.offsetWidth);
    set("h", b.offsetHeight);
    set("dx", a.offsetLeft - b.offsetLeft);
    set("sx", String(a.offsetWidth / b.offsetWidth));
    for (const [k, v] of Object.entries(look)) set(k, v);
    box.dataset.pill = "go";
    timer.current = window.setTimeout(() => clearPill(box), 600);
  });
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const stop = () => {
      clearTimeout(timer.current);
      cancelAnimationFrame(frame.current);
      clearPill(box);
    };
    // The button takes its own background back before the thumb is dropped.
    const end = (e: AnimationEvent) => {
      if (e.animationName !== "pillSlide" || box.dataset.pill !== "go") return;
      box.dataset.pill = "end";
      frame.current = requestAnimationFrame(stop);
    };
    window.addEventListener("resize", stop);
    box.addEventListener("animationend", end);
    box.addEventListener("animationcancel", end);
    return () => {
      stop();
      window.removeEventListener("resize", stop);
      box.removeEventListener("animationend", end);
      box.removeEventListener("animationcancel", end);
    };
  }, []);
}

// A frame scheduled for caret placement belongs to its input's lifetime.
export function useFrame() {
  const frame = useRef(0);
  useEffect(() => {
    const cancel = () => cancelAnimationFrame(frame.current);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", cancel);
    };
  }, []);
  return (fn: () => void) => {
    cancelAnimationFrame(frame.current);
    if (!document.hidden) frame.current = requestAnimationFrame(fn);
  };
}

// True only once `active` has stayed true for `ms`; false again at once. A
// fast answer therefore never shows a placeholder for a few frames.
export function useDelayedFlag(active: boolean, ms = 100) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && late;
}
// A document-shaped placeholder: title, meta line, then paragraph bars.
export function DocSkeleton() {
  return (
    <div
      role="status"
      aria-label="문서 불러오는 중"
      className="skeleton docSkeleton"
    >
      <b className="t" />
      <b className="m" />
      {[92, 100, 84, 96, 60].map((w, i) => (
        <b key={i} style={{ width: w + "%" }} />
      ))}
    </div>
  );
}
// Rows or cards matching the file browser view that is about to appear.
export function RowsSkeleton({ kind }: { kind: "gallery" | "list" | "compact" }) {
  return (
    <div
      role="status"
      aria-label="파일 불러오는 중"
      className={"skeleton rowsSkeleton " + kind}
    >
      {Array.from({ length: kind === "gallery" ? 8 : 6 }, (_, i) => (
        <span key={i}>
          <i />
          <b />
        </span>
      ))}
    </div>
  );
}
export function Skeleton() {
  return (
    <div role="status" aria-label="대화 불러오는 중" className="skeleton">
      {[1, 2, 3].map((i) => (
        <span key={i}>
          <i />
          <b />
        </span>
      ))}
    </div>
  );
}
export function Meter({ value }: { value: number }) {
  return (
    <span
      role="progressbar"
      aria-label="전송 진행률"
      aria-valuenow={value}
      className="meter"
    >
      <i
        style={{
          transform: "scaleX(" + Math.min(1, Math.max(0, value / 100)) + ")",
        }}
      />
    </span>
  );
}

// Only decorate new rows from a continuous live stream. Snapshots, jumps,
// older pages and reconnect replays never opt in. No per-post timer.
export function useArrival(
  list: React.RefObject<HTMLDivElement | null>,
  rows: Post[],
  live: boolean,
  scope: string,
) {
  const last = useRef({ scope: "", seq: 0, ready: false });
  useLayoutEffect(() => {
    const prev = last.current;
    last.current = { scope, seq: rows.at(-1)?.created_seq || 0, ready: live };
    const el = list.current;
    if (
      !el ||
      !live ||
      !motionEnabled() ||
      prev.scope !== scope ||
      (!prev.ready && el.closest("dialog"))
    )
      return;
    const entering = rows.slice(-3).filter((p) => p.created_seq > prev.seq);
    for (const p of entering) {
      const node = el.querySelector<HTMLElement>('[data-post="' + p.id + '"]');
      if (node) node.dataset.arrival = "yes";
    }
  }, [rows, live, scope]);
}

export function clearArrival(e: React.AnimationEvent) {
  if (e.animationName === "arrive")
    delete (e.target as HTMLElement).dataset.arrival;
}

// Native modal dialogs can be siblings or descendants in the DOM.
// Track showModal order, independent of document order.
const dialogs: HTMLDialogElement[] = [];
// One held edge for the entire wheel gesture. Compress inward by at most
// five pixels so the transformed content never grows the scroll range.
let held: HTMLElement | undefined;
let release: number | undefined;
const detached = new MutationObserver(() => {
  if (!held?.isConnected) clearStretch();
});
function clearStretch() {
  clearTimeout(release);
  detached.disconnect();
  if (held) delete held.dataset.edge;
  held = undefined;
}
function holdStretch(node: HTMLElement, edge: string) {
  if (held !== node || held.dataset.edge !== edge) {
    clearStretch();
    held = node;
    node.style.transformOrigin =
      edge === "top" ? "center bottom" : "center top";
    node.style.setProperty(
      "--edge-scale",
      String(1 - Math.min(0.009, 5 / Math.max(node.offsetHeight, 1))),
    );
    node.dataset.edge = edge;
    detached.observe(document.body, { childList: true, subtree: true });
  }
  clearTimeout(release);
  release = window.setTimeout(clearStretch, 180);
}
const watchers = new Set<() => void>();
const moved = () => watchers.forEach((fn) => fn());
export const watchModals = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};
// The panel in front, passing over menus, questions and pictures.
export const topPanel = () =>
  dialogs
    .filter((el) => el.matches(".conversationModal,.panel:not(.confirmDialog)"))
    .at(-1);
export function trackModal(el: HTMLDialogElement) {
  clearStretch();
  dialogs.at(-1)?.removeAttribute("data-top");
  dialogs.push(el);
  el.setAttribute("data-top", "");
  function wheel(e: WheelEvent) {
    if (e.target instanceof Element && e.target.closest("dialog") !== el)
      return;
    e.stopPropagation();
    if (dialogs.at(-1) !== el || el.dataset.leaving) {
      e.preventDefault();
      return;
    }
    if (e.target === el) {
      const r = el.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      ) {
        e.preventDefault();
        return;
      }
    }
    scrollWheel(e, el);
  }
  el.addEventListener("wheel", wheel, { passive: false });
  moved();
  return () => {
    clearStretch();
    el.removeEventListener("wheel", wheel);
    dialogs.splice(dialogs.indexOf(el), 1);
    el.removeAttribute("data-top");
    dialogs.at(-1)?.setAttribute("data-top", "");
    moved();
  };
}

function scrollWheel(e: WheelEvent, boundary: HTMLElement) {
  if (e.ctrlKey || !(e.target instanceof Element)) return;
  const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
  const delta = horizontal ? e.deltaX || e.deltaY : e.deltaY;
  if (!delta) return;
  for (let node: Element | null = e.target; node; node = node.parentElement) {
    const size = horizontal
      ? node.scrollWidth - node.clientWidth
      : node.scrollHeight - node.clientHeight;
    if (size > 0) {
      const style = getComputedStyle(node);
      if (
        /^(auto|scroll)$/.test(horizontal ? style.overflowX : style.overflowY)
      ) {
        const pos = horizontal ? node.scrollLeft : node.scrollTop;
        if (delta < 0 ? pos > 0 : pos < size - 1) return;
        e.preventDefault();
        if (
          horizontal ||
          !motionEnabled() ||
          document.documentElement.hasAttribute("data-still")
        )
          return;
        const content = node.querySelector<HTMLElement>(
          ":scope > .stretchBody",
        );
        if (content) holdStretch(content, delta < 0 ? "top" : "bottom");
        return;
      }
    }
    if (node === boundary) break;
  }
  e.preventDefault();
}
