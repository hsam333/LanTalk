import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Camera,
  Circle,
  ClipboardCopy,
  Crop,
  Download,
  Eraser,
  ImagePlus,
  MousePointer2,
  Paperclip,
  Pencil,
  Redo2,
  RotateCcw,
  ScreenShare,
  Square,
  Type,
  Undo2,
  Grid2x2,
} from "lucide-react";
import { Modal } from "./ui";
import { desktop } from "./transport";
import {
  HistoryStack,
  exportSceneToBlob,
  renderScene,
  type CanvasElement,
  type Rect,
} from "./canvasEngine";
import { CanvasStage, StrokeControls, type Tool } from "./canvasStage";

// Takes a picture of the screen (or an image you bring), lets you crop, blur
// and mark it up, then hands the PNG to the message box as an ordinary file.

const MAX_SIDE = 8000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type State = { base: HTMLCanvasElement; els: CanvasElement[] };

function toCanvas(source: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  c.getContext("2d")!.drawImage(source, 0, 0, c.width, c.height);
  return c;
}
function loadImage(src: string): Promise<HTMLCanvasElement> {
  return new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => ok(toCanvas(img, img.naturalWidth, img.naturalHeight));
    img.onerror = () => no(Error("이미지를 읽을 수 없습니다."));
    img.src = src;
  });
}
function readBlob(blob: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(blob);
  return loadImage(url).finally(() => URL.revokeObjectURL(url));
}

const TOOLS: { id: Tool; name: string; icon: React.ReactNode }[] = [
  { id: "select", name: "선택", icon: <MousePointer2 /> },
  { id: "crop", name: "자르기", icon: <Crop /> },
  { id: "mosaic", name: "모자이크", icon: <Grid2x2 /> },
  { id: "rect", name: "사각형", icon: <Square /> },
  { id: "ellipse", name: "원", icon: <Circle /> },
  { id: "arrow", name: "화살표", icon: <ArrowUpRight /> },
  { id: "pen", name: "펜", icon: <Pencil /> },
  { id: "text", name: "텍스트", icon: <Type /> },
];

