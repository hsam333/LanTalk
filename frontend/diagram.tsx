import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  ArrowLeftRight,
  Cable,
  Copy,
  Database,
  Diamond,
  Download,
  FileUp,
  GitFork,
  Grid3x3,
  Hash,
  ImageDown,
  LayoutDashboard,
  LockKeyhole,
  Maximize,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Redo2,
  Save,
  Send,
  Square,
  Trash2,
  Undo2,
  UserRound,
  Workflow,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { HistoryStack } from "./canvasEngine";
import { Combo } from "./combo";
import {
  addChildNode,
  addSiblingNode,
  arrange,
  COLORS,
  connect,
  createNode,
  fit,
  freeSpot,
  keepTidy,
  kindNames,
  MAX_FIELDS,
  MAX_JSON_BYTES,
  MAX_NODES,
  mindRoot,
  newId,
  nodeTypes,
  parseDiagramJSON,
  presets,
  removeItem,
  renderDiagramToBlob,
  serializeDiagramJSON,
  starter,
  typeNames,
  type Cardinality,
  type DiagramData,
  type DiagramEdge,
  type DiagramNode,
  type Field,
  type Kind,
  type NodeType,
  type Port,
} from "./diagramEngine";
import { DiagramStage, Miniature, type Sel, type Stage } from "./diagramStage";
import { message, NoteBar, type Note } from "./hubParts";
import { saveTarget } from "./localSave";
import { OfflineBar, SyncState, ToolWinBar, useSync } from "./popup";
import { SendPicture } from "./sendPicture";
import { usePrefs } from "./settings";
import { request, type Channel, type Diagram, type DiagramSummary } from "./transport";
import { Segments, useConfirm } from "./ui";
import { ToolHelp } from "./toolHelp";
import "./workspace.css";
import "./phase4.css";
// The list on the left is the one of the work hub.
import "./workhub.css";
import "./meetings.css";
import "./diagram.css";

// Structured diagrams in a window of their own: flow charts, mind maps and
// table relations. Shapes and lines are data, so they can be laid out again,
// saved as JSON and shared with a room. Freehand drawing is the whiteboard's.

const kinds: Kind[] = ["flowchart", "mindmap", "erd"];
const kindIcons: Record<Kind, React.ReactNode> = {
  flowchart: <Workflow />,
  mindmap: <Network />,
  erd: <Database />,
};
const kindHints: Record<Kind, string> = {
  flowchart: "단계와 조건을 순서대로",
  mindmap: "한 주제에서 가지로",
  erd: "테이블과 관계",
};
// The flow chart symbols, as the buttons show them.
const symbol = (path: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
  </svg>
);
const typeIcons: Partial<Record<NodeType, React.ReactNode>> = {
  process: <Square />,
  decision: <Diamond />,
  terminal: symbol("M8 7h8a5 5 0 0 1 0 10H8A5 5 0 0 1 8 7Z"),
  data: symbol("M7 6h14l-4 12H3Z"),
  root: <Network />,
  branch: <GitFork />,
  entity: <Database />,
};
const stampFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const plain = (s: string) => s.trim().normalize().toLowerCase();

type Doc = {
  // Empty until it is saved for the first time.
  id: string;
  scope: "personal" | "channel";
  channel_id: string;
  title: string;
  creator_id: string;
  updated_at: number;
};
// What the server has: nothing for a new drawing.
type Saved = { title: string; data: DiagramData } | undefined;

// A drawing that is not saved yet, kept in this browser profile like a wiki
// draft: one per account, gone with the next save.
const draftKey = (me: string) => "diagramDraft:" + me;
type Draft = { doc: Doc; json: string };
function readDraft(me: string): { doc: Doc; data: DiagramData } | undefined {
  try {
    const d: Draft = JSON.parse(localStorage.getItem(draftKey(me)) || "null");
    if (typeof d?.doc?.title !== "string") return;
    return { doc: d.doc, data: parseDiagramJSON(d.json) };
  } catch {}
}
function keepDraft(me: string, doc?: Doc, data?: DiagramData) {
  try {
    if (!doc || !data) localStorage.removeItem(draftKey(me));
    else
      localStorage.setItem(
        draftKey(me),
        JSON.stringify({ doc, json: serializeDiagramJSON(data) } satisfies Draft),
      );
  } catch {}
}

