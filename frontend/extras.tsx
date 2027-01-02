import React, {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Meter, motionEnabled } from "./motion";
import { Download, FileSearch, Paperclip, X, ZoomIn, ZoomOut } from "lucide-react";
import {
  desktop,
  request,
  type FileMeta,
  type Profile,
  monitor,
  type Selection,
} from "./transport";

import { isTextFile } from "./codeHighlight";
import { TextViewer } from "./codeView";
import { bytes } from "./fileManager";
import { Modal } from "./ui";
import { registerDropTarget } from "./drop";
import { Uploads } from "./uploads";
// One request per file while it is in flight, so the same picture shown twice
// (a chat, a thread, the file browser) is asked for once. An entry leaves the
// map the moment it settles, and a sign-out or unmount empties it.
const previews = new Map<string, Promise<string>>();
export const clearPreviewFlights = () => previews.clear();
export function previewUrl(id: string) {
  let flight = previews.get(id);
  if (!flight) {
    flight = desktop!.Preview(id);
    previews.set(id, flight);
    const done = () => {
      if (previews.get(id) === flight) previews.delete(id);
    };
    flight.then(done, done);
  }
  return flight;
}
export function Preview({ file: f }: { file: FileMeta }) {
  const ref = useRef<HTMLImageElement>(null);
  const [src, set] = useState("");
  // A picture that is not there yet fades in; one that is, does not blink.
  // data-ready is set on the element itself, never through a redraw.
  const [fade] = useState(() => motionEnabled());
  const settle = (el: HTMLImageElement | null) => {
    if (el) el.dataset.ready = "yes";
  };
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        previewUrl(f.id)
          .then((url) => {
            if (live) set(url);
          })
          .catch(() => {});
      }
    });
    observer.observe(ref.current!);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [f.id]);
  return (
    <img
      ref={(el) => {
        ref.current = el;
        if (el?.complete && el.naturalWidth) settle(el);
      }}
      draggable={false}
      loading="lazy"
      data-fade={fade || undefined}
      onLoad={(e) => settle(e.currentTarget)}
      onError={(e) => settle(e.currentTarget)}
      src={desktop ? src || undefined : "/api/v1/files/" + f.id + "/preview"}
      alt={f.name}
    />
  );
}
// The stored original of a wiki image. The preview stays in place until it has
// arrived, and for good when it is too large or fails.
function Original({ file, page }: { file: FileMeta; page: string }) {
  const [src, set] = useState(""),
    [ready, done] = useState(false);
  useEffect(() => {
    let live = true;
    if (desktop)
      desktop
        .WikiOriginalImage(page, file.id)
        .then((url) => live && set(url))
        .catch(() => {});
    else
      set(
        "/api/v1/wiki/" +
          (page && "pages/" + page + "/") +
          "files/" +
          file.id +
          "/original",
      );
    return () => {
      live = false;
    };
  }, [page, file.id]);
  return (
    <>
      {!ready && <Preview file={file} />}
      {src && (
        <img
          draggable={false}
          hidden={!ready}
          src={src}
          alt={file.name}
          onLoad={() => done(true)}
          onError={() => set("")}
        />
      )}
    </>
  );
}
export function Viewer({
  files,
  start,
  close,
  page,
}: {
  files: FileMeta[];
  start: number;
  close: () => void;
  page?: string; // wiki page of the files: shows originals
}) {
  const [i, index] = useState(start),
    [zoom, scale] = useState(1);
  const box = useRef<HTMLDivElement>(null),
    drag = useRef({ x: 0, y: 0 });
  function step(delta: number) {
    index((n) => (n + files.length + delta) % files.length);
    scale(1);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [files.length]);
  React.useLayoutEffect(() => {
    const el = box.current!;
    el.scrollTo(
      (el.scrollWidth - el.clientWidth) / 2,
      (el.scrollHeight - el.clientHeight) / 2,
    );
  }, [zoom, i]);
  // Consume zoom on the image surface before the dialog isolates wheel events.
  useEffect(() => {
    const el = box.current!;
    function wheel(e: WheelEvent) {
      if (!el.closest("dialog[data-top]") || !e.deltaY) return;
      e.preventDefault();
      e.stopPropagation();
      scale((current) =>
        Math.max(0.5, Math.min(4, current + (e.deltaY > 0 ? -0.5 : 0.5))),
      );
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  // Only on close: the next original already cancels the one before it.
  useEffect(
    () => () => {
      if (desktop && page !== undefined)
        void desktop.CancelWikiOriginalImage().catch(() => {});
    },
    [page],
  );
  const file = files[i];
  return (
    <Modal className="lightbox" label="사진 보기" close={close}>
      <header>
        <button
          onClick={() => step(-1)}
          aria-label="이전 사진"
          title="이전 사진 (←)"
          disabled={files.length <= 1}
        >
          ‹
        </button>
        {i + 1}/{files.length}
        <button
          onClick={() => step(1)}
          aria-label="다음 사진"
          title="다음 사진 (→)"
          disabled={files.length <= 1}
        >
          ›
        </button>
        <button
          aria-label="축소"
          title="축소"
          disabled={zoom <= 0.5}
          onClick={() => scale(Math.max(0.5, zoom - 0.5))}
        >
          <ZoomOut />
        </button>
        {zoom}×
        <button
          aria-label="확대"
          title="확대"
          disabled={zoom >= 4}
          onClick={() => scale(Math.min(4, zoom + 0.5))}
        >
          <ZoomIn />
        </button>
        <button data-dismiss aria-label="닫기" onClick={close}>
          <X />
        </button>
      </header>
      <div
        className="pan"
        ref={box}
        style={{ cursor: zoom > 1 ? "grab" : "default" }}
        onDoubleClick={() => scale(zoom === 1 ? 2 : 1)}
        onPointerDown={(e) => {
          if (zoom <= 1 || e.button !== 0) return;
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX + el.scrollLeft,
            y: e.clientY + el.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          const el = e.currentTarget;
          if (el.hasPointerCapture(e.pointerId))
            el.scrollTo(drag.current.x - e.clientX, drag.current.y - e.clientY);
        }}
      >
        <div
          style={{
            width: zoom * 100 + "%",
            height: zoom * 100 + "%",
            margin: "auto",
          }}
        >
          {page === undefined ? (
            <Preview key={file.id} file={file} />
          ) : (
            <Original key={file.id} file={file} page={page} />
          )}
        </div>
      </div>
      <Attachment key={file.id} file={file} />
    </Modal>
  );
}
export function Attachments({ files }: { files: FileMeta[] }) {
  const [index, set] = useState(-1);
  const active = files.filter((f) => !f.deleted);
  const deleted = files.length - active.length;
  const images = active.filter((f) => f.preview);
  return (
    <>
      {images.length > 1 && (
        <small>
          사진 {images.length}장 ·{" "}
          {bytes(images.reduce((s, f) => s + f.size, 0))}
        </small>
      )}
      {!!images.length && (
        <div
          className="gallery"
          style={{
            gridTemplateColumns:
              "repeat(" +
              (images.length === 1 ? 1 : images.length <= 4 ? 2 : 3) +
              ",1fr)",
          }}
        >
          {images.slice(0, 9).map((f, i) => (
            <button className="thumb" key={f.id} onClick={() => set(i)}>
              <Preview file={f} />
              {i === 8 && images.length > 9 && <b>+{images.length - 9}</b>}
            </button>
          ))}
        </div>
      )}
      {active
        .filter((f) => !f.preview || images.length === 1)
        .map((f) => (
          <Attachment key={f.id} file={f} />
        ))}
      {deleted > 0 && (
        <span className="deletedFile">
          삭제된 파일입니다.{deleted > 1 && " (" + deleted + "개)"}
        </span>
      )}
      {images[index] && (
        <Viewer
          key={images.map((f) => f.id).join()}
          files={images}
          start={index}
          close={() => set(-1)}
        />
      )}
    </>
  );
}
export function Attachment({
  file: f,
  compact,
}: {
  file: FileMeta;
  // For rows that already show the name and size.
  compact?: boolean;
}) {
  const [err, error] = useState(""),
    [reading, read] = useState(false);
  const url = "/api/v1/files/" + f.id;
  const label = (
    <>
      <Download />
      {compact ? "다운로드" : f.name + " · " + bytes(f.size)}
    </>
  );
  const named = compact ? f.name + " 다운로드" : undefined;
  const [percent, show] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  async function download() {
    const id = crypto.randomUUID(),
      controller = new AbortController();
    abort.current = controller;
    error("");
    show(0);
    try {
      if (!desktop) {
        const handle = await (window as any).showSaveFilePicker({
          suggestedName: f.name,
        });
        const signal = controller.signal;
        signal.throwIfAborted();
        const response = await fetch(url, { signal });
        if (!response.ok || !response.body)
          throw Error("파일을 열 수 없습니다.");
        const out = await handle.createWritable();
        let n = 0;
        const counter = new TransformStream<Uint8Array, Uint8Array>({
          transform(bytes, sink) {
            n += bytes.byteLength;
            show(Math.min(99, Math.floor((n * 100) / Math.max(1, f.size))));
            sink.enqueue(bytes);
          },
          flush() {
            if (n !== f.size) throw Error("파일 크기가 일치하지 않습니다.");
          },
        });
        await response.body.pipeThrough(counter).pipeTo(out, { signal });
        return;
      }
      await monitor(id, controller.signal, show, () =>
        desktop!.Download(f.id, f.name, id, f.size),
      );
    } catch (e) {
      error(controller.signal.aborted ? "저장을 취소했습니다." : String(e));
    } finally {
      show(null);
      abort.current = null;
    }
  }
  const save =
    desktop || percent !== null ? (
      percent === null ? (
        <button aria-label={named} onClick={download}>
          {label}
        </button>
      ) : (
        <button onClick={() => abort.current?.abort()}>
          {percent}% · {compact ? "취소" : "저장 취소"}
          <Meter value={percent} />
        </button>
      )
    ) : (
      <>
        <a href={url} download={f.name} aria-label={named}>
          {label}
        </a>
        {!compact && "showSaveFilePicker" in window && (
          <button onClick={download}>다른 이름으로 저장</button>
        )}
      </>
    );
  return (
    <div className="attachment">
      {save}
      {!compact && !f.deleted && isTextFile(f) && (
        <button
          type="button"
          className="peek"
          aria-label={f.name + " 내용 보기"}
          title="내용 보기"
          onClick={() => read(true)}
        >
          <FileSearch />
          내용 보기
        </button>
      )}
      {err && <small role="alert">{err}</small>}
      {reading && <TextViewer file={f} close={() => read(false)} />}
    </div>
  );
}
export function Typing({ id }: { id: string }) {
  const [name, set] = useState("");
  useEffect(() => {
    let timer = 0;
    function receive(e: Event) {
      const f = (e as CustomEvent).detail;
      if (document.hidden || f.channel_id !== id) return;
      clearTimeout(timer);
      set(f.name);
      timer = window.setTimeout(() => set(""), 4000);
    }
    const reset = () => {
      clearTimeout(timer);
      set("");
    };
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("lm-typing", receive);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("lm-typing", receive);
    };
  }, [id]);
  return (
    <small className="typing" aria-live="polite">
      {name && (
        <>
          {name} 님이 입력 중
          <span aria-hidden="true" className="wave">
            <i />
            <i />
            <i />
          </span>
        </>
      )}
    </small>
  );
}

export function useAttachments(
  cid: string,
  locked: boolean,
  scope?: string,
  // A wider drop zone that replaces the input box, such as the whole chat.
  dropArea?: React.RefObject<HTMLElement | null>,
  // Attachments that outlive this input. Without it they end with the input.
  kept?: Uploads,
  // Called with what a drag and drop delivered.
  dropped?: (files: FileMeta[]) => void,
) {
  const [own] = useState(() => kept || new Uploads(cid, scope));
  const box = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null);
  const up = kept || own;
  // The calendar can move its new entry to another room until it holds files.
  if (!kept) Object.assign(own, { cid, scope });
  useSyncExternalStore(up.subscribe, up.snapshot);
  const [folded, fold] = useState(false),
    [hover, hovering] = useState(false);
  useEffect(
    () => () => {
      if (!kept) void own.dispose();
    },
    [],
  );
  const { files, loading } = up;
  async function add(items?: (File | Selection)[], skipped = 0) {
    return locked ? [] : await up.add(items, skipped);
  }
  const drop = useRef<(items: (File | Selection)[], skipped?: number) => void>(
    () => {},
  );
  drop.current = (items, skipped) =>
    void add(items, skipped).then((files) => dropped?.(files));
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  // Exactly one target per composer. It reads the latest state through refs,
  // so typing or a changed lock never registers it again.
  useEffect(() => {
    const wide = dropArea?.current;
    const element = wide || box.current;
    if (!element) return;
    const release = registerDropTarget({
      element,
      accept: (items, skipped) => void drop.current(items, skipped),
      onError: (message) => up.fail(message),
      onHover: (active) =>
        wide ? wide.classList.toggle("dropping", active) : hovering(active),
      disabled: () => lockedRef.current,
    });
    return () => {
      release();
      wide?.classList.remove("dropping");
    };
  }, []);
  return {
    files,
    loading,
    drag: hover,
    clear: () => up.clear(),
    box,
    add,
    picker: (
      <>
        <button
          type="button"
          aria-label="파일 첨부"
          disabled={locked || loading}
          onClick={() => (desktop ? void add() : input.current?.click())}
        >
          <Paperclip />
        </button>
        <input
          hidden
          type="file"
          multiple
          ref={input}
          onChange={(e) => {
            void add(Array.from(e.target.files || []));
            e.target.value = "";
          }}
        />
      </>
    ),
    // Transfer progress and errors, for a screen that lists the files itself.
    progress: (
      <section className="chips">
        {loading && (
          <small className="progressText" role="status">
            {up.status}
            <Meter value={up.percent} />
            <button type="button" onClick={up.cancel}>
              전송 취소
            </button>
          </small>
        )}
        {up.error && <small role="alert">{up.error}</small>}
        {up.notice && !up.error && (
          <small className="uploadNotice" role="status">
            {up.notice}
          </small>
        )}
      </section>
    ),
    remove: (f: FileMeta) => up.remove(f),
    chips: (
      <>
        {!!files.length && (
          <section className="summaryBar">
            <span>첨부 {files.length} / 100개</span>
            <button type="button" onClick={() => fold(!folded)}>
              {folded ? "펼치기" : "접기"}
            </button>
            <button
              type="button"
              disabled={loading || locked}
              onClick={() => void up.removeAll()}
            >
              전체 제거
            </button>
          </section>
        )}
        <section className="chips">
          {!folded &&
            files.map((f) => (
              <button
                type="button"
                key={f.id}
                disabled={locked || loading}
                onClick={() => up.remove(f)}
              >
                {f.name}
                <X />
              </button>
            ))}
          {loading && (
            <small className="progressText" role="status">
              {up.status}
              <Meter value={up.percent} />
              <button type="button" onClick={up.cancel}>
                전송 취소
              </button>
            </small>
          )}
          {up.error && <small role="alert">{up.error}</small>}
          {up.notice && !up.error && (
            <small className="uploadNotice" role="status">
              {up.notice}
            </small>
          )}
        </section>
      </>
    ),
  };
}

export function useMention(
  me: string,
  id: string,
  text: string,
  insert: (value: string, at: number) => void,
) {
  const [members, set] = useState<Profile[]>([]),
    [index, focus] = useState(0),
    [cursor, move] = useState(-1);
  const match =
    cursor >= 0 &&
    text.slice(0, cursor).match(/(?:^|\s)@([a-z0-9_.가-힣ㄱ-ㅎㅏ-ㅣ-]*)$/i);
  const open = !!match;
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    request("channels/" + id + "/members")
      .then((m) => {
        if (!cancelled) set(m);
      })
      .catch(() => set([]));
    return () => {
      cancelled = true;
      set([]);
    };
  }, [id, open]);
  const list = match
    ? members
        .filter(
          (m) =>
            m.id !== me &&
            (m.username.toLowerCase().startsWith(match[1].toLowerCase()) ||
              m.display_name.toLowerCase().includes(match[1].toLowerCase())),
        )
        .slice(0, 6)
    : [];
  function pick(p: Profile) {
    if (!match) return;
    const start = text.slice(0, cursor - match[1].length) + p.username + " ";
    insert(start + text.slice(cursor), start.length);
    move(-1);
  }
  return {
    update: (n: number) => {
      move(n);
      focus(0);
    },
    handle: (k: string) => {
      if (!list.length) return false;
      if (k === "Escape") move(-1);
      else if (k === "Enter" || k === "Tab") pick(list[index] || list[0]);
      else if (k === "ArrowDown" || k === "ArrowUp")
        focus(
          (index + (k === "ArrowDown" ? 1 : -1) + list.length) % list.length,
        );
      else return false;
      return true;
    },
    menu: list.length > 0 && (
      <section className="suggest">
        {list.map((p, i) => (
          <button
            key={p.id}
            aria-pressed={i === index}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(p)}
          >
            {p.display_name} @{p.username}
          </button>
        ))}
      </section>
    ),
  };
}