export function ScreenCapture({
  close,
  add,
  action = "채팅에 첨부",
}: {
  close: () => void;
  // The attach of whatever opened this: a standard encrypted upload. A
  // rejection keeps the picture here, with the reason.
  add: (files: File[]) => Promise<unknown>;
  action?: string;
}) {
  const first = useRef<HTMLCanvasElement | null>(null);
  const hist = useRef<HistoryStack<State> | null>(null);
  const [, tick] = useState(0);
  const [st, setSt] = useState<State | null>(null);
  const [els, setEls] = useState<CanvasElement[]>([]);
  const [tool, setTool] = useState<Tool>("arrow");
  const [color, setColor] = useState("#dc2626");
  const [width, setWidth] = useState(1);
  const [selected, select] = useState("");
  const [crop, setCrop] = useState<Rect | null>(null);
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, fail] = useState("");
  const [note, say] = useState("");
  const file = useRef<HTMLInputElement>(null);

  function start(base: HTMLCanvasElement) {
    first.current = base;
    hist.current = new HistoryStack<State>({ base, els: [] });
    setSt({ base, els: [] });
    setEls([]);
    setCrop(null);
    select("");
    fail("");
    say("");
    tick((n) => n + 1);
  }
  async function guard(job: () => Promise<void>) {
    setBusy(true);
    fail("");
    try {
      await job();
    } catch (e) {
      fail(message(e));
    } finally {
      setBusy(false);
    }
  }
  const fromBlob = (b: Blob) => guard(async () => start(await readBlob(b)));
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      const f = Array.from(e.clipboardData?.files || []).find((x) => x.type.startsWith("image/"));
      if (f) {
        e.preventDefault();
        void fromBlob(f);
      }
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, []);

  const nativeShot = () =>
    guard(async () => {
      const r = await desktop!.CaptureScreen!(hide);
      start(await loadImage(r.data_url));
    });
  const shareShot = () =>
    guard(async () => {
      if (!navigator.mediaDevices?.getDisplayMedia) throw Error("이 브라우저는 화면 공유 캡처를 지원하지 않습니다. 이미지를 불러오거나 붙여넣으세요.");
      let stream: MediaStream | undefined;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const video = document.createElement("video");
        video.muted = true;
        video.srcObject = stream;
        await video.play();
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        if (!video.videoWidth) throw Error("화면을 가져오지 못했습니다.");
        start(toCanvas(video, video.videoWidth, video.videoHeight));
      } finally {
        stream?.getTracks().forEach((t) => t.stop());
      }
    });

  const present = st;
  const scale = present ? Math.max(1, present.base.width / 1000) : 1;
  function change(next: CanvasElement[], commit: boolean) {
    setEls(next);
    if (commit && present && hist.current) {
      hist.current.push({ base: present.base, els: next });
      tick((n) => n + 1);
    }
  }
  function restore(s: State) {
    setSt(s);
    setEls(s.els);
    setCrop(null);
    select("");
    tick((n) => n + 1);
  }
  const redraw = () => {
    if (!present) throw Error("이미지가 없습니다.");
    return exportSceneToBlob(els, { width: present.base.width, height: present.base.height, background: present.base });
  };
  async function applyCrop() {
    if (!present || !crop) return;
    const x = Math.max(0, Math.round(crop.x)), y = Math.max(0, Math.round(crop.y));
    const w = Math.min(present.base.width - x, Math.round(crop.w)), h = Math.min(present.base.height - y, Math.round(crop.h));
    if (w < 8 || h < 8) return fail("자를 영역이 너무 작습니다.");
    const flat = document.createElement("canvas");
    flat.width = present.base.width;
    flat.height = present.base.height;
    renderScene(flat.getContext("2d", { willReadFrequently: true })!, els, { width: flat.width, height: flat.height, background: present.base });
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    out.getContext("2d")!.drawImage(flat, x, y, w, h, 0, 0, w, h);
    const next: State = { base: out, els: [] };
    hist.current!.push(next);
    restore(next);
    say("잘랐습니다.");
  }
  // Korean time, as everywhere else a time is shown.
  const stamp = () => "캡처-" + new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 19).replace(/[T:]/g, "-");
  async function attach() {
    await guard(async () => {
      const blob = await redraw();
      await add([new File([blob], stamp() + ".png", { type: "image/png" })]);
      close();
    });
  }
  async function copy() {
    await guard(async () => {
      const blob = await redraw();
      if (!navigator.clipboard || typeof ClipboardItem === "undefined") throw Error("클립보드 복사를 지원하지 않습니다. PNG 저장을 사용하세요.");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      say("클립보드에 복사했습니다.");
    });
  }
  async function save() {
    await guard(async () => {
      const url = URL.createObjectURL(await redraw());
      const a = document.createElement("a");
      a.href = url;
      a.download = stamp() + ".png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    });
  }

  return (
    <Modal
      label="화면 캡처"
      className="panel chatExtra captureEditor"
      close={close}
      title="화면 캡처"
      foot={
        <>
          {err ? (
            <small role="alert" className="footNote refused">{err}</small>
          ) : (
            note && <small role="status" className="footNote">{note}</small>
          )}
          {present ? (
            <>
              <button type="button" disabled={busy} onClick={() => void copy()}>
                <ClipboardCopy /> 클립보드 복사
              </button>
              <button type="button" disabled={busy} onClick={() => void save()}>
                <Download /> PNG 저장
              </button>
              <button type="button" className="solid" disabled={busy} onClick={() => void attach()}>
                <Paperclip /> {action}
              </button>
            </>
          ) : (
            <button type="button" data-dismiss onClick={close}>
              닫기
            </button>
          )}
        </>
      }
    >
      <div className="captureSource">
        {desktop?.CaptureScreen && (
          <>
            <button type="button" data-focus disabled={busy} onClick={() => void nativeShot()}>
              <Camera /> 화면 캡처
            </button>
            <label className="check">
              <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
              <span>캡처 시 창 숨기기</span>
            </label>
          </>
        )}
        {!desktop && (
          <button type="button" data-focus disabled={busy} onClick={() => void shareShot()}>
            <ScreenShare /> 화면 공유 캡처
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => file.current?.click()}>
          <ImagePlus /> 이미지 불러오기
        </button>
        <input
          ref={file}
          hidden
          type="file"
          accept="image/*"
          aria-label="캡처할 이미지 파일"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void fromBlob(f);
          }}
        />
        <small>Ctrl+V로 클립보드 이미지를 붙여넣을 수도 있습니다.</small>
      </div>
      {present ? (
        <>
          <div className="boardTools" role="toolbar" aria-label="편집 도구">
            {TOOLS.map((t) => (
              <button
                type="button"
                key={t.id}
                aria-label={t.name}
                title={t.name}
                aria-pressed={tool === t.id}
                onClick={() => { setTool(t.id); if (t.id !== "crop") setCrop(null); }}
              >
                {t.icon}
              </button>
            ))}
            {tool === "crop" && (
              <button type="button" disabled={!crop || crop.w < 8 || crop.h < 8} onClick={() => void applyCrop()}>
                자르기 적용
              </button>
            )}
            <StrokeControls
              color={color}
              width={width}
              widths={[1, 2, 4]}
              setColor={setColor}
              setWidth={setWidth}
            />
            <button type="button" aria-label="실행 취소" disabled={!hist.current?.canUndo} onClick={() => restore(hist.current!.undo())}>
              <Undo2 />
            </button>
            <button type="button" aria-label="다시 실행" disabled={!hist.current?.canRedo} onClick={() => restore(hist.current!.redo())}>
              <Redo2 />
            </button>
            <button type="button" onClick={() => { const b = first.current!; hist.current!.push({ base: b, els: [] }); restore({ base: b, els: [] }); }}>
              <RotateCcw /> 초기화
            </button>
          </div>
          <CanvasStage
            label="캡처 편집 캔버스"
            width={present.base.width}
            height={present.base.height}
            base={present.base}
            elements={els}
            tool={tool}
            color={color}
            strokeW={Math.round(width * 3 * scale)}
            selected={selected}
            select={select}
            change={change}
            crop={crop}
            setCrop={setCrop}
            fontSize={Math.round(24 * scale)}
            block={Math.max(8, Math.round(12 * scale))}
          />
        </>
      ) : (
        <p className="emptyState">
          <Eraser /> 캡처하거나 이미지를 불러오면 여기서 편집할 수 있습니다.
        </p>
      )}
    </Modal>
  );
}