export function DiagramApp({
  user,
  exit,
}: {
  user: { Id: string; Role: string };
  exit: () => void;
}) {
  usePrefs();
  const me = user.Id;
  const [channels, setChannels] = useState<Channel[]>([]);
  const joined = channels.filter((c) => c.joined_seq !== null);
  const rooms = joined.filter((c) => c.type !== "D");
  const [list, setList] = useState<DiagramSummary[]>();
  const [find, search] = useState("");
  const [rail, setRail] = useState(() => innerWidth >= 1000);

  const [doc, setDoc] = useState<Doc>();
  const [data, setData] = useState<DiagramData>(() => starter("flowchart"));
  const [saved, setSaved] = useState<Saved>();
  const hist = useRef(new HistoryStack<DiagramData>(data));
  // Typing into one field is one step back, not one for each letter.
  const last = useRef({ key: "", at: 0 });
  const [sel, select] = useState<Sel>();
  const [editing, edit] = useState("");
  const [grid, setGrid] = useState(true);
  const [linking, setLinking] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [sample, setSample] = useState("sample");
  const [busy, wait] = useState(false);
  const [note, say] = useState<Note>();
  const [stale, setStale] = useState("");
  const [newer, setNewer] = useState<DiagramSummary>();
  const [sending, setSending] = useState(false);
  const { ask, dialog } = useConfirm();
  const stage = useRef<Stage>(null);
  const file = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  // A new drawing mounts a new canvas, which then shows all of it.
  const [sheet, turn] = useState(0);

  const dirty = !!doc && (!saved || saved.data !== data || saved.title !== doc.title);
  const live = useRef({ doc, data, dirty });
  live.current = { doc, data, dirty };

  const reload = useCallback(async (): Promise<DiagramSummary[] | undefined> => {
    try {
      const rows: DiagramSummary[] = await request("diagrams");
      setList(rows);
      setStale("");
      return rows;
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

  function show(next: Doc | undefined, drawing: DiagramData, was: Saved) {
    hist.current = new HistoryStack(drawing);
    last.current = { key: "", at: 0 };
    setDoc(next);
    setData(drawing);
    setSaved(was);
    select(undefined);
    edit("");
    setLinking(false);
    setNewer(undefined);
    // Where only one of them fits, the list makes room for the drawing.
    if (innerWidth <= 700) setRail(false);
    turn((n) => n + 1);
  }
  async function open(id: string) {
    say(undefined);
    try {
      const d: Diagram = await request("diagrams/" + id);
      const drawing = parseDiagramJSON(d.data_json);
      show(
        {
          id: d.id, scope: d.scope, channel_id: d.channel_id || "", title: d.title,
          creator_id: d.creator_id, updated_at: d.updated_at,
        },
        drawing,
        { title: d.title, data: drawing },
      );
    } catch (e) {
      say({ text: message(e), bad: true });
    }
  }
  function create(title: string, drawing: DiagramData) {
    const room = live.current.doc;
    show(
      {
        id: "", scope: room?.scope ?? "personal", channel_id: room?.channel_id ?? "",
        title, creator_id: me, updated_at: 0,
      },
      drawing,
      undefined,
    );
    say(undefined);
  }
  // Runs at once, or after the question when something would be lost.
  function leave(then: () => void) {
    if (!live.current.dirty) return then();
    ask({
      title: "저장하지 않고 나갈까요?",
      detail: "이 다이어그램에서 저장하지 않은 변경은 사라집니다.",
      accept: "저장하지 않음",
      action: then,
    });
  }
  function close() {
    show(undefined, starter("flowchart"), undefined);
  }

  useEffect(() => {
    void reload();
    void reloadRooms();
    const again = () => void reload();
    window.addEventListener("lm-diagrams", again);
    const draft = readDraft(me);
    if (draft) {
      show(draft.doc, draft.data, undefined);
      say({
        text: "저장하지 않은 편집을 이어서 엽니다.",
        action: [
          "버리기",
          () => {
            say(undefined);
            if (draft.doc.id) void open(draft.doc.id);
            else close();
          },
        ],
      });
    }
    return () => {
      clearTimeout(later.current);
      window.removeEventListener("lm-diagrams", again);
    };
  }, []);
  // The draft follows the typing at a small distance and is complete when the
  // window goes.
  useEffect(() => {
    const t = setTimeout(
      () => keepDraft(me, dirty ? doc : undefined, data),
      dirty ? 400 : 0,
    );
    return () => clearTimeout(t);
  }, [dirty, doc, data]);
  useEffect(() => {
    const now = () => {
      const { doc, data, dirty } = live.current;
      if (dirty) keepDraft(me, doc, data);
    };
    window.addEventListener("pagehide", now);
    return () => window.removeEventListener("pagehide", now);
  }, []);

  // It changed or went elsewhere. Without edits of one's own the new state is
  // simply shown.
  useEffect(() => {
    if (!list || !doc?.id || saving.current) return;
    const s = list.find((d) => d.id === doc.id);
    if (s) {
      if (s.updated_at <= doc.updated_at) return;
      if (dirty) setNewer(s);
      else void open(doc.id);
      return;
    }
    if (dirty) {
      setDoc({ ...doc, id: "", scope: "personal", channel_id: "", creator_id: me, updated_at: 0 });
      setSaved(undefined);
      setNewer(undefined);
      say({ text: "이 다이어그램은 삭제되었거나 볼 권한이 없습니다. 저장하면 개인 다이어그램으로 새로 만듭니다.", bad: true });
    } else {
      close();
      say({ text: "이 다이어그램은 삭제되었거나 볼 권한이 없습니다." });
    }
  }, [list, busy]);

  // ---- Editing ----
  function commit(next: DiagramData, key = "") {
    if (next === hist.current.present) return;
    const now = Date.now();
    if (key && key === last.current.key && now - last.current.at < 1500)
      hist.current.present = next;
    else hist.current.push(next);
    last.current = { key, at: now };
    setData(next);
  }
  function step(dir: "undo" | "redo") {
    const next = hist.current[dir]();
    last.current = { key: "", at: 0 };
    edit("");
    setData(next);
    if (sel && !(sel.type === "node" ? next.nodes : next.edges).some((x) => x.id === sel.id))
      select(undefined);
  }
  const node = sel?.type === "node" ? data.nodes.find((n) => n.id === sel.id) : undefined;
  const edge = sel?.type === "edge" ? data.edges.find((e) => e.id === sel.id) : undefined;
  function patchNode(id: string, patch: Partial<DiagramNode>, key = "") {
    const now = hist.current.present;
    const next = {
      ...now,
      nodes: now.nodes.map((n) => (n.id === id ? fit({ ...n, ...patch }) : n)),
    };
    commit(keepTidy(now, next), key && key + id);
  }
  function patchEdge(id: string, patch: Partial<DiagramEdge>, key = "") {
    const now = hist.current.present;
    commit(
      { ...now, edges: now.edges.map((e) => (e.id === id ? { ...e, ...patch } : e)) },
      key && key + id,
    );
  }
  // Chosen, in view and ready for its name.
  function present(next: DiagramData, id: string) {
    commit(next);
    select({ type: "node", id });
    setLinking(false);
    const n = next.nodes.find((x) => x.id === id)!;
    stage.current?.reveal(n);
    edit(id);
  }
  function add(type: NodeType) {
    const now = hist.current.present;
    if (now.kind === "mindmap" && type !== "root" && now.nodes.length)
      return grow(addChildNode(now, node?.id ?? mindRoot(now.nodes, now.edges).id));
    if (now.nodes.length >= MAX_NODES)
      return say({ text: `도형은 ${MAX_NODES}개까지 만들 수 있습니다.`, bad: true });
    const fresh = createNode(type, type === "entity" ? "새 테이블" : type === "branch" ? "새 주제" : typeNames[type],
      type === "entity" ? { fields: [{ id: newId("f"), name: "id", type: "INTEGER", pk: true }] } : {});
    const at = stage.current?.middle() ?? { x: 0, y: 0 };
    // Below the chosen shape, otherwise where the user is looking.
    const want = node
      ? { x: node.x + (node.w - fresh.w) / 2, y: node.y + node.h + 50 }
      : { x: at.x - fresh.w / 2, y: at.y - fresh.h / 2 };
    const snap = (v: number) => (grid ? Math.round(v / 10) * 10 : Math.round(v));
    const spot = freeSpot(now.nodes, { w: fresh.w, h: fresh.h, x: snap(want.x), y: snap(want.y) }, 20);
    present({ ...now, nodes: [...now.nodes, { ...fresh, ...spot }] }, fresh.id);
  }
  function grow(made: { data: DiagramData; id: string; error?: string }) {
    if (made.error) return say({ text: made.error, bad: true });
    present(made.data, made.id);
  }
  function join(from: string, to: string, fromPort?: Port, toPort?: Port) {
    const made = connect(hist.current.present, from, to, {
      ...(fromPort ? { fromPort } : {}),
      ...(toPort ? { toPort } : {}),
    });
    if (made.id) select({ type: "edge", id: made.id });
    if (made.error) say({ text: made.error, bad: !made.id });
    else commit(made.data);
  }
  function remove() {
    if (!sel) return;
    const now = hist.current.present;
    const next = removeItem(now, sel.id, sel.type === "edge");
    const more = now.nodes.length - next.nodes.length - 1;
    commit(keepTidy(now, next));
    select(undefined);
    if (more > 0)
      say({
        text: `하위 주제 ${more}개도 함께 삭제했습니다.`,
        action: ["실행 취소", () => { step("undo"); say(undefined); }],
      });
  }
  function tidy() {
    flushSync(() => commit(arrange(hist.current.present)));
    stage.current?.fit();
  }
  function rename(id: string, text: string, then: "" | "Tab") {
    edit("");
    const was = hist.current.present.nodes.find((n) => n.id === id);
    const label = was?.type === "entity" ? text.replace(/\s*\n\s*/g, " ").trim() : text.trim();
    if (was && label && label !== was.label) patchNode(id, { label });
    if (then === "Tab") grow(addChildNode(hist.current.present, id));
  }

  // Keys that belong to the sheet itself: they would otherwise press a button
  // or walk through the window.
  function sheetKey(e: React.KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    const map = data.kind === "mindmap";
    if (e.key === "Tab" && !e.shiftKey && map && node) {
      e.preventDefault();
      grow(addChildNode(hist.current.present, node.id));
    } else if (e.key === "Enter" && node) {
      e.preventDefault();
      if (map) grow(addSiblingNode(hist.current.present, node.id));
      else edit(node.id);
    } else if (e.key === "F2" && node) {
      e.preventDefault();
      edit(node.id);
    } else if (/^Arrow/.test(e.key) && node) {
      e.preventDefault();
      const d = e.shiftKey ? 1 : 10;
      const dx = e.key === "ArrowLeft" ? -d : e.key === "ArrowRight" ? d : 0;
      const dy = e.key === "ArrowUp" ? -d : e.key === "ArrowDown" ? d : 0;
      const now = hist.current.present;
      commit(
        { ...now, nodes: now.nodes.map((n) => (n.id === node.id ? { ...n, x: n.x + dx, y: n.y + dy } : n)) },
        "nudge" + node.id,
      );
    }
  }
  // The others work wherever the focus is, except while something is typed.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (!doc || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
    const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (ctrl && k === "s") {
      e.preventDefault();
      void save();
      return;
    }
    if ((e.target as Element).closest?.("input,textarea")) return;
    if (ctrl && (k === "z" || k === "y")) {
      e.preventDefault();
      step(k === "y" || e.shiftKey ? "redo" : "undo");
    } else if (ctrl || e.altKey) return;
    else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove();
    } else if (e.key === "Escape") {
      if (linking) setLinking(false);
      else select(undefined);
    }
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  }, []);

  // ---- Saving ----
  async function save(force = false) {
    const now = live.current.doc;
    if (!now || saving.current) return;
    say(undefined);
    const title = now.title.trim();
    if (!title || [...title].length > 120)
      return say({ text: "제목은 1~120자로 입력하세요.", bad: true });
    if (now.scope === "channel" && !now.channel_id)
      return say({ text: "공유할 채널을 선택하세요.", bad: true });
    const drawing = hist.current.present;
    saving.current = true;
    wait(true);
    try {
      const data_json = serializeDiagramJSON(drawing);
      if (now.id && !force) {
        // Somebody may have saved since; that is never overwritten unasked.
        const s = (await request("diagrams") as DiagramSummary[]).find((d) => d.id === now.id);
        if (s && s.updated_at > now.updated_at) {
          setNewer(s);
          return;
        }
      }
      const d: Diagram = await (now.id
        ? request("diagrams/" + now.id, "PATCH", { title, data_json })
        : request("diagrams", "POST", {
            scope: now.scope,
            ...(now.scope === "channel" ? { channel_id: now.channel_id } : {}),
            title,
            kind: drawing.kind,
            data_json,
          }));
      // What was typed meanwhile stays, and stays unsaved.
      setDoc((c) => c && {
        ...c, id: d.id, creator_id: d.creator_id, updated_at: d.updated_at,
        title: c.title === now.title ? d.title : c.title,
      });
      setSaved({ title: d.title, data: drawing });
      setNewer(undefined);
      say({ text: "저장했습니다." });
      await reload();
    } catch (e) {
      say({ text: message(e), bad: true });
    } finally {
      saving.current = false;
      wait(false);
    }
  }
  function drop() {
    ask({
      title: "다이어그램을 삭제할까요?",
      detail: "삭제한 다이어그램은 복구할 수 없습니다.",
      accept: "삭제",
      action: async () => {
        try {
          await request("diagrams/" + doc!.id, "DELETE");
          close();
          say({ text: "삭제했습니다." });
          await reload();
        } catch (e) {
          say({ text: message(e), bad: true });
        }
      },
    });
  }

  // ---- Files and pictures ----
  const fileName = () =>
    doc?.title.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").trim().slice(0, 80) || "다이어그램";
  async function store(kind: "json" | "png", make: () => Promise<Uint8Array>) {
    say(undefined);
    try {
      // Made first: nothing is asked when there is nothing to save.
      const bytes = await make();
      const target = await saveTarget(fileName() + "." + kind, kind);
      if (!target) return;
      try {
        const name = await target.write(bytes);
        say({ text: `‘${name}’ 파일로 저장했습니다.` });
      } finally {
        void target.cancel();
      }
    } catch (e) {
      say({ text: message(e), bad: true });
    }
  }
  const png = () => renderDiagramToBlob(hist.current.present);
  async function copy() {
    say(undefined);
    try {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined")
        throw Error("클립보드 복사를 지원하지 않습니다. PNG 저장을 사용하세요.");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": await png() })]);
      say({ text: "클립보드에 복사했습니다." });
    } catch (e) {
      say({ text: message(e), bad: true });
    }
  }
  async function load(f: File) {
    say(undefined);
    try {
      if (f.size > MAX_JSON_BYTES) throw Error("다이어그램이 너무 큽니다. (최대 1MiB)");
      const drawing = parseDiagramJSON(await f.text());
      const title = [...f.name.replace(/\.json$/i, "").trim()].slice(0, 120).join("") || "불러온 다이어그램";
      leave(() => {
        create(title, drawing);
        say({ text: "불러왔습니다. 저장하면 새 다이어그램으로 만듭니다." });
      });
    } catch (e) {
      say({ text: message(e), bad: true });
    }
  }

  const key = plain(find);
  const groups = useMemo(() => {
    const rows = [...(list ?? [])]
      .filter((d) => !key || plain(d.title + " " + (d.channel_name ?? "")).includes(key))
      .sort((a, b) => b.updated_at - a.updated_at);
    return ([["개인", "personal"], ["채널", "channel"]] as const)
      .map(([name, scope]) => [name, rows.filter((d) => d.scope === scope)] as const)
      .filter(([, rows]) => rows.length);
  }, [list, key]);
  const info = doc?.id ? list?.find((d) => d.id === doc.id) : undefined;
  const room = doc?.scope === "channel" ? joined.find((c) => c.id === doc.channel_id) : undefined;
  const empty = !data.nodes.length;
  return (
    <div className="workspace toolWin diagramWin">
      <ToolWinBar icon={<Workflow aria-hidden="true" />} title="다이어그램">
        <span className="dgPill" data-empty={!doc || undefined}>
          {doc && kindNames[data.kind]}
        </span>
        <SyncState offline={offline} />
      </ToolWinBar>
      <OfflineBar offline={offline} />
      <ToolHelp tool="diagram" />
      <div className="dgSplit" data-rail={rail || undefined}>
        {rail && (
          <aside className="meetRail" aria-label="저장된 다이어그램">
            <div className="meetFind">
              <button
                type="button"
                className="solid"
                onClick={() => leave(() => { close(); say(undefined); })}
              >
                <Plus /> 새 다이어그램
              </button>
              <input
                aria-label="다이어그램 찾기"
                placeholder="제목 · 채널로 찾기"
                value={find}
                onChange={(e) => search(e.target.value)}
              />
            </div>
            <div className="meetList">
              {groups.map(([name, rows]) => (
                <section key={name}>
                  <h4>
                    {name} <span>{rows.length}</span>
                  </h4>
                  {rows.map((d) => (
                    <button
                      type="button"
                      key={d.id}
                      className="meetRow"
                      aria-current={doc?.id === d.id || undefined}
                      onClick={() => doc?.id !== d.id && leave(() => void open(d.id))}
                    >
                      <b>{d.title}</b>
                      <small>
                        {kindNames[d.kind]}
                        {d.scope === "channel" && " · #" + d.channel_name}
                      </small>
                    </button>
                  ))}
                </section>
              ))}
              {list && !groups.length && (
                <p className="hubNone">
                  {key ? "찾는 다이어그램이 없습니다." : "저장된 다이어그램이 없습니다."}
                </p>
              )}
            </div>
          </aside>
        )}
        <section className="dgMain">
          {newer && (
            <div className="warning" role="alert">
              {newer.updated_by === me
                ? "다른 기기에서 이 다이어그램을 먼저 저장했습니다."
                : `${newer.updated_by_name || "다른 사용자"} 님이 이 다이어그램을 먼저 저장했습니다.`}
              <button type="button" onClick={() => void open(newer.id)}>
                최신 내용 불러오기
              </button>
              <button type="button" disabled={busy} onClick={() => void save(true)}>
                내 내용으로 저장
              </button>
            </div>
          )}
          <div className="dgTop">
            <button
              type="button"
              aria-label="목록"
              title="목록 접기 / 펼치기"
              aria-expanded={rail}
              onClick={() => setRail(!rail)}
            >
              {rail ? <PanelLeftClose /> : <PanelLeftOpen />}
            </button>
            {doc ? (
              <>
                <input
                  aria-label="다이어그램 제목"
                  placeholder="제목"
                  maxLength={120}
                  value={doc.title}
                  onChange={(e) => setDoc({ ...doc, title: e.target.value })}
                />
                {doc.id ? (
                  <small className="dgInfo">
                    {doc.scope === "personal" ? (
                      <UserRound aria-hidden="true" />
                    ) : room?.type === "P" ? (
                      <LockKeyhole aria-label="비공개" />
                    ) : (
                      <Hash aria-hidden="true" />
                    )}
                    {doc.scope === "personal" ? "개인" : info?.channel_name ?? room?.name}
                    {info && ` · ${info.updated_by_name ?? ""} ${stampFormat.format(info.updated_at)}`}
                  </small>
                ) : (
                  <>
                    <Segments
                      label="공유 범위"
                      choices={{ personal: "개인", channel: "채널" }}
                      value={doc.scope}
                      onChange={(v) => setDoc({ ...doc, scope: v as Doc["scope"] })}
                    />
                    {doc.scope === "channel" && (
                      <Combo
                        label="공유 채널"
                        items={rooms.map((c) => ({ id: c.id, name: c.name, hint: c.type === "P" ? "비공개" : undefined }))}
                        value={doc.channel_id}
                        onChange={(channel_id) => setDoc({ ...doc, channel_id })}
                        empty="참여 중인 채널이 없습니다."
                      />
                    )}
                  </>
                )}
              </>
            ) : (
              <b>새 다이어그램</b>
            )}
          </div>
          {doc ? (
            <>
              <div className="dgTools" role="toolbar" aria-label="그리기 도구">
                {nodeTypes[data.kind]
                  .filter((t) => t !== "leaf")
                  .map((t) => (
                    <button type="button" key={t} aria-label={typeNames[t] + " 추가"} title={typeNames[t] + " 추가"} onClick={() => add(t)}>
                      {typeIcons[t]} {typeNames[t]}
                    </button>
                  ))}
                <i />
                <button
                  type="button"
                  aria-pressed={linking}
                  title="도형 두 개를 차례로 눌러 연결"
                  disabled={data.nodes.length < 2}
                  onClick={() => setLinking(!linking)}
                >
                  <Cable /> 연결
                </button>
                <button type="button" title="겹치지 않게 다시 배치" disabled={empty} onClick={tidy}>
                  <LayoutDashboard /> 자동 정렬
                </button>
                <i />
                <button type="button" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)" disabled={!hist.current.canUndo} onClick={() => step("undo")}>
                  <Undo2 />
                </button>
                <button type="button" aria-label="다시 실행" title="다시 실행 (Ctrl+Y)" disabled={!hist.current.canRedo} onClick={() => step("redo")}>
                  <Redo2 />
                </button>
                <button type="button" aria-label="선택 삭제" title="선택 삭제 (Del)" disabled={!sel} onClick={remove}>
                  <Trash2 />
                </button>
                <span>
                  <button type="button" aria-label="격자" title="격자 표시 · 맞춤" aria-pressed={grid} onClick={() => setGrid(!grid)}>
                    <Grid3x3 />
                  </button>
                  <button type="button" aria-label="축소" title="축소" onClick={() => stage.current?.zoom("out")}>
                    <ZoomOut />
                  </button>
                  <button type="button" className="dgZoom" aria-label={`배율 ${Math.round(zoom * 100)}%, 100%로`} title="100%로 보기" onClick={() => stage.current?.zoom(1)}>
                    {Math.round(zoom * 100)}%
                  </button>
                  <button type="button" aria-label="확대" title="확대" onClick={() => stage.current?.zoom("in")}>
                    <ZoomIn />
                  </button>
                  <button type="button" title="전체가 보이게" onClick={() => stage.current?.fit()}>
                    <Maximize /> 맞춤
                  </button>
                </span>
              </div>
              <div className="dgWork">
                <DiagramStage
                  key={sheet}
                  ref={stage}
                  data={data}
                  change={commit}
                  sel={sel}
                  select={select}
                  grid={grid}
                  linking={linking}
                  link={join}
                  editing={editing}
                  edit={edit}
                  rename={rename}
                  onZoom={setZoom}
                  onKeyDown={sheetKey}
                />
                <aside className="dgSide" aria-label="속성">
                  {node ? (
                    <NodeForm
                      key={node.id}
                      node={node}
                      kind={data.kind}
                      patch={(p, k) => patchNode(node.id, p, k)}
                      remove={remove}
                    />
                  ) : edge ? (
                    <EdgeForm
                      key={edge.id}
                      edge={edge}
                      data={data}
                      patch={(p, k) => patchEdge(edge.id, p, k)}
                      remove={remove}
                    />
                  ) : (
                    <Overview
                      data={data}
                      pick={(n) => {
                        select({ type: "node", id: n.id });
                        stage.current?.reveal(n);
                        stage.current?.focus();
                      }}
                    />
                  )}
                </aside>
              </div>
            </>
          ) : (
            <div className="dgStart">
              <div>
                {kinds.map((k) => (
                  <button
                    type="button"
                    key={k}
                    className="dgCard"
                    onClick={() => create("새 " + kindNames[k], sample === "sample" ? presets[k]() : starter(k))}
                  >
                    <Starter kind={k} />
                    <b>
                      {kindIcons[k]} {kindNames[k]}
                    </b>
                    <small>{kindHints[k]}</small>
                  </button>
                ))}
              </div>
              <Segments
                label="시작 방법"
                choices={{ sample: "예시로 시작", blank: "빈 화면" }}
                value={sample}
                onChange={setSample}
              />
            </div>
          )}
        </section>
        <NoteBar
          note={stale ? { text: stale, bad: true } : note}
          cancel={() => {}}
          clear={() => (stale ? setStale("") : say(undefined))}
        />
      </div>
      <div className="modalFoot">
        {dirty && <small className="footNote">저장하지 않은 변경이 있습니다.</small>}
        {doc?.id && (doc.creator_id === me || user.Role === "admin") && (
          <button type="button" className="danger" disabled={busy} onClick={drop}>
            <Trash2 /> 삭제
          </button>
        )}
        <button type="button" onClick={() => file.current?.click()}>
          <FileUp /> JSON 불러오기
        </button>
        {doc && (
          <>
            <button
              type="button"
              onClick={() =>
                void store("json", async () =>
                  new TextEncoder().encode(serializeDiagramJSON(hist.current.present, true)),
                )
              }
            >
              <Download /> JSON 저장
            </button>
            <button
              type="button"
              disabled={empty}
              onClick={() =>
                void store("png", async () => new Uint8Array(await (await png()).arrayBuffer()))
              }
            >
              <ImageDown /> PNG 저장
            </button>
            <button type="button" disabled={empty} onClick={() => void copy()}>
              <Copy /> 클립보드 복사
            </button>
            <button type="button" disabled={empty} onClick={() => setSending(true)}>
              <Send /> 채팅에 보내기
            </button>
            <button type="button" className="solid" disabled={busy} onClick={() => void save()}>
              <Save /> 저장
            </button>
          </>
        )}
        <input
          ref={file}
          hidden
          type="file"
          accept=".json,application/json"
          aria-label="다이어그램 JSON 파일"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void load(f);
          }}
        />
      </div>
      {sending && doc && (
        <SendPicture
          noun="다이어그램"
          object="다이어그램을"
          title={doc.title.trim() || "새 다이어그램"}
          rooms={joined}
          start={room?.id || joined[0]?.id || ""}
          picture={png}
          close={() => setSending(false)}
          done={() => {
            setSending(false);
            say({ text: "채팅에 보냈습니다." });
          }}
        />
      )}
      {dialog}
    </div>
  );
}

