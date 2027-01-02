import { useChannelActions } from "./channels";
import { Form, Segments, useConfirm, Modal, Toast } from "./ui";
import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Pin,
  AtSign,
  MessagesSquare,
  MessageSquare,
  Hash,
  LockKeyhole,
  Plus,
  Users,
  Send,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Check,
  ArrowDown,
  ArrowRight,
  RefreshCw,
  Search,
  Calendar,
  BookOpen,
  FolderOpen,
  Camera,
} from "lucide-react";
import {
  request,
  usersOnline,
  history,
  generation,
  reconnect,
  Failure,
  type Post,
  type Channel,
  type NotifyLevel,
  type History,
  APP_VERSION,
  compareVersions,
  type UpdateInfo,
  serverVersionSeen,
} from "./transport";
import { FileBrowserModal } from "./fileBrowser";
import { DownloadPanel, resetDownloads } from "./downloads";
import "./workspace.css";
import { createPortal, flushSync } from "react-dom";
import {
  motionEnabled,
  useArrival,
  clearArrival,
  useFrame,
  Skeleton,
  useDelayedFlag,
  topPanel,
  watchModals,
} from "./motion";
import { Profiles, Photo } from "./profiles";
import {
  NoticeBoard,
  NoticeEditor,
  PollDialog,
  PollsProvider,
  ToolsButton,
} from "./pollsNotices";
import { TaskBoard, TaskEditor, type TaskDraft } from "./taskBoard";
import { PersonalVault } from "./personalVault";
import { ScreenCapture } from "./screenCapture";
import { saveBookmark } from "./bookmarks";
import {
  ChatMore,
  DueBanner,
  ExportDialog,
  ReminderDialog,
  ScheduleControls,
  type PostRef,
} from "./chatExtras";
import { Sidebar } from "./sidebar";
import { PostRow, type PostActions } from "./post";
import {
  draftMarks,
  draftOf,
  dropDrafts,
  hasUnsent,
  keepRooms,
  readMarks,
  releaseDraft,
  roomKey,
  threadDrafts,
  watchDrafts,
  type Draft,
} from "./drafts";
import { desktop } from "./transport";
import { fields } from "./password";
import { Preferences, SettingsPanel, Status, usePrefs, pref } from "./settings";
import { WebClientDownload } from "./webClientDownload";
import { Reminders } from "./calendar";
import {
  askMain,
  onMainNav,
  openPopup,
  tellHub,
  tellToolbox,
  type HubNav,
  type MainNav,
  type ToolWindow,
} from "./popup";
import { notify } from "./phase4";
import "./phase4.css";
import {
  useMention,
  useAttachments,
  Typing,
  clearPreviewFlights,
} from "./extras";

type User = {
  address: string;
  fingerprint: string;
  Id: string;
  DisplayName: string;
  Role: string;
};
type Mode = "" | "설정" | "채널 만들기" | "채널 찾기";
const days = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  weekday: "short",
});
const day = (t: number) => days.format(t);
const noStore = { subscribe: () => () => {} };
const Icon = ({ ch }: { ch: Channel }) =>
  ch.type === "D" ? (
    <MessageSquare />
  ) : ch.type === "P" ? (
    <LockKeyhole />
  ) : (
    <Hash />
  );
function Composer({
  me,
  editLast,
  draft,
  cid,
  label,
  send,
  disabled,
  wideArea,
  outgoing = true,
  schedule,
}: {
  me: string;
  editLast: () => void;
  draft: Draft;
  cid: string;
  label: string;
  send: (body: string, key: string, file_ids: string[]) => Promise<void>;
  disabled: boolean;
  wideArea?: React.RefObject<HTMLElement | null>;
  // The main input shows what it is sending at the end of the timeline.
  outgoing?: boolean;
  // Shows the clock; the pill lists the main room's pending messages.
  schedule?: { root?: string; pill: boolean };
}) {
  // useAttachments subscribes to the draft, so this redraws with it.
  const { text, busy, retry } = draft;
  const area = useRef<HTMLTextAreaElement>(null);
  const [capture, setCapture] = useState(false);
  const frame = useFrame();
  const lastSignal = useRef(0);
  const sizing = useRef({ y: 0, height: 0 });
  useEffect(() => () => releaseDraft(draft), [draft]);
  const files = useAttachments(
    cid,
    busy || disabled,
    undefined,
    wideArea,
    draft,
  );
  const mention = useMention(me, cid, text, (value, at) => {
    draft.write(value);
    frame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  });
  const blocked =
    (!text.trim() && !files.files.length) || busy || disabled || files.loading;
  async function submit() {
    if (blocked) return;
    if (await draft.send(send)) mention.update(-1);
    frame(() => area.current?.focus());
  }
  return (
    <div className="composer">
      {outgoing && (busy || retry) && (
        <section
          className={"outgoing" + (retry ? " failed" : "")}
          role="status"
        >
          <span>{text || files.files[0]?.name}</span>
          <small>
            {retry ? "전송 실패" : "전송 중"}
            {files.files.length > 0 && " · 첨부 " + files.files.length + "개"}
          </small>
        </section>
      )}
      <div
        ref={files.box}
        className={"composeBox" + (files.drag ? " dropping" : "")}
      >
        <span
          className="resizeHandle"
          title="높이 조절 · 두 번 클릭하여 초기화"
          onPointerDown={(e) => {
            if (e.button !== 0 || !area.current) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            sizing.current = {
              y: e.clientY,
              height: area.current.offsetHeight,
            };
          }}
          onPointerMove={(e) => {
            if (
              !area.current ||
              !e.currentTarget.hasPointerCapture(e.pointerId)
            )
              return;
            const { height, y } = sizing.current;
            area.current.style.height =
              Math.max(
                36,
                Math.min(innerHeight * 0.35, height + y - e.clientY),
              ) + "px";
          }}
          onDoubleClick={() => {
            if (area.current) area.current.style.height = "";
          }}
        />
        {files.chips}
        {mention.menu}
        <textarea
          ref={area}
          rows={2}
          aria-label={label}
          placeholder={label}
          value={busy ? "" : text}
          disabled={busy || disabled}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              void files.add(Array.from(e.clipboardData.files));
            }
          }}
          onBlur={() => mention.update(-1)}
          onChange={(e) => {
            mention.update(e.target.selectionStart);
            if (
              e.target.value.trim() &&
              Date.now() - lastSignal.current > 2000
            ) {
              lastSignal.current = Date.now();
              void request("channels/" + cid + "/typing", "POST", {}).catch(
                () => {},
              );
            }
            draft.write(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowUp" && !text && !files.files.length) {
              e.preventDefault();
              editLast();
              return;
            }
            if (!e.shiftKey && mention.handle(e.key)) {
              e.preventDefault();
              return;
            }
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
              mention.update(-1);
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              (pref("enter") === "enter" || e.ctrlKey) &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div className="composeRow">
          {files.picker}
          <button
            type="button"
            aria-label="화면 캡처"
            title="화면 캡처 및 편집"
            disabled={busy || disabled}
            onClick={() => setCapture(true)}
          >
            <Camera />
          </button>
          {capture && (
            <ScreenCapture
              close={() => setCapture(false)}
              add={(f) => files.add(f)}
            />
          )}
          {schedule && (
            <ScheduleControls
              cid={cid}
              root={schedule.root}
              pill={schedule.pill}
              text={text}
              attachments={files.files.length}
              disabled={disabled || busy}
              clear={() => draft.write("")}
            />
          )}
          <small className={retry ? "composeHint refused" : "composeHint"}>
            {retry
              ? "전송 실패 · 다시 시도하세요"
              : pref("enter") === "ctrl"
                ? "Ctrl + Enter 전송"
                : "Shift + Enter 줄바꿈"}
          </small>
          <button
            className="solid sendButton"
            disabled={blocked}
            aria-busy={busy}
            onClick={submit}
          >
            {retry ? <RefreshCw /> : <Send />}
            {retry ? "재전송" : "전송"}
          </button>
        </div>
      </div>
    </div>
  );
}
// Downloads, verifies and starts the new version. Leaving the card for any
// reason cancels whatever has not been committed yet.
export function UpdateCard({
  info,
  skipLabel,
  done,
}: {
  info: UpdateInfo;
  skipLabel: string;
  // "" when the user skipped, otherwise why the update did not happen.
  done: (failure: string) => void;
}) {
  const [pct, show] = useState(0),
    [starting, start] = useState(false);
  const finish = useRef(done);
  finish.current = done;
  useEffect(() => {
    const key = "update-" + crypto.randomUUID();
    let settled = false,
      left = false;
    const poll = setInterval(
      () =>
        void desktop!
          .Progress(key)
          .then((n) => !settled && show((old) => Math.max(old, n))),
      200,
    );
    const settle = () => {
      settled = true;
      clearInterval(poll);
    };
    desktop!.ApplyClientUpdate(key).then(
      () => {
        settle();
        show(100);
        start(true);
      },
      (e) => {
        settle();
        if (!left)
          finish.current("업데이트하지 못해 지금 버전을 계속 사용합니다. " + e);
      },
    );
    return () => {
      left = true;
      clearInterval(poll);
      // The job may not be registered yet, so ask until the call settles.
      const cancel = () => {
        if (settled) return;
        void desktop!.CancelTransfer(key);
        setTimeout(cancel, 200);
      };
      cancel();
    };
  }, []);
  return (
    <div className="updateCard">
      <h1>새 버전으로 업데이트 중</h1>
      <p>
        v{info.CurrentVersion} → v{info.Version}
      </p>
      <div
        className="updateBar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div style={{ transform: "scaleX(" + pct / 100 + ")" }} />
      </div>
      <b>{pct}%</b>
      <p role="status">
        {starting
          ? "새 버전을 시작하는 중…"
          : "패치 파일을 내려받아 검증하는 중…"}
      </p>
      <button type="button" className="outline" onClick={() => done("")}>
        {skipLabel}
      </button>
    </div>
  );
}

