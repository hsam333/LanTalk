import { desktop, type Selection } from "./transport";

// Central drag-and-drop bridge. Registered once for the app's lifetime
// (see src.tsx). Individual drop zones register/unregister themselves
// with registerDropTarget instead of touching Wails' runtime.OnFileDrop,
// which must never be called again after startup (see F-53 spec §1-3).

export type DropItem = File | Selection;
export type DropTarget = {
  element: HTMLElement;
  accept: (items: DropItem[], skippedFolders?: number) => void;
  onError?: (message: string) => void;
  onHover?: (active: boolean) => void;
  disabled?: () => boolean;
};

const targets = new Set<DropTarget>();

export function registerDropTarget(t: DropTarget) {
  targets.add(t);
  return () => {
    targets.delete(t);
    if (hovered === t) setHover(null);
  };
}

function topModal(): HTMLElement | null {
  const open = document.querySelectorAll<HTMLElement>("dialog[open]");
  return open.length ? open[open.length - 1] : null;
}

function findTarget(x: number, y: number): DropTarget | null {
  const cx = Math.max(0, Math.min(window.innerWidth - 1, x));
  const cy = Math.max(0, Math.min(window.innerHeight - 1, y));
  const el = document.elementFromPoint(cx, cy);
  if (!el) return null;
  const modal = topModal();
  let best: DropTarget | null = null;
  for (const t of targets) {
    if (t.disabled?.()) continue;
    if (!t.element.isConnected || !t.element.contains(el)) continue;
    if (modal && !modal.contains(t.element)) continue;
    if (!best || best.element.contains(t.element)) best = t;
  }
  return best;
}

let hovered: DropTarget | null = null;
function setHover(t: DropTarget | null) {
  if (t === hovered) return;
  hovered?.onHover?.(false);
  hovered = t;
  hovered?.onHover?.(true);
}

function cancel(items: DropItem[]) {
  if (!desktop) return;
  for (const it of items)
    if (!(it instanceof File) && it.Key) void desktop.CancelTransfer(it.Key);
}

function dispatch(
  x: number,
  y: number,
  items: DropItem[],
  skipped = 0,
) {
  if (!items.length) {
    if (skipped > 0)
      findTarget(x, y)?.onError?.(
        "폴더는 첨부할 수 없습니다. 파일만 끌어 놓으세요.",
      );
    return;
  }
  const t = findTarget(x, y);
  if (t) t.accept(items, skipped);
  else cancel(items);
}

let initialized = false;
export function initDrop() {
  if (initialized) return;
  initialized = true;
  window.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setHover(findTarget(e.clientX, e.clientY));
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) setHover(null);
  });
  window.addEventListener("dragend", () => setHover(null));
  window.addEventListener("blur", () => setHover(null));
  window.addEventListener("drop", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    setHover(null);
    // Folders cannot be attached; they are counted so the composer can say so.
    // Fail soft: a browser without webkitGetAsEntry just attaches what it has.
    let skipped = 0;
    const entries = Array.from(e.dataTransfer.items || []).filter(
      (it) => it.kind === "file",
    );
    const isDir = (it: DataTransferItem) => {
      try {
        return (
          (it as any).webkitGetAsEntry?.()?.isDirectory === true
        );
      } catch {
        return false;
      }
    };
    const dirs = entries.map(isDir);
    skipped = dirs.filter(Boolean).length;
    let files =
      skipped > 0
        ? entries
            .filter((_, i) => !dirs[i])
            .map((it) => it.getAsFile())
            .filter((f): f is File => f instanceof File)
        : Array.from(e.dataTransfer.files || []).filter(
            (f): f is File => f instanceof File,
          );
    if (!files.length && !skipped)
      files = entries
        .map((it) => it.getAsFile())
        .filter((f): f is File => f instanceof File);
    const x = Math.round(e.clientX),
      y = Math.round(e.clientY);
    if (desktop) {
      try {
        const bridge = (window as any).chrome?.webview;
        if (!bridge?.postMessageWithAdditionalObjects)
          throw Error("unsupported");
        bridge.postMessageWithAdditionalObjects(`file:drop:${x}:${y}`, files);
      } catch {
        findTarget(x, y)?.onError?.(
          "현재 WebView2 환경에서 파일 끌어 놓기를 지원하지 않습니다. 📎 버튼으로 첨부하거나 고정(fixed) 패키지를 사용하세요.",
        );
      }
      return;
    }
    dispatch(x, y, files, skipped);
  });
  if (desktop) {
    const runtime = (window as any).runtime;
    runtime?.EventsOn(
      "lm:drop",
      (x: number, y: number, items: Selection[], skipped = 0) => {
        setHover(null);
        dispatch(x, y, items || [], skipped);
      },
    );
  }
}
