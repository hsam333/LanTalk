import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Circle,
  Copy,
  Diamond,
  Download,
  Grid3x3,
  ImagePlus,
  Lock,
  MousePointer2,
  MoveUpRight,
  Pencil,
  PenTool,
  Plus,
  Redo2,
  Save,
  Send,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import { Modal, Segments, useConfirm, RadioChips, walkChoices } from "./ui";
import { usePrefs } from "./settings";
import {
  request,
  upload,
  type Channel,
  type FileMeta,
  type Whiteboard,
  type WhiteboardSummary,
} from "./transport";
import {
  HistoryStack,
  exportSceneToBlob,
  parseBoard,
  serializeBoard,
  type CanvasElement,
} from "./canvasEngine";
import { CanvasStage, StrokeControls, type Tool } from "./canvasStage";
import { OfflineBar, RoomTargets, SyncState, ToolWinBar, useSync } from "./popup";
import "./workspace.css";
import "./phase4.css";

// An offline whiteboard: shapes, pen, notes and text on one canvas, saved as an
// encrypted board that is private to you or shared with a room. It has a window
// of its own, so a picture goes to a conversation straight from here.

const W = 1600, H = 1000;
const MAX_BYTES = 1048576, MAX_BODY = 1056768;
const message = (e: unknown) =>
  e instanceof TypeError && /fetch/i.test(e.message)
    ? "서버에 연결할 수 없습니다. 연결된 뒤 다시 시도하세요."
    : e instanceof Error
      ? e.message
      : String(e);
const bytes = (s: string) => new TextEncoder().encode(s).length;

const TOOLS: { id: Tool; name: string; key: string; icon: React.ReactNode }[] = [
  { id: "select", name: "선택", key: "V", icon: <MousePointer2 /> },
  { id: "rect", name: "사각형", key: "R", icon: <Square /> },
  { id: "ellipse", name: "원", key: "O", icon: <Circle /> },
  { id: "diamond", name: "마름모", key: "D", icon: <Diamond /> },
  { id: "arrow", name: "화살표", key: "A", icon: <MoveUpRight /> },
  { id: "pen", name: "펜", key: "P", icon: <Pencil /> },
  { id: "sticky", name: "스티키", key: "S", icon: <StickyNote /> },
  { id: "text", name: "텍스트", key: "T", icon: <Type /> },
];

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => no(Error("이미지를 읽을 수 없습니다."));
    img.src = src;
  });
}
// The background image, fitted inside the board on white.
function fitted(img: HTMLImageElement | null): HTMLCanvasElement | null {
  if (!img) return null;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  const s = Math.min(W / img.width, H / img.height);
  ctx.drawImage(img, (W - img.width * s) / 2, (H - img.height * s) / 2, img.width * s, img.height * s);
  return c;
}
// Keeps a pasted picture small enough for a board (the whole board is 1 MiB).
async function shrink(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await load(url);
    const s = Math.min(1, 1000 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * s));
    c.height = Math.max(1, Math.round(img.height * s));
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/jpeg", 0.7);
    if (data.length > 600000) throw Error("배경 이미지가 너무 큽니다. 더 작은 이미지를 사용하세요.");
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Draft = { id: string; scope: "personal" | "channel"; channel_id: string; title: string; updated_at: number };
const blank = (scope: Draft["scope"] = "personal", channel_id = ""): Draft => ({
  id: "", scope, channel_id, title: "새 보드", updated_at: 0,
});