const samples: Partial<Record<Kind, DiagramData>> = {};
const Starter = ({ kind }: { kind: Kind }) => (
  <Miniature data={(samples[kind] ??= presets[kind]())} />
);

function Swatches({ value, pick }: { value?: string; pick: (color?: string) => void }) {
  return (
    <div className="dgSwatches" role="group" aria-label="색상">
      {Object.entries(COLORS).map(([c, name]) => (
        <button
          type="button"
          key={c}
          aria-label={"색상 " + name}
          title={name}
          aria-pressed={(value ?? "") === c}
          style={c ? { background: c } : undefined}
          onClick={() => pick(c || undefined)}
        />
      ))}
    </div>
  );
}
function NodeForm({
  node,
  kind,
  patch,
  remove,
}: {
  node: DiagramNode;
  kind: Kind;
  patch: (p: Partial<DiagramNode>, key?: string) => void;
  remove: () => void;
}) {
  const fields = node.fields ?? [];
  const box = useRef<HTMLUListElement>(null);
  const set = (id: string, p: Partial<Field>, key = "") =>
    patch({ fields: fields.map((f) => (f.id === id ? { ...f, ...p } : f)) }, key && key + id);
  function more() {
    if (fields.length >= MAX_FIELDS) return;
    // There at once, so that no letter typed next is lost.
    flushSync(() => patch({ fields: [...fields, { id: newId("f"), name: "", type: "" }] }));
    box.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus();
  }
  return (
    <>
      <h3>{typeNames[node.type]}</h3>
      <label>
        <span>이름</span>
        {node.type === "entity" ? (
          <input
            value={node.label}
            maxLength={120}
            onChange={(e) => patch({ label: e.target.value }, "label")}
          />
        ) : (
          <textarea
            rows={2}
            value={node.label}
            maxLength={500}
            onChange={(e) => patch({ label: e.target.value }, "label")}
          />
        )}
      </label>
      {kind === "flowchart" && (
        <div className="dgTypes" role="group" aria-label="도형 종류">
          {nodeTypes.flowchart.map((t) => (
            <button type="button" key={t} aria-pressed={node.type === t} onClick={() => patch({ type: t })}>
              {typeIcons[t]} {typeNames[t]}
            </button>
          ))}
        </div>
      )}
      <Swatches value={node.color} pick={(color) => patch({ color })} />
      {node.type === "entity" && (
        <>
          <h4>
            필드 <span>{fields.length}</span>
          </h4>
          <ul className="dgFields" ref={box}>
            {fields.map((f) => (
              <li key={f.id}>
                <button type="button" aria-label={(f.name || "필드") + " 기본 키"} title="기본 키" aria-pressed={!!f.pk} onClick={() => set(f.id, { pk: !f.pk })}>
                  PK
                </button>
                <button type="button" aria-label={(f.name || "필드") + " 외래 키"} title="외래 키" aria-pressed={!!f.fk} onClick={() => set(f.id, { fk: !f.fk })}>
                  FK
                </button>
                {(["name", "type"] as const).map((k) => (
                  <input
                    key={k}
                    aria-label={k === "name" ? "필드 이름" : "필드 형식"}
                    placeholder={k === "name" ? "이름" : "형식"}
                    maxLength={80}
                    value={f[k]}
                    onChange={(e) => set(f.id, { [k]: e.target.value }, k)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      more();
                    }}
                  />
                ))}
                <button
                  type="button"
                  aria-label={(f.name || "필드") + " 삭제"}
                  title="필드 삭제"
                  onClick={() => patch({ fields: fields.filter((x) => x.id !== f.id) })}
                >
                  <X />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="outline" disabled={fields.length >= MAX_FIELDS} onClick={more}>
            <Plus /> 필드 추가
          </button>
        </>
      )}
      <button type="button" className="danger" onClick={remove}>
        <Trash2 /> 도형 삭제
      </button>
    </>
  );
}
function EdgeForm({
  edge,
  data,
  patch,
  remove,
}: {
  edge: DiagramEdge;
  data: DiagramData;
  patch: (p: Partial<DiagramEdge>, key?: string) => void;
  remove: () => void;
}) {
  const name = (id: string) => data.nodes.find((n) => n.id === id)?.label || "이름 없음";
  return (
    <>
      <h3>연결선</h3>
      <p className="dgEnds">
        <span>{name(edge.from)}</span>
        <span>{name(edge.to)}</span>
        <button
          type="button"
          aria-label="방향 바꾸기"
          title="방향 바꾸기"
          onClick={() =>
            patch({
              from: edge.to, to: edge.from, fromPort: edge.toPort, toPort: edge.fromPort,
            })
          }
        >
          <ArrowLeftRight />
        </button>
      </p>
      <label>
        <span>이름</span>
        <input
          value={edge.label ?? ""}
          maxLength={200}
          onChange={(e) => patch({ label: e.target.value || undefined }, "label")}
        />
      </label>
      {data.kind === "erd" && (
        <Segments
          label="관계"
          choices={{ "": "없음", "1:1": "1:1", "1:N": "1:N", "N:M": "N:M" }}
          value={edge.cardinality ?? ""}
          onChange={(v) => patch({ cardinality: (v || undefined) as Cardinality | undefined })}
        />
      )}
      <Segments
        label="화살표"
        choices={{ none: "없음", end: "한쪽", both: "양쪽" }}
        value={edge.arrow}
        onChange={(v) => patch({ arrow: v as DiagramEdge["arrow"] })}
      />
      <Segments
        label="선"
        choices={{ solid: "실선", dashed: "점선" }}
        value={edge.style ?? "solid"}
        onChange={(v) => patch({ style: v === "dashed" ? "dashed" : undefined })}
      />
      <button type="button" className="danger" onClick={remove}>
        <Trash2 /> 연결선 삭제
      </button>
    </>
  );
}
function Overview({ data, pick }: { data: DiagramData; pick: (n: DiagramNode) => void }) {
  return (
    <>
      <ul className="dgTips">
        {(data.kind === "mindmap"
          ? [["Tab", "하위 주제"], ["Enter", "같은 단계 주제"], ["F2", "이름 바꾸기"]]
          : [["점 끌기", "다른 도형에 연결"], ["두 번 클릭", "이름 바꾸기"]]
        )
          .concat([["빈 곳 끌기", "화면 이동"], ["Ctrl+휠", "확대 · 축소"]])
          .map(([k, what]) => (
            <li key={k}>
              <kbd>{k}</kbd> {what}
            </li>
          ))}
      </ul>
      <h4>
        도형 <span>{data.nodes.length}</span>
      </h4>
      <div className="dgOutline">
        {data.nodes.map((n) => (
          <button type="button" key={n.id} onClick={() => pick(n)}>
            {typeIcons[n.type === "leaf" ? "branch" : n.type]}
            <span>{n.label || "이름 없음"}</span>
          </button>
        ))}
      </div>
    </>
  );
}