const drawer = matchMedia("(max-width:730px)");
const watchDrawer = (fn: () => void) => {
  drawer.addEventListener("change", fn);
  return () => drawer.removeEventListener("change", fn);
};
const useNarrow = () => useSyncExternalStore(watchDrawer, () => drawer.matches);

export function Workspace({
  user,
  popout,
  changePassword,
  exit,
}: {
  user: User;
  popout: string;
  changePassword: (data: object) => Promise<void>;
  exit: (logout: boolean) => Promise<void>;
}) {
  usePrefs();
  const [note, say] = useState({ text: "", key: 0 });
  const [filesOpen, showFiles] = useState(false);
  const [reminding, remindAt] = useState<Post>();
  // 도구: the notice board, the task board and their editors.
  const [tool, setTool] = useState<"" | "notices" | "tasks" | "vault">("");
  const [firstNotice, showNotice] = useState({ id: "", key: 0 });
  const [pollOpen, setPollOpen] = useState(false);
  const [noticeNew, setNoticeNew] = useState(false);
  const [todo, setTodo] = useState<TaskDraft>();
  const [exporting, exportOf] = useState<Channel>();
  // Every ToolWindow has one window of its own.
  function openTool(mode: ToolWindow) {
    if (desktop)
      void {
        wiki: () => desktop!.OpenWikiWindow(),
        calendar: () => desktop!.OpenCalendarWindow(),
        toolbox: () => desktop!.OpenToolboxWindow?.(),
        whiteboard: () => desktop!.OpenWhiteboardWindow?.(),
        diagram: () => desktop!.OpenDiagramWindow?.(),
        workhub: () => desktop!.OpenWorkhubWindow?.(),
        reconcile: () => desktop!.OpenReconcileWindow?.(),
      }
        [mode]()
        ?.catch(report);
    else
      openPopup(mode, () =>
        say({ text: "팝업이 차단되어 새 탭으로 엽니다.", key: Date.now() }),
      );
  }
  // The work hub, on a page of it. A conversation in a window of its own may
  // not start another one, so the main window does.
  function openHub(nav: HubNav) {
    tellHub(nav);
    if (desktop && popout)
      askMain({ kind: "workhub" }, () =>
        say({ text: "기본 창을 찾을 수 없습니다.", key: Date.now() }),
      );
    else openTool("workhub");
  }
  const frame = useFrame();
  const [editing, edit] = useState(""),
    [draft, write] = useState("");
  function start(p: Post | undefined, inThread: boolean) {
    if (!p) return;
    edit(p.id + inThread);
    write(p.message);
  }
  const previous = useRef<Channel[] | null>(null);
  const [display, rename] = useState(user.DisplayName),
    [online, status] = useState(usersOnline);
  useEffect(() => resetDownloads, []);
  const [serverVersion, seeVersion] = useState(serverVersionSeen),
    [versionSeen, dismissVersion] = useState("");
  useEffect(() => {
    const sync = () => seeVersion(serverVersionSeen());
    window.addEventListener("lm-version", sync);
    sync();
    return () => window.removeEventListener("lm-version", sync);
  }, []);
  const [update, offer] = useState<UpdateInfo>(),
    [updating, apply] = useState<UpdateInfo>(),
    [saving, save] = useState<{ key: string; pct: number }>();
  useEffect(() => {
    offer(undefined);
    if (!desktop || popout || compareVersions(serverVersion, APP_VERSION) <= 0)
      return;
    let live = true;
    desktop.CheckClientUpdate().then(
      (info) => live && info.Needed && info.Available && offer(info),
      // An older or unreachable server leaves the plain notice.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [serverVersion]);
  async function fetchUpdate() {
    const key = "update-" + crypto.randomUUID();
    save({ key, pct: 0 });
    const poll = setInterval(
      () =>
        void desktop!
          .Progress(key)
          .then((pct) => save((s) => s && { key, pct })),
      200,
    );
    try {
      const name = await desktop!.DownloadClientUpdateManual(key);
      if (name) say({ text: "'" + name + "' 저장했습니다.", key: Date.now() });
    } catch (e) {
      say({ text: String(e), key: Date.now() });
    } finally {
      clearInterval(poll);
      save(undefined);
    }
  }
  // A clicked alert: the tray in the desktop app, the notification on the web.
  const jumps = useRef({
    room: (_: string) => {},
    calendar: () => {},
    main: (_: MainNav) => {},
  });
  useEffect(() => {
    if (popout) return;
    const room = (cid: string) => jumps.current.room(cid);
    const web = (e: Event) => room((e as CustomEvent<string>).detail);
    window.addEventListener("lm-open-channel", web);
    const runtime = (window as any).runtime;
    const off = [
      runtime?.EventsOn("lm:open-channel", room),
      runtime?.EventsOn("lm:open-calendar", () => jumps.current.calendar()),
      onMainNav((nav) => jumps.current.main(nav)),
    ];
    return () => {
      window.removeEventListener("lm-open-channel", web);
      for (const stop of off) stop?.();
    };
  }, []);
  useEffect(() => {
    function sync() {
      status(usersOnline());
    }
    window.addEventListener("lm-status", sync);
    return () => window.removeEventListener("lm-status", sync);
  }, []);
  const [panel, open] = useState(""),
    [term, search] = useState(""),
    [searching, setSearching] = useState(false),
    [matches, results] = useState<Post[]>([]),
    [picker, emoji] = useState("");
  const [serverChannels, setChannels] = useState<Channel[]>([]);
  const [flags, setFlags] = useState<Record<string, Partial<Channel>>>({});
  const syncToken = useRef(0);
  const channels = React.useMemo(() => {
    if (!Object.keys(flags).length) return serverChannels;
    return serverChannels
      .map((c) => ({ ...c, ...flags[c.id + ":" + c.joined_seq] }))
      .sort((a, b) => b.is_pinned - a.is_pinned);
  }, [serverChannels, flags]);
  const togglePin = (c: Channel) =>
    change(
      c,
      "pin",
      { pinned: !c.is_pinned },
      {
        is_pinned: Number(!c.is_pinned),
      },
    );
  const setNotify = (c: Channel, level: NotifyLevel) =>
    change(
      c,
      "mute",
      { level },
      {
        notify_level: level,
        is_muted: Number(level === "off"),
      },
    );
  // Its place in the list is the server's to choose, so it is asked first.
  async function toggleFavorite(c: Channel) {
    try {
      await request("channels/" + c.id + "/favorite", "PATCH", {
        favorite: !c.is_favorite,
      });
      syncToken.current++;
    } catch (e) {
      report(e);
    } finally {
      pending.current = true;
    }
  }
  // Shown at once, and taken back if the server refuses.
  async function change(
    c: Channel,
    kind: "pin" | "mute",
    body: object,
    patch: Partial<Channel>,
  ) {
    const key = c.id + ":" + c.joined_seq;
    if (flags[key]) return;
    setFlags((v) => ({ ...v, [key]: patch }));
    try {
      await request("channels/" + c.id + "/" + kind, "PATCH", body);
      syncToken.current++;
      setChannels((rows) =>
        rows
          .map((row) =>
            row.id + ":" + row.joined_seq === key ? { ...row, ...patch } : row,
          )
          .sort((a, b) => b.is_pinned - a.is_pinned),
      );
    } catch (e) {
      report(e);
    } finally {
      setFlags((v) => {
        const next = { ...v };
        delete next[key];
        return next;
      });
      pending.current = true;
    }
  }
  const [visibility, scope] = useState("O"),
    [mode, popup] = useState<Mode>(""),
    [filter, query] = useState("");
  const [id, select] = useState(popout),
    [hist, setHist] = useState<History>(),
    [root, thread] = useState(""),
    [err, error] = useState(""),
    [offline, down] = useState(false),
    [side, menu] = useState(false);
  const [busy, wait] = useState(false),
    [bottom, pinned] = useState(true),
    [loading, load] = useState(true);
  const current = useRef(popout),
    cache = useRef<History | undefined>(undefined),
    pending = useRef(true),
    timeline = useRef<HTMLDivElement>(null),
    threadList = useRef<HTMLDivElement>(null),
    chatBody = useRef<HTMLDivElement>(null),
    threadBody = useRef<HTMLDivElement>(null);
  // Rooms recently left, kept in this window's memory only (never on disk):
  // newest last, at most 15, only their live end. Every use is gated, see
  // remember() and the purge in the refresh below.
  const rooms = useRef(
      new Map<string, { hist: History; scrollTop: number; atBottom: boolean }>(),
    ),
    selectionGen = useRef(0),
    restoreTop = useRef<{ id: string; top: number } | undefined>(undefined),
    restored = useRef(""),
    bottomNow = useRef(true),
    offlineNow = useRef(false),
    [unverified, markUnverified] = useState("");
  // Another account or server, or this window closing: nothing may outlive it.
  useEffect(() => {
    const kept = rooms.current;
    return () => {
      kept.clear();
      clearPreviewFlights();
    };
  }, [user.Id]);
  const [collapsed, collapse] = useState(
    () => localStorage.getItem("sidebarCollapsed") === "yes",
  );
  // The search box above the sidebar tabs.
  const [quick, filterList] = useState("");
  const pickFirst = useRef<() => void>(() => {});
  function closeFinder() {
    filterList("");
    if (document.activeElement === quickInput.current)
      quickInput.current?.blur();
  }
  const quickInput = useRef<HTMLInputElement>(null);
  const { ask, dialog } = useConfirm();
  const actionsPanel = useChannelActions(
    channels,
    user,
    online,
    () => {
      pending.current = true;
    },
    report,
    togglePin,
    setNotify,
    toggleFavorite,
  );
  function openFinder() {
    frame(() => {
      quickInput.current?.focus({ preventScroll: true });
      quickInput.current?.select();
    });
  }
  function toggleSidebar(value: boolean) {
    collapse(value);
    localStorage.setItem("sidebarCollapsed", value ? "yes" : "no");
  }
  const active = channels.find((c) => c.id === id && c.joined_seq !== null);
  // Below this width the list is a drawer, matching workspace.css.
  const narrow = useNarrow();
  useEffect(() => {
    if (!narrow) menu(false);
  }, [narrow]);
  // An error shows in the panel in front, not behind its backdrop.
  const front = useSyncExternalStore(watchModals, topPanel);
  const notice = (
    <button role="alert" className="warning" onClick={() => error("")}>
      {err} <X aria-hidden="true" className="noticeX" />
    </button>
  );
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented) return;
      const modals = document.querySelectorAll("dialog[open]");
      if (e.key === "Escape") {
        if (document.querySelector(".confirmDialog[open],.lightbox[open]"))
          return;
        if (picker) {
          e.preventDefault();
          emoji("");
          return;
        }
        if (!modals.length && quick) {
          e.preventDefault();
          closeFinder();
          return;
        }
        if (!modals.length && side) {
          e.preventDefault();
          menu(false);
        }
        return;
      }
      if (!e.ctrlKey || e.altKey || !["f", "k"].includes(e.key.toLowerCase()))
        return;
      if (e.key.toLowerCase() === "k") {
        if (popout) return;
        e.preventDefault();
        if (modals.length) return;
        toggleSidebar(false);
        menu(matchMedia("(max-width:730px)").matches);
        openFinder();
        return;
      }
      e.preventDefault();
      if (
        !active ||
        document.querySelector("dialog[open]:not(.conversationModal)")
      )
        return;
      if (panel === "검색") {
        const input = document.querySelector<HTMLInputElement>(".find");
        input?.focus();
        input?.select();
        return;
      }
      menu(false);
      showThread("");
      open("검색");
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [active, panel, picker, side, popout, !!quick]);
  useEffect(() => {
    if (popout && active) document.title = active.name + " · 랜톡";
  }, [popout, active?.name]);
  bottomNow.current = bottom;
  offlineNow.current = offline;
  const posts =
    hist?.id === id && active && hist.joined === active.joined_seq
      ? hist.posts
      : [];
  const roots = posts;
  const [replies, setReplies] = useState<Post[]>([]);
  const [patch, setPatch] = useState<{
    id: string;
    values: Partial<Post>;
    emoji?: string;
  }>();
  const [threadLoading, loadingThread] = useState(false);
  // A fast answer never flashes a placeholder; a slow one shows it after 100ms.
  const lateChat = useDelayedFlag(!!active && !hist && !offline && !err, 100),
    lateThread = useDelayedFlag(threadLoading && !offline, 100),
    lateLoad = useDelayedFlag(loading && !active, 100);
  const room = active ? roomKey(id, active.joined_seq) : "";
  // What the main input is sending shows as the timeline's last row. The
  // snapshot is only its state, so typing does not redraw this window.
  const mainDraft = active ? draftOf(room, id) : undefined;
  const sendState = useSyncExternalStore(
    mainDraft?.subscribe ?? noStore.subscribe,
    () => (mainDraft ? (mainDraft.busy ? 2 : 0) + (mainDraft.retry ? 1 : 0) : 0),
  );
  const sending = sendState > 0;
  const lastAck = useRef("");
  const allMarks = useSyncExternalStore(watchDrafts, draftMarks);
  const marks = React.useMemo(() => readMarks(allMarks).byKey, [allMarks]);
  // A reply has nowhere to go once its first message is deleted.
  useEffect(() => {
    const gone = new Set(
      [...posts, ...(parent ? [parent] : [])]
        .filter((p) => p.delete_at)
        .map((p) => room + p.id),
    );
    if (room && gone.size) void dropDrafts((key) => gone.has(key));
  }, [room, hist, replies]);
  // Those further back are not in the list, so ask once on entering the room.
  const entered = !!room && !!posts.length;
  useEffect(() => {
    if (!entered) return;
    for (const rootId of threadDrafts(room)) {
      if (posts.some((p) => p.id === rootId)) continue;
      const drop = () => void dropDrafts((key) => key === room + rootId);
      request("posts/" + rootId + "/thread")
        .then((rows: Post[]) => {
          if (rows[0]?.delete_at) drop();
        })
        .catch((e) => {
          if (e instanceof Failure && [403, 404, 410].includes(e.status))
            drop();
        });
    }
  }, [room, entered]);
  // Another account, another server, or the window itself closing.
  useEffect(() => {
    const quit = (e: PageTransitionEvent) => {
      if (!e.persisted) void dropDrafts(() => true);
    };
    window.addEventListener("pagehide", quit);
    return () => {
      window.removeEventListener("pagehide", quit);
      void dropDrafts(() => true);
    };
  }, []);
  const openRoot = useRef("");
  useArrival(
    timeline,
    roots,
    !!hist?.live && !offline,
    id + ":" + active?.joined_seq,
  );
  useArrival(threadList, replies, !threadLoading && !offline, root);
  const [scopeSearch, scopeTo] = useState("current");
  const [focusPost, highlight] = useState("");
  const [jumpTo, jump] = useState<Post>();
  const pageLock = useRef(false),
    anchor = useRef<{ height: number; top: number; id: string } | undefined>(
      undefined,
    );
  // The thread's first message stays with the open thread even when the list
  // behind it has let go of it.
  const held = useRef<Post | undefined>(undefined);
  const parent =
    roots.find((p) => p.id === root) ||
    (held.current?.id === root ? held.current : undefined);
  held.current = parent;
  useEffect(() => {
    let stale = false;
    if (root && parent)
      request("posts/" + root + "/thread")
        .then((rows: Post[]) => {
          if (!stale) {
            held.current = rows[0];
            setReplies(rows.slice(1));
            loadingThread(false);
          }
        })
        .catch((e) => {
          if (!stale) {
            loadingThread(false);
            report(e);
          }
        });
    return () => {
      stale = true;
    };
  }, [root, hist]);
  async function more(newer = false) {
    const prev = cache.current,
      el = timeline.current;
    if (
      !prev ||
      !el ||
      pageLock.current ||
      !(newer ? prev.has_newer : prev.has_more)
    )
      return;
    pageLock.current = true;
    try {
      const seq = (newer ? prev.posts.at(-1) : prev.posts[0])!.created_seq;
      const page = await request(
        "channels/" +
          prev.id +
          "/posts?limit=50&" +
          (newer ? "after_seq" : "before_seq") +
          "=" +
          seq,
      );
      if (cache.current !== prev || page.joined_seq !== prev.joined) return;
      if (!newer)
        anchor.current = {
          id: prev.id,
          height: el.scrollHeight,
          top: el.scrollTop,
        };
      const next = {
        ...prev,
        live: false,
        posts: newer
          ? [...prev.posts, ...page.posts]
          : [...page.posts, ...prev.posts],
        ...(newer
          ? { has_newer: page.has_newer }
          : { has_more: page.has_more }),
      };
      cache.current = next;
      setHist(next);
    } catch (e) {
      report(e);
    } finally {
      pageLock.current = false;
    }
  }
  // A reminder or a banner knows only ids, so the row comes from its thread.
  async function gotoRef(r: PostRef) {
    try {
      const rows: Post[] = await request(
        "posts/" + (r.root_id || r.post_id) + "/thread",
      );
      const p = rows.find((row) => row.id === r.post_id);
      if (p) await locate(p);
    } catch (e) {
      report(e);
    }
  }
  async function locate(p: Post) {
    const target = channels.find(
      (c) => c.id === p.channel_id && c.joined_seq !== null,
    );
    if (!target) return;
    if (
      target.id === id &&
      roots.some((row) => row.id === (p.root_id || p.id))
    ) {
      showThread(p.root_id || "");
      pinned(false);
      jump(p);
      return;
    }
    try {
      const page = await request(
        "channels/" + target.id + "/posts?limit=50&around_seq=" + p.created_seq,
      );
      if (page.joined_seq !== target.joined_seq) return;
      choose(target.id);
      showThread(p.root_id || "");
      pinned(false);
      const data = {
        id: target.id,
        joined: page.joined_seq,
        cursor: page.latest_seq,
        mentions: target.mentions,
        posts: page.posts,
        has_more: page.has_more,
        has_newer: page.has_newer,
      };
      cache.current = data;
      setHist(data);
      jump(p);
    } catch (e) {
      report(e);
    }
  }
  useLayoutEffect(() => {
    if (!jumpTo || jumpTo.channel_id !== id) return;
    const rootEl = timeline.current?.querySelector<HTMLElement>(
      '[data-post="' + (jumpTo.root_id || jumpTo.id) + '"]',
    );
    rootEl?.scrollIntoView({ block: "center" });
    const item = jumpTo.root_id
      ? threadList.current?.querySelector<HTMLElement>(
          '[data-post="' + jumpTo.id + '"]',
        )
      : rootEl;
    if (item) {
      item.scrollIntoView({ block: "center" });
      item.focus({ preventScroll: true });
      highlight(jumpTo.id);
      jump(undefined);
    }
  }, [hist, replies, jumpTo, id]);
  useEffect(() => {
    if (focusPost) {
      const timer = setTimeout(() => highlight(""), 1500);
      return () => clearTimeout(timer);
    }
  }, [focusPost]);
  // Only at the newest end, with nothing being read, reached or edited above.
  const following = useRef(false);
  following.current = bottom && !jumpTo && !focusPost && !editing;
  const last = roots.filter((p) => !p.delete_at && !p.post_type).at(-1);
  const firstUnread = roots.find(
    (p) =>
      !p.post_type &&
      !p.delete_at &&
      p.user_id !== user.Id &&
      p.created_seq > (active?.last_read_root_seq || 0),
  );
  function closePanel() {
    edit("");
    write("");
    open("");
    search("");
    results([]);
    emoji("");
  }
  function showThread(key: string) {
    closePanel();
    jump(undefined);
    setReplies([]);
    openRoot.current = key;
    loadingThread(!!key);
    thread(key);
  }
  // Searching every room asks again only when told to: a new message
  // elsewhere must not rerun it. The one room on screen follows its history.
  const [asked, again] = useState(0),
    answered = useRef(0);
  const follow = panel === "검색" && scopeSearch === "all" ? undefined : hist;
  useEffect(() => {
    results([]);
    if (!panel || !id || (panel === "검색" && !term.trim())) {
      setSearching(false);
      return;
    }
    // Loading spans the debounce too, so "nothing found" never flashes first.
    setSearching(true);
    let cancelled = false;
    const now = panel !== "검색" || answered.current !== asked;
    answered.current = asked;
    const timeout = setTimeout(
      () => {
        request(
          panel === "검색"
            ? "search?" +
                (scopeSearch === "current" ? "channel_id=" + id + "&" : "") +
                "q=" +
                encodeURIComponent(term.trim())
            : "channels/" + id + (panel === "멘션" ? "/mentions" : "/pins"),
        )
          .then((items: Post[]) => {
            if (!cancelled) {
              results(items);
              setSearching(false);
            }
          })
          .catch((e) => {
            if (!cancelled) {
              setSearching(false);
              report(e);
            }
          });
      },
      now ? 0 : 180,
    );
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [id, panel, term, follow, scopeSearch, asked]);
  // The room being left goes to the side, but only a live end that is still
  // a room this account belongs to, as of the last list from the server.
  function remember() {
    const h = cache.current,
      el = timeline.current,
      key = current.current;
    if (popout || !h || !key || h.id !== key || h.has_newer || offlineNow.current)
      return;
    const ch = previous.current?.find((c) => c.id === key);
    if (!ch || ch.joined_seq === null || ch.joined_seq !== h.joined) return;
    const cut = h.posts.length > 200;
    rooms.current.delete(key);
    rooms.current.set(key, {
      hist: {
        ...h,
        live: false,
        posts: cut ? h.posts.slice(-200) : h.posts,
        has_more: h.has_more || cut,
      },
      scrollTop: el?.scrollTop ?? 0,
      atBottom: bottomNow.current || cut,
    });
    while (rooms.current.size > 15)
      rooms.current.delete(rooms.current.keys().next().value!);
  }
  function choose(next: string) {
    if (current.current !== next) {
      remember();
      current.current = next;
      selectionGen.current++;
      cache.current = undefined;
      select(next);
      setHist(undefined);
      showThread("");
      pinned(true);
      restoreTop.current = undefined;
      restored.current = "";
      // Open rooms and DMs come back at once while the connection is up and
      // the membership is the one seen last; the refresh below then checks it.
      // A private room never does: it waits for the fresh list (see refresh).
      const saved = rooms.current.get(next),
        ch = previous.current?.find((c) => c.id === next);
      if (
        saved &&
        ch &&
        !popout &&
        !offlineNow.current &&
        ch.type !== "P" &&
        ch.joined_seq !== null &&
        ch.joined_seq === saved.hist.joined
      ) {
        rooms.current.delete(next);
        const h = { ...saved.hist, live: false };
        cache.current = h;
        setHist(h);
        pinned(saved.atBottom);
        restoreTop.current = saved.atBottom
          ? undefined
          : { id: next, top: saved.scrollTop };
        restored.current = next;
        markUnverified(next);
      }
    }
    pending.current = true;
    popup("");
    menu(false);
    error("");
  }
  function report(e: unknown) {
    if (e instanceof Failure && e.status === 403)
      rooms.current.delete(current.current);
    error(e instanceof Error ? e.message : String(e));
  }
  useEffect(() => {
    let running = false,
      ended = false,
      version = -1,
      retries = 0,
      timer = 0;
    const refresh = async () => {
      running = true;
      let delay = desktopDelay();
      try {
        const g = await generation();
        if (ended) return;
        if (g < 0) {
          rooms.current.clear();
          down(true);
          await reconnect();
          if (ended) return;
          version = -1;
          pending.current = true;
        }

        if (pending.current || g !== version) {
          pending.current = false;
          const token = syncToken.current,
            selected = current.current;
          const chans: Channel[] = await request("channels");
          if (ended) return;
          if (token !== syncToken.current || selected !== current.current) {
            pending.current = true;
            return;
          }
          if (previous.current && !popout)
            notify(previous.current, chans, selected);
          previous.current = chans;
          setChannels(chans);
          keepRooms(chans);
          // Whatever no longer matches the server's list is forgotten, a
          // private room at the slightest change, so nothing from before a
          // removal or a rejoin can ever be shown again.
          for (const [rid, saved] of rooms.current) {
            const c = chans.find((x) => x.id === rid);
            if (
              !c ||
              c.joined_seq === null ||
              c.joined_seq !== saved.hist.joined ||
              (c.type === "P" &&
                (c.latest_seq !== saved.hist.cursor ||
                  c.mentions !== saved.hist.mentions))
            )
              rooms.current.delete(rid);
          }
          let ch = chans.find(
            (c) => c.id === current.current && c.joined_seq !== null,
          );
          if (!ch && popout) {
            cache.current = undefined;
            setHist(undefined);
            showThread("");
            popup("");
          } else if (!ch) {
            ch = chans.find((c) => c.joined_seq !== null);
            if (ch || current.current) choose(ch?.id || "");
          }
          if (ch) {
            const key = ch.id;
            if (cache.current && cache.current.joined !== ch.joined_seq) {
              cache.current = undefined;
              setHist(undefined);
              showThread("");
              popup("");
            }
            if (!cache.current && !popout) {
              // A private room comes back only now, after this fresh list
              // confirmed the membership and showed no change.
              const saved = rooms.current.get(key);
              rooms.current.delete(key);
              if (
                saved &&
                ch.joined_seq !== null &&
                saved.hist.joined === ch.joined_seq
              ) {
                const h = { ...saved.hist, live: false };
                cache.current = h;
                setHist(h);
                pinned(saved.atBottom);
                restoreTop.current = saved.atBottom
                  ? undefined
                  : { id: key, top: saved.scrollTop };
                restored.current = key;
              }
            }
            const base = cache.current,
              gen = selectionGen.current;
            const data = await history(
              ch,
              base,
              () => following.current && ch.id === current.current,
            );
            const snapshotted = !!base && data !== base && data.live === undefined;
            if (data !== base && (version < 0 || restored.current === key))
              data.live = false;
            if (cache.current !== base || gen !== selectionGen.current)
              pending.current = true;
            else if (!ended && current.current === key) {
              cache.current = data;
              setHist(data);
              if (restored.current === key) {
                // A snapshot replaced the saved window: its place is gone.
                if (snapshotted) {
                  restoreTop.current = undefined;
                  pinned(true);
                }
                restored.current = "";
              }
              markUnverified("");
            }
          }
          version = g;

          load(false);
        }
        down(false);
        retries = 0;
      } catch (e) {
        if (ended) return;
        pending.current = true;
        if (e instanceof Failure && e.status === 401) {
          rooms.current.clear();
          clearPreviewFlights();
          ended = true;
          void exit(false);
          return;
        }
        if (e instanceof Failure && e.status === 403) {
          rooms.current.delete(current.current);
          cache.current = undefined;
          setHist(undefined);
          showThread("");
          if (!popout) choose("");
        } else {
          rooms.current.clear();
          down(true);
          delay =
            Math.min(15000, 500 * 2 ** Math.min(retries++, 5)) +
            Math.random() * 400;
        }
      } finally {
        running = false;
        if (!ended) timer = window.setTimeout(refresh, delay);
      }
    };
    function desktopDelay() {
      return (window as any).go ? 250 : 120;
    }
    function wake() {
      pending.current = true;
      if (!running && !ended) {
        clearTimeout(timer);
        retries = 0;
        void refresh();
      }
    }
    window.addEventListener("online", wake);
    window.addEventListener("lm-retry", wake);
    void refresh();
    return () => {
      ended = true;
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      window.removeEventListener("lm-retry", wake);
    };
  }, []);
  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = undefined;
    if (timeline.current && saved?.id === id) {
      timeline.current.scrollTop =
        saved.top + timeline.current.scrollHeight - saved.height;
      return;
    }
    const back = restoreTop.current;
    if (timeline.current && back?.id === id) {
      restoreTop.current = undefined;
      timeline.current.scrollTop = back.top;
      return;
    }
    if (timeline.current && bottom && !hist?.has_newer)
      timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [hist, bottom, sending]);
  useLayoutEffect(() => {
    if (threadList.current && !jumpTo && !focusPost)
      threadList.current.scrollTop = threadList.current.scrollHeight;
  }, [root, replies]);
  useEffect(() => {
    const mark = () => {
      if (
        active &&
        bottom &&
        !hist?.has_newer &&
        last &&
        last.created_seq > active.last_read_root_seq &&
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        !offline &&
        unverified !== id
      ) {
        void request("channels/" + id + "/read", "POST", {
          seq: last.created_seq,
        })
          .then(() => {
            pending.current = true;
          })
          .catch(report);
      }
    };
    mark();
    window.addEventListener("focus", mark);
    return () => window.removeEventListener("focus", mark);
  }, [
    id,
    last?.created_seq,
    active?.last_read_root_seq,
    bottom,
    offline,
    unverified,
  ]);
  // Attachments can only be given back while the session still lives.
  async function leave() {
    rooms.current.clear();
    clearPreviewFlights();
    await Promise.race([
      dropDrafts(() => true),
      new Promise((done) => setTimeout(done, 2000)),
    ]);
    await exit(true);
  }
  async function task(fn: () => Promise<void>) {
    if (busy) return;
    wait(true);
    error("");
    try {
      await fn();
      pending.current = true;
    } catch (e) {
      report(e);
    } finally {
      wait(false);
    }
  }
  function show(m: Mode) {
    query("");
    popup(m);
    error("");
    if (m === "채널 찾기") pending.current = true;
    if (m === "채널 만들기") scope("O");
  }
  function navigate(path: string, data: object) {
    return task(async () => {
      const res = await request(path, "POST", data);
      choose(res.id);
    });
  }
  function compose(parentId = "") {
    return async (
      message: string,
      client_request_id: string,
      file_ids: string[],
    ) => {
      if (!active || current.current !== active.id) throw Error("채널 전환 중");
      if (!parentId) lastAck.current = "";
      try {
        const ack: Post = await request(
          "channels/" + active.id + "/posts",
          "POST",
          {
            message,
            client_request_id,
            file_ids,
            root_id: parentId,
          },
        );
        pending.current = true;
        if (!parentId) lastAck.current = ack.id;
        // Keep the event cursor unchanged. Replay merges this ACK by server ID.
        const saved = cache.current;
        if (
          saved?.id === active.id &&
          saved.joined === active.joined_seq &&
          current.current === active.id
        ) {
          if (
            !parentId &&
            !saved.has_newer &&
            !saved.posts.some((p) => p.id === ack.id)
          ) {
            const next = { ...saved, posts: [...saved.posts, ack], live: true };
            cache.current = next;
            setHist(next);
          } else if (parentId && openRoot.current === parentId) {
            setReplies((rows) =>
              rows.some((p) => p.id === ack.id) ? rows : [...rows, ack],
            );
          }
        }
        if (active.id !== current.current) return;
        if (!parentId) {
          if (cache.current?.has_newer) cache.current = undefined;
          pinned(true);
        }
        error("");
      } catch (e) {
        // Elsewhere by now: the sidebar and the thread button say so instead.
        if (
          active.id === current.current &&
          (!parentId || parentId === openRoot.current)
        )
          report(e);
        throw e;
      }
    };
  }
  async function decorate(p: Post, emoji?: string) {
    if (busy || patch) return;
    const own = (r: Post["reactions"][number]) =>
      r.user === user.Id && r.emoji === emoji;
    const remove = emoji ? p.reactions.some(own) : !!p.is_pinned;
    const values = emoji
      ? {
          reactions: remove
            ? p.reactions.filter((r) => !own(r))
            : [...p.reactions, { user: user.Id, emoji }],
        }
      : { is_pinned: Number(!remove) };
    setPatch({ id: p.id, values, emoji });
    try {
      const ack: Post = await request(
        "posts/" + p.id + (emoji ? "/reactions" : "/pin"),
        remove ? "DELETE" : "POST",
        emoji ? { emoji } : {},
      );
      const merge = (rows: Post[]) =>
        rows.map((row) =>
          row.id === p.id && !row.delete_at
            ? {
                ...row,
                ...(emoji
                  ? { reactions: ack.reactions }
                  : { is_pinned: ack.is_pinned }),
              }
            : row,
        );
      const saved = cache.current;
      if (saved?.id === p.channel_id && saved.joined === active?.joined_seq) {
        const next = { ...saved, posts: merge(saved.posts) };
        cache.current = next;
        setHist(next);
        setReplies(merge);
      }
      results(merge);
    } catch (e) {
      report(e);
    } finally {
      setPatch(undefined);
      pending.current = true;
    }
  }
  const act = useRef<PostActions>(null!);
  act.current = {
    write,
    cancel: () => edit(""),
    save: (p) => {
      if (draft.trim()) modify(p, draft);
    },
    remove: (p) =>
      ask({
        title: "메시지 삭제",
        detail: "이 메시지를 삭제할까요?",
        action: () => modify(p),
      }),
    edit: start,
    decorate: (p, value) => void decorate(p, value),
    pick: emoji,
    openThread: showThread,
    remind: remindAt,
    bookmark: (p) =>
      void saveBookmark("post", p.id).then((text) =>
        say({ text, key: Date.now() }),
      ),
    todo: (p) =>
      setTodo({
        title: (p.message || "(첨부파일)").slice(0, 200),
        source_post_id: p.id,
        channel_id: channels.find(
          (c) => c.id === p.channel_id && c.type !== "D",
        )?.id,
      }),
    readMention: (p) =>
      void task(async () => {
        await request("mentions/read", "POST", { post_ids: [p.id] });
      }),
  };
  // Without a text, deletes.
  function modify(p: Post, text?: string) {
    void task(async () => {
      await request(
        "posts/" + p.id,
        text === undefined ? "DELETE" : "PATCH",
        text === undefined ? undefined : { message: text },
      );
      edit("");
      write("");
      again((n) => n + 1);
    });
  }
  function message(p: Post, inThread = false) {
    const patched = patch?.id === p.id && !p.delete_at;
    if (patched) p = { ...p, ...patch.values };
    const key = p.id + inThread,
      open = editing === key;
    return (
      <PostRow
        key={p.id}
        p={p}
        me={user.Id}
        inThread={inThread}
        half={pref("clock") === "12"}
        highlighted={focusPost === p.id}
        draft={open ? draft : undefined}
        busy={open && busy}
        picking={picker === key}
        reacting={patched ? patch.emoji || "pin" : ""}
        unsent={(!inThread && root !== p.id && marks.get(room + p.id)) || ""}
        admin={user.Role === "admin"}
        act={act}
      />
    );
  }
  const choices = channels.filter((c) => c.joined_seq === null);
  const found = choices.filter((c) =>
    c.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  jumps.current = {
    room: (cid) => {
      if (!channels.some((c) => c.id === cid && c.joined_seq !== null)) return;
      showFiles(false);
      choose(cid);
    },
    calendar: () => openTool("calendar"),
    main: (nav) => {
      if (nav.kind === "calendar" || nav.kind === "workhub")
        return openTool(nav.kind);
      showFiles(false);
      setTool(nav.kind === "post" ? "" : nav.kind);
      if (nav.kind === "post") void gotoRef(nav.ref);
      if (nav.kind === "notices")
        showNotice((n) => ({ id: nav.id || "", key: n.key + 1 }));
    },
  };
  function openConversation(next: string) {
    closeFinder();
    const previous = timeline.current;
    if (
      !previous ||
      id === next ||
      !motionEnabled() ||
      !document.startViewTransition
    )
      return choose(next);
    const transition = document.startViewTransition(() => {
      if (previous.isConnected) flushSync(() => choose(next));
    });
    void transition.ready.catch(() => {});
  }
  return (
    <PollsProvider
      cid={id}
      me={user.Id}
      admin={user.Role === "admin"}
      onLayout={() => {
        if (timeline.current && following.current && !cache.current?.has_newer)
          timeline.current.scrollTop = timeline.current.scrollHeight;
      }}
    >
    <div className="workspace">
      {err &&
        !mode &&
        front &&
        createPortal(<div className="modalError">{notice}</div>, front)}
      {!popout && <Reminders key={user.Id} channels={channels} />}
      <Profiles
        me={user.Id}
        status={online}
        rename={rename}
        dm={(uid) => {
          actionsPanel.close();
          showThread("");
          popup("");
          if (!popout) void navigate("channels/dm", { user_id: uid });
          else {
            const win = !desktop
              ? window.open(
                  "about:blank",
                  "_blank",
                  "popup,width=460,height=680",
                )
              : null;
            void request("channels/dm", "POST", { user_id: uid })
              .then(({ id }) => {
                if (desktop)
                  return desktop.OpenChannelWindow(id, "다이렉트 메시지");
                if (win) win.location.href = "/?popout=1&channel=" + id;
              })
              .catch(report);
          }
        }}
      >
        {!popout && (
          <nav
            className={(side ? "open " : "") + (collapsed ? "collapsed" : "")}
          >
            <div className="brand">
              <div>
                <img src="/favicon.svg" width={22} height={22} alt="" />
                <strong>랜톡</strong>
                <button
                  className="mobile"
                  aria-label="목록 닫기"
                  onClick={() => menu(false)}
                >
                  <X />
                </button>
              </div>
              <div className="brandTools">
                <button
                  className="calendarEntry"
                  onClick={() => openTool("calendar")}
                >
                  <Calendar />
                  일정
                </button>
                <button className="wikiEntry" onClick={() => openTool("wiki")}>
                  <BookOpen />
                  위키
                </button>
                <button
                  className="filesEntry"
                  title="통합 파일 탐색기"
                  aria-label="파일 탐색기"
                  onClick={() => showFiles(true)}
                >
                  <FolderOpen />
                  파일
                </button>
                <ToolsButton
                  open={(what) => {
                    showNotice({ id: "", key: 0 });
                    setTool(what);
                  }}
                  openWindow={(win, tab, tool) => {
                    if (tab) return openHub({ tab });
                    if (tool) tellToolbox(tool);
                    openTool(win);
                  }}
                />
              </div>
            </div>
            <Sidebar
              channels={channels}
              selected={id}
              online={online}
              quick={quick}
              clearQuick={() => filterList("")}
              finder={
                <input
                  className="quick"
                  ref={quickInput}
                  aria-label="채널 및 대화 필터"
                  placeholder="사용자 · 채널 검색 (Ctrl+K)"
                  value={quick}
                  onChange={(e) => filterList(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closeFinder();
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      pickFirst.current();
                    }
                  }}
                />
              }
              pickFirst={pickFirst}
              open={openConversation}
              start={(uid) => {
                closeFinder();
                void navigate("channels/dm", { user_id: uid });
              }}
              browse={show}
              menu={actionsPanel.show}
              togglePin={togglePin}
              toggleFavorite={toggleFavorite}
              setNotify={setNotify}
              refresh={() => {
                pending.current = true;
              }}
              report={report}
            />
            <div className="identity">
              <div className="self">
                <Photo id={user.Id} name={display} />
                <b>{display}</b>
              </div>
              <Status
                state={online[user.Id]}
                offline={offline}
                report={report}
              />
              <Preferences
                open={() => show("설정")}
                logout={() =>
                  hasUnsent()
                    ? ask({
                        title: "로그아웃",
                        detail:
                          "보내지 않은 글이나 첨부가 있습니다. 로그아웃하면 사라집니다.",
                        accept: "로그아웃",
                        action: () => void leave(),
                      })
                    : void leave()
                }
              />
              {!desktop && <WebClientDownload variant="sidebar" />}
            </div>
          </nav>
        )}
        {!popout && (
          <div
            className="sideBackdrop"
            data-open={side || undefined}
            aria-hidden="true"
            onClick={() => menu(false)}
          />
        )}
        <div className="stage">
          <header>
            {!popout && (
              <button
                aria-label="채널 목록"
                title="채널 목록 접기 / 펼치기"
                aria-expanded={narrow ? side : !collapsed}
                onClick={() => {
                  if (narrow) menu(!side);
                  else toggleSidebar(!collapsed);
                }}
              >
                {(narrow ? !side : collapsed) ? (
                  <PanelLeftOpen />
                ) : (
                  <PanelLeftClose />
                )}
              </button>
            )}
            {active ? (
              <>
                <Icon ch={active} />
                <strong>{active.name}</strong>
                {["검색", "고정 글", "멘션"].map((v, i) => (
                  <button
                    key={v}
                    title={v}
                    aria-label={v}
                    aria-pressed={panel === v}
                    onClick={() => {
                      showThread("");
                      open(panel === v ? "" : v);
                    }}
                  >
                    {[<Search />, <Pin />, <AtSign />][i]}
                    {i === 2 && active.mentions > 0 && active.mentions}
                  </button>
                ))}
                <ChatMore
                  channel={active}
                  goto={(r) => void gotoRef(r)}
                  exportChat={exportOf}
                  newPoll={() => setPollOpen(true)}
                  newNotice={() => setNoticeNew(true)}
                  openMeetings={() =>
                    openHub({ tab: "meetings", channel_id: active.id })
                  }
                  openRunbooks={() =>
                    openHub({ tab: "runbooks", channel_id: active.id })
                  }
                />
                {active.type !== "D" && (
                  <button
                    title="채널 관리"
                    onClick={() => actionsPanel.show(active)}
                  >
                    <Users />
                    멤버
                  </button>
                )}
              </>
            ) : (
              <strong>대화</strong>
            )}
          </header>
          <DueBanner goto={(r) => void gotoRef(r)} />
          {!popout &&
            serverVersion &&
            serverVersion !== APP_VERSION &&
            versionSeen !== serverVersion && (
              <div className="warning versionBanner" role="status">
                <span
                  title={`서버 버전(v${serverVersion})과 앱 버전(v${APP_VERSION})이 다릅니다. 최신 버전으로 업데이트하세요.`}
                >
                  서버 버전(v{serverVersion})과 앱 버전(v{APP_VERSION})이
                  다릅니다. 최신 버전으로 업데이트하세요.
                </span>
                {update?.CanApply && (
                  <button
                    className="updateAction"
                    onClick={() =>
                      ask({
                        title: "새 버전으로 업데이트",
                        detail:
                          "v" +
                          update.Version +
                          " 패치를 내려받아 검증한 뒤 앱을 자동으로 재시작합니다. 작성 중인 내용이 있다면 먼저 저장하세요.",
                        accept: "지금 업데이트",
                        safe: true,
                        action: () => apply(update),
                      })
                    }
                  >
                    지금 업데이트
                  </button>
                )}
                {update && !update.CanApply && (
                  <button
                    className="updateAction"
                    onClick={() =>
                      saving
                        ? void desktop!.CancelTransfer(saving.key)
                        : void fetchUpdate()
                    }
                  >
                    {saving
                      ? "내려받기 취소 (" + saving.pct + "%)"
                      : "새 버전 내려받기"}
                  </button>
                )}
                <button
                  aria-label="버전 안내 닫기"
                  onClick={() => dismissVersion(serverVersion)}
                >
                  <X />
                </button>
              </div>
            )}
          {offline && (
            <div className="warning">
              연결이 끊겼습니다. 자동으로 다시 연결합니다.
              <button
                onClick={() => window.dispatchEvent(new Event("lm-retry"))}
              >
                지금 다시 연결
              </button>
            </div>
          )}
          {err && !mode && !front && notice}
          {!active ? (
            <div className="welcome">
              {loading ? (
                lateLoad ? (
                  <Skeleton />
                ) : null
              ) : popout ? (
                <p>이 채널에 더 이상 접근할 수 없습니다.</p>
              ) : (
                <>
                  <div className="welcomeIcon">
                    <MessagesSquare size={38} />
                  </div>
                  <h2>대화를 시작해 보세요</h2>
                  <p>팀 채널을 만들거나 동료와 직접 대화하세요.</p>
                  <div>
                    <button
                      className="solid"
                      onClick={() => show("채널 만들기")}
                    >
                      <Plus />
                      채널 만들기
                    </button>
                    <button
                      className="outline"
                      onClick={() => show("채널 찾기")}
                    >
                      채널 찾기
                    </button>
                  </div>
                  {choices.length > 0 && (
                    <button className="link" onClick={() => show("채널 찾기")}>
                      참여 가능한 채널 {choices.length}개 <ArrowRight />
                    </button>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="chatBody" ref={chatBody}>
              <div className="timelineBox">
                <div
                  className="timeline"
                  key={"timeline:" + id + ":" + active.joined_seq}
                  ref={timeline}
                  onAnimationEnd={clearArrival}
                  onScroll={(e) => {
                    const t = e.currentTarget;
                    const end =
                      t.scrollHeight - t.scrollTop - t.clientHeight < 28;
                    pinned(end && !hist?.has_newer);
                    if (t.scrollTop < 65) void more();
                    else if (end) void more(true);
                  }}
                >
                  <div className="stretchBody">
                    {lateChat && <Skeleton />}
                    <div className="intro" hidden={!hist}>
                      <Icon ch={active} />
                      <h2>{active.name}</h2>
                      <p>
                        {active.description ||
                          (active.type === "D"
                            ? "두 사람만 참여하는 대화입니다."
                            : active.type === "P"
                              ? "초대된 멤버만 볼 수 있는 비공개 채널입니다."
                              : "누구나 참여할 수 있는 공개 채널입니다.")}
                      </p>
                    </div>
                    {hist?.has_more && (
                      <button className="link" onClick={() => more()}>
                        이전 대화 더 보기
                      </button>
                    )}
                    {roots.map((p, j) => (
                      <React.Fragment key={p.id}>
                        {(!j ||
                          day(roots[j - 1].created_at) !==
                            day(p.created_at)) && (
                          <div className="day">{day(p.created_at)}</div>
                        )}
                        {p.id === firstUnread?.id && active.unread > 0 && (
                          <div className="day new">여기부터 읽지 않음</div>
                        )}
                        {message(p)}
                      </React.Fragment>
                    ))}
                    {mainDraft &&
                      sending &&
                      !hist?.has_newer &&
                      !roots.some((p) => p.id === lastAck.current) && (
                        <section
                          className={
                            "outgoing" + (mainDraft.retry ? " failed" : "")
                          }
                          role="status"
                        >
                          <Photo id={user.Id} name={display} />
                          <div className="body">
                            <b>{display}</b>{" "}
                            <small>
                              {mainDraft.retry ? "전송 실패" : "전송 중"}
                              {mainDraft.files.length > 0 &&
                                " · 첨부 " + mainDraft.files.length + "개"}
                            </small>
                            <div className="text">
                              {mainDraft.text || mainDraft.files[0]?.name}
                            </div>
                          </div>
                        </section>
                      )}
                  </div>
                </div>
                {!bottom && (
                  <button
                    className="jump"
                    onClick={() => {
                      if (hist?.has_newer) {
                        cache.current = undefined;
                        pending.current = true;
                      }
                      pinned(true);
                    }}
                  >
                    <ArrowDown />
                    최근 메시지
                  </button>
                )}
              </div>
              <Typing key={"typing:" + id} id={id} />
              <Composer
                me={user.Id}
                cid={id}
                draft={draftOf(roomKey(id, active.joined_seq), id)}
                editLast={() =>
                  start(
                    [...roots]
                      .reverse()
                      .find(
                        (p) =>
                          !p.post_type && !p.delete_at && p.user_id === user.Id,
                      ),
                    false,
                  )
                }
                key={id + ":" + active.joined_seq}
                label={active.name + "에 메시지 보내기"}
                send={compose()}
                disabled={offline || !hist}
                wideArea={chatBody}
                outgoing={false}
                schedule={{ pill: true }}
              />
              <div className="dropOverlay" aria-hidden="true">
                여기에 파일을 놓아 첨부하기
              </div>
            </div>
          )}
        </div>
        {active && panel && (
          <Modal label={panel} className="conversationModal" close={closePanel}>
            <header>
              <strong>{panel}</strong>
              <button data-dismiss aria-label="패널 닫기" onClick={closePanel}>
                <X />
              </button>
            </header>
            {panel === "검색" && (
              <Segments
                label="검색 범위"
                choices={{
                  current: active.type === "D" ? "현재 대화" : "현재 채널",
                  all: "전체 채널",
                }}
                value={scopeSearch}
                onChange={scopeTo}
              />
            )}
            {panel === "검색" && (
              <input
                className="find"
                aria-label="메시지 검색"
                autoFocus
                placeholder={
                  scopeSearch === "all"
                    ? "모든 참여 채널에서 검색"
                    : active.type === "D"
                      ? "현재 대화에서 검색"
                      : "현재 채널에서 검색"
                }
                value={term}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing)
                    again((n) => n + 1);
                }}
              />
            )}
            {panel === "멘션" && active.mentions > 0 && (
              <button
                onClick={() =>
                  task(async () => {
                    await request("mentions/read", "POST", { channel_id: id });
                  })
                }
              >
                이 채널의 멘션 모두 읽음
              </button>
            )}
            <div className="timeline">
              <div className="stretchBody">
                {(panel === "검색" ? matches : [...matches].reverse()).map(
                  (p) => (
                    <div
                      className="resultCard"
                      key={p.id}
                      onClick={(e) => {
                        if (
                          !(e.target as HTMLElement).closest(
                            "button,a,input,textarea,dialog.lightbox",
                          )
                        )
                          void locate(p);
                      }}
                    >
                      <button className="replies" onClick={() => locate(p)}>
                        {channels.find((c) => c.id === p.channel_id)?.name} ·
                        원글로 이동 <ArrowRight />
                      </button>
                      {message(p, true)}
                    </div>
                  ),
                )}
                {searching && (
                  <div className="day" role="status">
                    불러오는 중
                  </div>
                )}
                {!searching && !matches.length && (
                  <p className="emptyState panelEmpty">
                    {panel === "고정 글" ? (
                      <Pin aria-hidden="true" />
                    ) : panel === "멘션" ? (
                      <AtSign aria-hidden="true" />
                    ) : (
                      <Search aria-hidden="true" />
                    )}
                    {panel === "검색" && !term.trim()
                      ? "검색어를 입력하세요"
                      : "표시할 메시지가 없습니다"}
                  </p>
                )}
              </div>
            </div>
          </Modal>
        )}
        {parent && (
          <Modal
            label="스레드"
            className="conversationModal"
            close={() => showThread("")}
          >
            <header>
              <strong>스레드</strong>
              <button
                data-dismiss
                aria-label="스레드 닫기"
                onClick={() => showThread("")}
              >
                <X />
              </button>
            </header>
            <div className="threadBody" ref={threadBody}>
              <div
                className="timeline"
                ref={threadList}
                onAnimationEnd={clearArrival}
              >
                <div className="stretchBody">
                  {message(parent, true)}
                  <div className="day">답글</div>
                  {lateThread && <Skeleton />}
                  {replies
                    .filter((p) => p.root_id === root)
                    .map((p) => message(p, true))}
                </div>
              </div>
              {!parent.delete_at && (
                <Composer
                  me={user.Id}
                  cid={id}
                  draft={draftOf(roomKey(id, active!.joined_seq) + root, id)}
                  editLast={() =>
                    start(
                      [...replies]
                        .reverse()
                        .find(
                          (p) =>
                            p.root_id === root &&
                            !p.delete_at &&
                            p.user_id === user.Id,
                        ),
                      true,
                    )
                  }
                  key={root}
                  send={compose(root)}
                  label="답글 쓰기"
                  disabled={offline}
                  wideArea={threadBody}
                  schedule={{ root, pill: false }}
                />
              )}
              <div className="dropOverlay" aria-hidden="true">
                여기에 파일을 놓아 첨부하기
              </div>
            </div>
          </Modal>
        )}
        {filesOpen && (
          <FileBrowserModal
            close={() => showFiles(false)}
            channels={channels}
            locate={(ref) => {
              showFiles(false);
              void locate(ref);
            }}
            openCalendar={() => {
              showFiles(false);
              openTool("calendar");
            }}
            openWiki={() => {
              showFiles(false);
              openTool("wiki");
            }}
          />
        )}
        {/* Inside the explorer's dialog while it is open, here otherwise. */}
        {!filesOpen && <DownloadPanel />}
        {actionsPanel.ui}
        {dialog}
        {updating && (
          <Modal
            label="업데이트"
            className="panel updateDialog"
            close={() => apply(undefined)}
          >
            <UpdateCard
              info={updating}
              skipLabel="취소"
              done={(failure) => {
                apply(undefined);
                if (failure) say({ text: failure, key: Date.now() });
              }}
            />
          </Modal>
        )}
        {tool === "notices" && (
          <NoticeBoard
            key={firstNotice.key}
            start={firstNotice.id}
            me={user.Id}
            admin={user.Role === "admin"}
            channels={channels}
            channel={active}
            close={() => setTool("")}
            goto={(n) =>
              n.channel_id &&
              n.post_id &&
              void gotoRef({
                channel_id: n.channel_id,
                post_id: n.post_id,
                root_id: null,
              })
            }
          />
        )}
        {tool === "vault" && (
          <PersonalVault
            close={() => setTool("")}
            goto={(r) => void gotoRef(r)}
            openWiki={(id) => {
              try {
                localStorage.setItem(
                  "lm:nav:wiki",
                  JSON.stringify({ id, ts: Date.now() }),
                );
              } catch {}
              openTool("wiki");
            }}
          />
        )}
        {tool === "tasks" && (
          <TaskBoard
            me={user.Id}
            admin={user.Role === "admin"}
            channels={channels}
            active={active}
            close={() => setTool("")}
            goto={(r) => void gotoRef(r)}
          />
        )}
        {pollOpen && active && (
          <PollDialog cid={active.id} close={() => setPollOpen(false)} />
        )}
        {noticeNew && (
          <NoticeEditor
            channels={channels}
            channel={active}
            admin={user.Role === "admin"}
            close={() => setNoticeNew(false)}
            done={() => {
              setNoticeNew(false);
              setTool("notices");
            }}
          />
        )}
        {todo && (
          <TaskEditor
            draft={todo}
            channels={channels}
            me={user.Id}
            close={() => setTodo(undefined)}
            done={() => {
              setTodo(undefined);
              say({ text: "할 일을 등록했습니다.", key: Date.now() });
            }}
          />
        )}
        {reminding && (
          <ReminderDialog post={reminding} close={() => remindAt(undefined)} />
        )}
        {exporting && (
          <ExportDialog
            channel={exporting}
            close={() => exportOf(undefined)}
            done={(name) =>
              say({ text: "'" + name + "' 저장했습니다.", key: Date.now() })
            }
          />
        )}
        {note.text && <Toast key={note.key} text={note.text} />}
        {mode && (
          <Modal
            key={mode === "설정" ? "settings" : "channel"}
            label={mode === "설정" ? mode : "채널"}
            close={() => popup("")}
          >
            <header>
              <strong>{mode === "설정" ? mode : "채널"}</strong>
              <button data-dismiss aria-label="닫기" onClick={() => popup("")}>
                <X />
              </button>
            </header>
            {err && (
              <p role="alert" className="warning">
                {err}
              </p>
            )}
            {mode !== "설정" && (
              <Segments
                label="채널 작업"
                value={mode}
                choices={{
                  "채널 만들기": "채널 만들기",
                  "채널 찾기": "채널 찾기",
                }}
                onChange={(m) => show(m as Mode)}
              />
            )}
            {mode === "설정" ? (
              <SettingsPanel
                me={user.Id}
                admin={user.Role === "admin"}
                display={display}
                rename={rename}
                address={user.address}
                fingerprint={user.fingerprint}
                changePassword={changePassword}
              />
            ) : mode === "채널 만들기" ? (
              <Form
                onSubmit={(e) =>
                  void navigate(
                    "channels",
                    fields(new FormData(e.currentTarget)),
                  )
                }
              >
                <label>
                  채널 이름
                  <input autoFocus name="name" required maxLength={64} />
                </label>
                <label>
                  설명
                  <input name="description" maxLength={220} />
                </label>
                <Segments
                  label="공개 범위"
                  name="type"
                  choices={{
                    O: "공개 · 누구나 참여",
                    P: "비공개 · 초대 후 참여",
                  }}
                  value={visibility}
                  onChange={scope}
                />
                <div className="formActions">
                  <button className="solid" disabled={busy}>
                    만들기
                  </button>
                </div>
              </Form>
            ) : (
              <>
                <input
                  aria-label="목록 필터"
                  placeholder="이름으로 찾기"
                  value={filter}
                  onChange={(e) => query(e.target.value)}
                />
                {found
                  .map((c) => (
                    <button
                      key={c.id}
                      className="choice"
                      onClick={() => navigate("channels/" + c.id + "/join", {})}
                    >
                      <Hash />
                      {c.name}
                      <b>참여</b>
                    </button>
                  ))}
                {!choices.length ? (
                  <p>새로 참여할 공개 채널이 없습니다.</p>
                ) : (
                  !found.length && <p role="status">찾는 채널이 없습니다.</p>
                )}
              </>
            )}
          </Modal>
        )}
      </Profiles>{" "}
    </div>
    </PollsProvider>
  );
}