// Sends the picture as an ordinary message with one attachment.
function SendToChat({
  title,
  rooms,
  start,
  picture,
  close,
  done,
}: {
  title: string;
  rooms: Channel[];
  start: string;
  picture: () => Promise<Blob>;
  close: () => void;
  done: () => void;
}) {
  const [chosen, pick] = useState(start);
  const [busy, setBusy] = useState(false);
  const [pct, show] = useState(0);
  const [err, fail] = useState("");
  const target = rooms.find((c) => c.id === chosen);
  const stop = useRef(new AbortController());
  // A second try at the same room repeats the same message with the same file,
  // so one that got through without its answer is not posted twice.
  const held = useRef<{ cid: string; key: string; file?: FileMeta } | null>(null);
  function discard() {
    const file = held.current?.file;
    held.current = null;
    // Refused by the server once the file belongs to a message.
    if (file) void request("files/" + file.id, "DELETE").catch(() => {});
  }
  useEffect(
    () => () => {
      stop.current.abort();
      discard();
    },
    [],
  );
  async function send() {
    if (!target || busy) return;
    setBusy(true);
    show(0);
    fail("");
    try {
      if (held.current?.cid !== target.id) {
        discard();
        held.current = { cid: target.id, key: crypto.randomUUID() };
      }
      const job = held.current!;
      job.file ??= await upload(
        target.id,
        new File([await picture()], "화이트보드-" + Date.now() + ".png", { type: "image/png" }),
        stop.current.signal,
        show,
      );
      await request("channels/" + target.id + "/posts", "POST", {
        message: "화이트보드: " + title,
        client_request_id: job.key,
        file_ids: [job.file.id],
      });
      held.current = null;
      done();
    } catch (e) {
      if (stop.current.signal.aborted) return;
      fail(message(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      label="채팅에 보내기"
      title="채팅에 보내기"
      className="panel chatExtra"
      close={close}
      guard={() => !busy}
      foot={
        <>
          {err ? (
            <small role="alert" className="footNote refused">{err}</small>
          ) : (
            busy && <small role="status" className="footNote">보내는 중 {pct}%</small>
          )}
          <button type="button" data-dismiss disabled={busy}>취소</button>
          <button type="button" className="solid" disabled={!target || busy} onClick={() => void send()}>
            <Send /> 보내기
          </button>
        </>
      }
    >
      <p>‘{title}’ 보드를 PNG 이미지로 보냅니다.</p>
      <RoomTargets rooms={rooms} chosen={chosen} pick={(id) => !busy && pick(id)} />
    </Modal>
  );
}

export function WhiteboardApp({
  user,
  exit,
}: {
  user: { Id: string };
  exit: () => void;
}) {
  usePrefs();
  const me = user.Id;
  const [channels, setChannels] = useState<Channel[]>([]);
  const joined = channels.filter((c) => c.joined_seq !== null);
  const rooms = joined.filter((c) => c.type !== "D");
  const [list, setList] = useState<WhiteboardSummary[] | null>(null);
  const [cur, setCur] = useState<Draft>(() => blank());
  const [els, setEls] = useState<CanvasElement[]>([]);
  const hist = useRef(new HistoryStack<CanvasElement[]>([]));
  const [, tick] = useState(0);
  const [bg, setBg] = useState("");
  const [bgImage, setBgImage] = useState<HTMLCanvasElement | null>(null);
  const [grid, setGrid] = useState(false);
  const [tool, setTool] = useState<Tool>("rect");
  const [color, setColor] = useState("#1f2937");
  const [width, setWidth] = useState(4);
  const [selected, select] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, fail] = useState("");
  const [note, say] = useState("");
  // Lists that could not be read; gone as soon as they can be again.
  const [stale, setStale] = useState("");
  const [sending, setSending] = useState(false);
  const { ask, dialog } = useConfirm();
  const file = useRef<HTMLInputElement>(null);
  const curId = useRef("");
  curId.current = cur.id;

  const reload = useCallback(async () => {
    try {
      setList(await request("whiteboards"));
      setStale("");
    } catch (e) {
      setStale(message(e));
    }
  }, []);
  const reloadRooms = useCallback(async () => {
    try {
      setChannels(await request("channels"));
      setStale("");
    } catch (e) {
      setStale(message(e));
    }
  }, []);
  const later = useRef(0);
  const offline = useSync(exit, () => {
    clearTimeout(later.current);
    later.current = window.setTimeout(() => {
      void reloadRooms();
      void reload();
    }, 500);
  });
  useEffect(() => {
    void reload();
    void reloadRooms();
    const again = () => void reload();
    window.addEventListener("lm-whiteboards", again);
    return () => {
      clearTimeout(later.current);
      window.removeEventListener("lm-whiteboards", again);
    };
  }, []);

  async function applyBoard(b: Whiteboard) {
    const board = parseBoard(b.data_json);
    let image: HTMLImageElement | null = null;
    if (board.bg) image = await load(board.bg).catch(() => null);
    hist.current = new HistoryStack(board.elements);
    setEls(board.elements);
    setBg(board.bg);
    setBgImage(fitted(image));
    setGrid(board.grid);
    setCur({ id: b.id, scope: b.scope, channel_id: b.channel_id || "", title: b.title, updated_at: b.updated_at });
    select("");
    setDirty(false);
  }
  async function open(id: string) {
    fail("");
    say("");
    try {
      await applyBoard(await request("whiteboards/" + id));
    } catch (e) {
      fail(message(e));
    }
  }
  // A room's board changed elsewhere: take it unless there are unsaved edits.
  useEffect(() => {
    if (!list || !cur.id || dirty) return;
    const s = list.find((b) => b.id === cur.id);
    if (s && s.updated_at > cur.updated_at && s.updated_by !== me) void open(cur.id);
    if (!s && cur.id) {
      setCur(blank());
      setEls([]);
      hist.current = new HistoryStack<CanvasElement[]>([]);
      say("이 보드는 삭제되었습니다.");
    }
  }, [list]);

  function fresh() {
    fail("");
    say("");
    setCur(blank());
    setEls([]);
    hist.current = new HistoryStack<CanvasElement[]>([]);
    setBg("");
    setBgImage(null);
    setGrid(false);
    select("");
    setDirty(false);
  }
  function change(next: CanvasElement[], commit: boolean) {
    setEls(next);
    if (commit) {
      hist.current.push(next);
      setDirty(true);
      tick((n) => n + 1);
    }
  }
  function step(dir: "undo" | "redo") {
    const now = dir === "undo" ? hist.current.undo() : hist.current.redo();
    setEls(now);
    select("");
    setDirty(true);
    tick((n) => n + 1);
  }
  function restyle(patch: { color?: string; width?: number }) {
    const el = els.find((x) => x.id === selected);
    if (!el) return;
    change(els.map((x) => (x.id === selected ? { ...x, ...patch } : x)), true);
  }
  function remove() {
    if (!selected) return;
    change(els.filter((x) => x.id !== selected), true);
    select("");
  }

  async function save() {
    fail("");
    say("");
    const title = cur.title.trim();
    if (!title || [...title].length > 120) return fail("제목은 1~120자로 입력하세요.");
    if (cur.scope === "channel" && !cur.channel_id) return fail("공유할 채널을 선택하세요.");
    const data_json = serializeBoard({ w: W, h: H, grid, bg, elements: els });
    const body = cur.id
      ? { title, data_json }
      : {
          scope: cur.scope,
          ...(cur.scope === "channel" ? { channel_id: cur.channel_id } : {}),
          title,
          data_json,
        };
    if (bytes(data_json) > MAX_BYTES || bytes(JSON.stringify(body)) > MAX_BODY)
      return fail("보드가 너무 커서 저장할 수 없습니다. 도형이나 배경 이미지를 줄이세요. (최대 1MiB)");
    setBusy(true);
    try {
      const saved: Whiteboard = await (cur.id
        ? request("whiteboards/" + cur.id, "PATCH", body)
        : request("whiteboards", "POST", body));
      setCur((c) => ({ ...c, id: saved.id, title: saved.title, updated_at: saved.updated_at }));
      setDirty(false);
      say("저장했습니다.");
      await reload();
    } catch (e) {
      fail(message(e));
    } finally {
      setBusy(false);
    }
  }
  function drop() {
    ask({
      title: "보드를 삭제할까요?",
      detail: "삭제한 화이트보드는 복구할 수 없습니다.",
      action: async () => {
        await request("whiteboards/" + cur.id, "DELETE");
        fresh();
        say("삭제했습니다.");
        await reload();
      },
    });
  }

  const png = () => exportSceneToBlob(els, { width: W, height: H, background: bgImage, grid });
  async function download() {
    try {
      const url = URL.createObjectURL(await png());
      const a = document.createElement("a");
      a.href = url;
      a.download = (cur.title.trim().replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "화이트보드") + ".png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) {
      fail(message(e));
    }
  }
  async function copy() {
    fail("");
    try {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined")
        throw Error("클립보드 복사를 지원하지 않습니다. PNG 저장을 사용하세요.");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": await png() })]);
      say("클립보드에 복사했습니다.");
    } catch (e) {
      fail(message(e));
    }
  }
  async function background(blob: Blob) {
    try {
      const data = await shrink(blob);
      setBg(data);
      setBgImage(fitted(await load(data)));
      setDirty(true);
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (document.querySelector("dialog[open]")) return;
      const f = Array.from(e.clipboardData?.files || []).find((x) => x.type.startsWith("image/"));
      if (f) {
        e.preventDefault();
        void background(f);
      }
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, []);

  // The whole window is the board, so its keys work wherever the focus is.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const t = e.target as HTMLElement;
    if (
      t.tagName === "INPUT" ||
      t.tagName === "TEXTAREA" ||
      e.isComposing ||
      e.defaultPrevented ||
      document.querySelector("dialog[open]")
    )
      return;
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === "z") { e.preventDefault(); step(e.shiftKey ? "redo" : "undo"); }
      else if (k === "y") { e.preventDefault(); step("redo"); }
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove();
      return;
    }
    const hit = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
    if (hit && !e.altKey) setTool(hit.id);
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  }, []);

  const shown = useMemo(
    () => [...(list || [])].sort((a, b) => b.updated_at - a.updated_at),
    [list],
  );
  return (
    <div className="workspace toolWin whiteboardWin">
      <ToolWinBar icon={<PenTool aria-hidden="true" />} title="화이트보드">
        <SyncState offline={offline} />
      </ToolWinBar>
      <OfflineBar offline={offline} />
      <div className="modalBody">
        <div className="chipList" role="tablist" aria-label="저장된 보드" onKeyDown={(e) => walkChoices(e, false)}>
          <button type="button" onClick={fresh} aria-label="새 보드">
            <Plus /> 새 보드
          </button>
          {shown.map((b) => (
            <button
              type="button"
              role="tab"
              key={b.id}
              aria-selected={cur.id === b.id}
              onClick={() => void open(b.id)}
              title={b.scope === "channel" ? "# " + b.channel_name : "개인"}
            >
              {b.title}
              {b.scope === "channel" && <small> · #{b.channel_name}</small>}
            </button>
          ))}
        </div>
        <div className="boardMeta">
          <label>
            <span>보드 제목</span>
            <input
              value={cur.title}
              maxLength={120}
              onChange={(e) => {
                setCur({ ...cur, title: e.target.value });
                setDirty(true);
              }}
            />
          </label>
          <Segments
            label="공유 범위"
            disabled={!!cur.id}
            choices={{ personal: "개인", channel: "채널" }}
            value={cur.scope}
            onChange={(v) => setCur({ ...cur, scope: v as Draft["scope"], channel_id: cur.channel_id || (rooms[0]?.id ?? "") })}
          />
        </div>
        {cur.scope === "channel" && (
          <RadioChips
            label="공유 채널"
            disabled={!!cur.id}
            options={rooms.map((c) => [
              c.id,
              <>
                {c.type === "P" ? <Lock /> : "# "}
                {c.name}
              </>,
            ])}
            value={cur.channel_id}
            onChange={(v) => setCur({ ...cur, channel_id: v })}
          />
        )}
        <div className="boardTools" role="toolbar" aria-label="그리기 도구">
          {TOOLS.map((t) => (
            <button
              type="button"
              key={t.id}
              aria-label={t.name}
              title={t.name + " (" + t.key + ")"}
              aria-pressed={tool === t.id}
              onClick={() => setTool(t.id)}
            >
              {t.icon}
            </button>
          ))}
          <button type="button" aria-label="도형 삭제" title="도형 삭제 (Del)" disabled={!selected} onClick={remove}>
            <Trash2 />
          </button>
          <StrokeControls
            color={color}
            width={width}
            widths={[2, 4, 8]}
            setColor={(c) => { setColor(c); restyle({ color: c }); }}
            setWidth={(w) => { setWidth(w); restyle({ width: w }); }}
          />
          <button type="button" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)" disabled={!hist.current.canUndo} onClick={() => step("undo")}>
            <Undo2 />
          </button>
          <button type="button" aria-label="다시 실행" title="다시 실행 (Ctrl+Y)" disabled={!hist.current.canRedo} onClick={() => step("redo")}>
            <Redo2 />
          </button>
          <button type="button" aria-label="격자" title="격자 토글" aria-pressed={grid} onClick={() => { setGrid(!grid); setDirty(true); }}>
            <Grid3x3 />
          </button>
          <button type="button" aria-label="배경 이미지" title="배경 이미지 (Ctrl+V로 붙여넣기)" onClick={() => file.current?.click()}>
            <ImagePlus />
          </button>
          {bg && (
            <button type="button" onClick={() => { setBg(""); setBgImage(null); setDirty(true); }}>
              배경 지우기
            </button>
          )}
          <input
            ref={file}
            hidden
            type="file"
            accept="image/*"
            aria-label="배경 이미지 파일"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void background(f);
            }}
          />
        </div>
        <CanvasStage
          label="화이트보드 캔버스"
          width={W}
          height={H}
          base={bgImage}
          grid={grid}
          elements={els}
          tool={tool}
          color={color}
          strokeW={width}
          selected={selected}
          select={select}
          change={change}
          fontSize={28}
          block={16}
        />
      </div>
      <div className="modalFoot">
        {err || stale ? (
          <small role="alert" className="footNote refused">{err || stale}</small>
        ) : note ? (
          <small role="status" className="footNote">{note}</small>
        ) : (
          dirty && <small className="footNote">저장하지 않은 변경이 있습니다.</small>
        )}
        {cur.id && (
          <button type="button" className="danger" disabled={busy} onClick={drop}>
            <Trash2 /> 삭제
          </button>
        )}
        <button type="button" onClick={() => void download()}>
          <Download /> PNG 저장
        </button>
        <button type="button" onClick={() => void copy()}>
          <Copy /> 클립보드 복사
        </button>
        <button type="button" onClick={() => setSending(true)}>
          <Send /> 채팅에 보내기
        </button>
        <button type="button" className="solid" disabled={busy} onClick={() => void save()}>
          <Save /> 저장
        </button>
      </div>
      {sending && (
        <SendToChat
          title={cur.title.trim() || "새 보드"}
          rooms={joined}
          start={
            (cur.scope === "channel" && joined.find((c) => c.id === cur.channel_id)?.id) ||
            joined[0]?.id ||
            ""
          }
          picture={png}
          close={() => setSending(false)}
          done={() => {
            setSending(false);
            fail("");
            say("채팅에 보냈습니다.");
          }}
        />
      )}
      {dialog}
    </div>
  );
}
