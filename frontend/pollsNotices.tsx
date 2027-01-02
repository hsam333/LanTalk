import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BarChart3,
  Bookmark,
  Check,
  ChevronDown,
  ClipboardCheck,
  Inbox,
  LayoutGrid,
  ListTodo,
  Megaphone,
  NotebookPen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
  PenTool,
  Sheet,
  Workflow,
  X,
} from "lucide-react";
import { Modal, Segments, useConfirm, RadioChips } from "./ui";
import { due, useReminders } from "./chatExtras";
import {
  utilityTools,
  type HubNav,
  type ToolWindow,
  type UtilityTool,
} from "./popup";
import { ToolHelp, type ToolId } from "./toolHelp";
import {
  request,
  type Channel,
  type Notice,
  type Poll,
} from "./transport";

// Polls inside chat, the notice board and the small "도구" launcher.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const stamp = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const DAY = 86400000;

function useList<T>(path: string | null, event: string) {
  const [items, set] = useState<T[] | null>(null),
    [err, fail] = useState("");
  const load = useCallback(async () => {
    if (!path) return;
    try {
      set(await request(path));
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }, [path]);
  useEffect(() => {
    set(null);
    void load();
    window.addEventListener(event, load);
    return () => window.removeEventListener(event, load);
  }, [load, event]);
  return { items, err, load };
}

// ---- polls -------------------------------------------------------------------

const Polls = createContext<{
  byPost: Map<string, Poll>;
  me: string;
  admin: boolean;
}>({ byPost: new Map(), me: "", admin: false });

// Provides the active channel's polls to every post row below it.
export function PollsProvider({
  cid,
  me,
  admin,
  onLayout,
  children,
}: {
  cid: string;
  me: string;
  admin: boolean;
  onLayout?: () => void;
  children: React.ReactNode;
}) {
  const { items } = useList<Poll>(cid ? "channels/" + cid + "/polls" : null, "lm-polls");
  const pin = useRef(onLayout);
  pin.current = onLayout;
  const value = useMemo(
    () => ({
      byPost: new Map(
        (items || [])
          .filter((p) => p.post_id && p.channel_id === cid)
          .map((p) => [p.post_id!, p]),
      ),
      me,
      admin,
    }),
    [items, cid, me, admin],
  );
  useLayoutEffect(() => {
    if (value.byPost.size) pin.current?.();
  }, [value.byPost]);
  return <Polls.Provider value={value}>{children}</Polls.Provider>;
}

// Rendered by a post row; empty unless that post is a poll's message.
export function PollSlot({ postId }: { postId: string }) {
  const { byPost, me, admin } = useContext(Polls);
  const poll = byPost.get(postId);
  return poll ? <PollCard poll={poll} me={me} admin={admin} /> : null;
}

// The card repeats the message, so the text is only kept for screen readers
// (and, unchanged on the server, for exports and older apps).
export function PollText({
  postId,
  children,
}: {
  postId: string;
  children: React.ReactNode;
}) {
  const { byPost } = useContext(Polls);
  return byPost.has(postId) ? (
    <div className="srOnly">{children}</div>
  ) : (
    children
  );
}

function PollCard({
  poll,
  me,
  admin,
}: {
  poll: Poll;
  me: string;
  admin: boolean;
}) {
  const [busy, wait] = useState(false),
    [err, fail] = useState("");
  const { ask, dialog } = useConfirm();
  const mine = new Set(poll.my_votes);
  const owner = poll.creator_id === me || admin;
  async function run(job: () => Promise<unknown>) {
    wait(true);
    fail("");
    try {
      await job();
      window.dispatchEvent(new Event("lm-polls"));
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  function vote(id: string) {
    const next = new Set(mine);
    if (next.has(id)) next.delete(id);
    else {
      if (!poll.allow_multiple) next.clear();
      next.add(id);
    }
    void run(() =>
      request("polls/" + poll.id + "/vote", "POST", {
        option_ids: [...next],
      }),
    );
  }
  return (
    <section
      className="pollCard"
      data-closed={poll.is_closed || undefined}
      aria-label={"투표: " + poll.question}
    >
      <header>
        <BarChart3 aria-hidden="true" />
        <strong>{poll.question}</strong>
      </header>
      <div className="pollTags">
        {poll.is_anonymous && <em>익명</em>}
        {poll.allow_multiple && <em>복수 선택</em>}
        {poll.is_closed && <em>마감됨</em>}
        {!poll.is_closed && poll.closes_at > 0 && (
          <em>{stamp.format(poll.closes_at)} 마감</em>
        )}
      </div>
      <ul role="group" aria-label="투표 항목">
        {poll.options.map((o) => {
          const share = poll.total_voters
            ? Math.round((o.count / poll.total_voters) * 100)
            : 0;
          return (
            <li key={o.id}>
              <button
                type="button"
                aria-pressed={mine.has(o.id)}
                disabled={busy || poll.is_closed}
                onClick={() => vote(o.id)}
              >
                <i style={{ width: share + "%" }} aria-hidden="true" />
                <span className="pollLabel">
                  {mine.has(o.id) && <Check aria-hidden="true" />}
                  {o.label}
                </span>
                <span className="pollCount">
                  {o.count}표 · {share}%
                </span>
              </button>
              {!poll.is_anonymous && o.voters && o.voters.length > 0 && (
                <small className="pollVoters">
                  {o.voters.map((v) => v.display_name).join(", ")}
                </small>
              )}
            </li>
          );
        })}
      </ul>
      <footer>
        <small>
          {poll.total_voters}명 참여 · {poll.creator_name}
        </small>
        {owner && (
          <span>
            {!poll.is_closed && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  ask({
                    title: "투표 마감",
                    detail: "투표를 마감할까요? 마감 후에는 투표할 수 없습니다.",
                    action: () =>
                      run(() =>
                        request("polls/" + poll.id + "/close", "POST", {}),
                      ),
                  })
                }
              >
                마감
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              aria-label="투표 삭제"
              onClick={() =>
                ask({
                  title: "투표 삭제",
                  detail: "투표와 결과를 삭제할까요?",
                  action: () =>
                    run(() => request("polls/" + poll.id, "DELETE")),
                })
              }
            >
              <Trash2 />
            </button>
          </span>
        )}
      </footer>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      {dialog}
    </section>
  );
}

const lengths: Record<string, string> = {
  none: "마감 없음",
  day: "1일 뒤",
  three: "3일 뒤",
  week: "7일 뒤",
};
const spans: Record<string, number> = { day: 1, three: 3, week: 7 };

export function PollDialog({
  cid,
  close,
}: {
  cid: string;
  close: () => void;
}) {
  const [question, setQuestion] = useState(""),
    [options, setOptions] = useState(["", ""]),
    [anonymous, setAnonymous] = useState(false),
    [multiple, setMultiple] = useState(false),
    [closing, setClosing] = useState("none"),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  const filled = options.map((o) => o.trim()).filter(Boolean);
  async function create() {
    if (!question.trim()) return fail("질문을 입력하세요.");
    if (filled.length < 2) return fail("항목을 2개 이상 입력하세요.");
    if (new Set(filled).size !== filled.length)
      return fail("같은 항목이 있습니다.");
    wait(true);
    fail("");
    try {
      await request("channels/" + cid + "/polls", "POST", {
        question: question.trim(),
        options: filled,
        ...(anonymous ? { is_anonymous: true } : {}),
        ...(multiple ? { allow_multiple: true } : {}),
        ...(closing !== "none"
          ? { closes_at: Date.now() + spans[closing] * DAY }
          : {}),
      });
      window.dispatchEvent(new Event("lm-polls"));
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal label="투표 만들기" className="panel chatExtra" close={close}
      title="투표 만들기"
      foot={
        <>
          <button type="button" data-dismiss onClick={close}>
            취소
          </button>
          <button className="solid" disabled={busy} onClick={() => void create()}>
            만들기
          </button>
        </>
      }
    >
      <label>
        질문
        <input
          data-focus
          maxLength={200}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
      </label>
      <div className="pollOptionEdit">
        {options.map((o, i) => (
          <div key={i}>
            <input
              aria-label={"항목 " + (i + 1)}
              maxLength={100}
              value={o}
              onChange={(e) =>
                setOptions(options.map((v, k) => (k === i ? e.target.value : v)))
              }
            />
            {options.length > 2 && (
              <button
                type="button"
                aria-label={"항목 " + (i + 1) + " 삭제"}
                onClick={() => setOptions(options.filter((_, k) => k !== i))}
              >
                <X />
              </button>
            )}
          </div>
        ))}
        {options.length < 10 && (
          <button type="button" onClick={() => setOptions([...options, ""])}>
            <Plus />
            항목 추가
          </button>
        )}
      </div>
      <label className="checkRow">
        <input
          type="checkbox"
          checked={anonymous}
          onChange={(e) => setAnonymous(e.target.checked)}
        />
        익명 투표 (참여자 이름을 아무에게도 보이지 않음)
      </label>
      <label className="checkRow">
        <input
          type="checkbox"
          checked={multiple}
          onChange={(e) => setMultiple(e.target.checked)}
        />
        복수 선택 허용
      </label>
      <Segments
        label="마감"
        choices={lengths}
        value={closing}
        onChange={setClosing}
      />
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </Modal>
  );
}

// ---- notices -----------------------------------------------------------------

export function useNotices() {
  return useList<Notice>("notices", "lm-notices");
}
export const unreadNotices = (list: Notice[] | null) =>
  (list || []).filter((n) => !n.acked_by_me).length;

export function NoticeEditor({
  channels,
  channel,
  admin,
  notice,
  close,
  done,
}: {
  channels: Channel[];
  // The room it was opened from, if any.
  channel?: Channel;
  admin: boolean;
  notice?: Notice;
  close: () => void;
  done: (n: Notice) => void;
}) {
  const rooms = channels.filter((c) => c.joined_seq !== null && c.type !== "D");
  const [scope, setScope] = useState<"global" | "channel">(
    notice?.scope ?? (channel && channel.type !== "D" ? "channel" : admin ? "global" : "channel"),
  );
  const [cid, setCid] = useState(
    notice?.channel_id || (channel && channel.type !== "D" ? channel.id : rooms[0]?.id || ""),
  );
  const [title, setTitle] = useState(notice?.title ?? ""),
    [body, setBody] = useState(notice?.body ?? ""),
    [pinned, setPinned] = useState(notice?.is_pinned ?? false),
    [post, setPost] = useState(false),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  async function save() {
    if (!title.trim()) return fail("제목을 입력하세요.");
    if (!body.trim()) return fail("내용을 입력하세요.");
    if (!notice && scope === "channel" && !cid) return fail("채널을 고르세요.");
    wait(true);
    fail("");
    try {
      const result: Notice = notice
        ? await request("notices/" + notice.id, "PATCH", {
            title: title.trim(),
            body,
            is_pinned: pinned,
          })
        : await request("notices", "POST", {
            scope,
            ...(scope === "channel" ? { channel_id: cid } : {}),
            title: title.trim(),
            body,
            ...(pinned ? { is_pinned: true } : {}),
            ...(scope === "channel" && post ? { post_to_channel: true } : {}),
          });
      window.dispatchEvent(new Event("lm-notices"));
      done(result);
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal
      label={notice ? "공지 수정" : "공지 작성"}
      className="panel chatExtra"
      close={close}
      title={notice ? "공지 수정" : "공지 작성"}
      foot={
        <>
          <button type="button" data-dismiss onClick={close}>
            취소
          </button>
          <button className="solid" disabled={busy} onClick={() => void save()}>
            {notice ? "저장" : "등록"}
          </button>
        </>
      }
    >
      {!notice && admin && (
        <Segments
          label="공지 범위"
          choices={{ global: "전체 공지", channel: "채널 공지" }}
          value={scope}
          onChange={(v) => setScope(v as "global" | "channel")}
        />
      )}
      {!notice && scope === "channel" && (
        <RadioChips
          label="공지할 채널"
          options={rooms.map((c) => [c.id, c.name])}
          value={cid}
          onChange={setCid}
        />
      )}
      <label>
        제목
        <input
          data-focus
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        내용
        <textarea
          rows={6}
          maxLength={8000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <label className="checkRow">
        <input
          type="checkbox"
          checked={pinned}
          onChange={(e) => setPinned(e.target.checked)}
        />
        목록 맨 위에 고정
      </label>
      {!notice && scope === "channel" && (
        <label className="checkRow">
          <input
            type="checkbox"
            checked={post}
            onChange={(e) => setPost(e.target.checked)}
          />
          채널에 알림 메시지도 올리기
        </label>
      )}
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </Modal>
  );
}

function NoticeDetail({
  id,
  me,
  admin,
  back,
  edit,
  goto,
}: {
  id: string;
  me: string;
  admin: boolean;
  back: () => void;
  edit: (n: Notice) => void;
  goto: (n: Notice) => void;
}) {
  const [notice, set] = useState<Notice>(),
    [err, fail] = useState(""),
    [busy, wait] = useState(false),
    [names, showNames] = useState(false);
  const { ask, dialog } = useConfirm();
  const load = useCallback(async () => {
    try {
      set(await request("notices/" + id));
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
    window.addEventListener("lm-notices", load);
    return () => window.removeEventListener("lm-notices", load);
  }, [load]);
  async function run(job: () => Promise<unknown>, after?: () => void) {
    wait(true);
    try {
      await job();
      window.dispatchEvent(new Event("lm-notices"));
      after?.();
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  if (!notice)
    return (
      <div className="noticeDetail">
        <button type="button" className="outline" onClick={back}>
          목록으로
        </button>
        {err && (
          <p role="alert" className="warning">
            {err}
          </p>
        )}
      </div>
    );
  const owner = notice.creator_id === me || admin;
  return (
    <div className="noticeDetail">
      <button type="button" className="outline" onClick={back}>
        목록으로
      </button>
      <h3>
        {notice.is_pinned && <Pin aria-label="고정됨" />}
        {notice.title}
      </h3>
      <small>
        {notice.scope === "global" ? "전체 공지" : "# " + notice.channel_name} ·{" "}
        {notice.creator_name} · {stamp.format(notice.created_at)}
      </small>
      <p className="noticeBody">{notice.body}</p>
      <div className="noticeAck">
        {notice.acked_by_me ? (
          <span>
            <Check aria-hidden="true" />
            확인 완료
          </span>
        ) : (
          <button
            type="button"
            className="solid"
            disabled={busy}
            onClick={() =>
              void run(() => request("notices/" + id + "/ack", "POST", {}))
            }
          >
            확인했습니다
          </button>
        )}
        <b>
          확인 {notice.ack_count}/{notice.total_count}명
        </b>
        <button
          type="button"
          className="outline"
          aria-expanded={names}
          onClick={() => showNames(!names)}
        >
          <ChevronDown />
          확인/미확인 명단
        </button>
      </div>
      {names && (
        <div className="noticeNames">
          <div>
            <b>확인함</b>
            <ul>
              {(notice.acked_users || []).map((u) => (
                <li key={u.id}>
                  {u.display_name}
                  {u.user_group ? " · " + u.user_group : ""}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <b>미확인</b>
            <ul>
              {(notice.unread_users || []).map((u) => (
                <li key={u.id}>
                  {u.display_name}
                  {u.user_group ? " · " + u.user_group : ""}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="noticeActions">
        {notice.post_id && notice.channel_id && (
          <button type="button" onClick={() => goto(notice)}>
            메시지로 이동
          </button>
        )}
        {owner && (
          <>
            <button type="button" onClick={() => edit(notice)}>
              <Pencil />
              수정
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  request("notices/" + id, "PATCH", {
                    is_pinned: !notice.is_pinned,
                  }),
                )
              }
            >
              <Pin />
              {notice.is_pinned ? "고정 해제" : "고정"}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                ask({
                  title: "공지 삭제",
                  detail: "공지를 삭제할까요?",
                  action: () =>
                    run(() => request("notices/" + id, "DELETE"), back),
                })
              }
            >
              <Trash2 />
              삭제
            </button>
          </>
        )}
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      {dialog}
    </div>
  );
}

export function NoticeBoard({
  me,
  admin,
  channels,
  channel,
  compose,
  start = "",
  close,
  goto,
}: {
  me: string;
  admin: boolean;
  channels: Channel[];
  channel?: Channel;
  // Starts with the editor open.
  compose?: boolean;
  // The notice to show first.
  start?: string;
  close: () => void;
  goto: (n: Notice) => void;
}) {
  const { items, err } = useNotices();
  const [filter, setFilter] = useState("all"),
    [unread, setUnread] = useState(false),
    [open, setOpen] = useState(start),
    [editor, setEditor] = useState<{ notice?: Notice } | undefined>(
      compose ? {} : undefined,
    );
  const shown = (items || []).filter(
    (n) =>
      (filter === "all" || n.scope === filter) && (!unread || !n.acked_by_me),
  );
  return (
    <Modal label="공지사항" className="panel chatExtra noticeBoard" close={close}
      title="공지사항"
      bar={
        !open && (
          <>
            <ToolHelp tool="notices" />
            <Segments
              label="공지 종류"
              choices={{ all: "전체", global: "전체 공지", channel: "채널 공지" }}
              value={filter}
              onChange={setFilter}
            />
            <div className="noticeBar">
              <button
                type="button"
                aria-pressed={unread}
                onClick={() => setUnread(!unread)}
              >
                미확인만
              </button>
              <button type="button" onClick={() => setEditor({})}>
                <Plus />
                공지 작성
              </button>
            </div>
          </>
        )
      }
      foot={
        <>
          <button type="button" data-dismiss data-focus onClick={close}>
            닫기
          </button>
        </>
      }
    >
      {open ? (
        <NoticeDetail
          id={open}
          me={me}
          admin={admin}
          back={() => setOpen("")}
          edit={(n) => setEditor({ notice: n })}
          goto={(n) => {
            close();
            goto(n);
          }}
        />
      ) : (
        <>
          {err && (
            <p role="alert" className="warning">
              {err}
            </p>
          )}
          <ul className="extraList">
            {shown.map((n) => (
              <li key={n.id} data-due={!n.acked_by_me || undefined}>
                <button
                  type="button"
                  className="noticeRow"
                  onClick={() => setOpen(n.id)}
                >
                  <b>
                    {n.is_pinned && <Pin aria-hidden="true" />}
                    {n.title}
                  </b>
                  <small>
                    {n.scope === "global" ? "전체 공지" : "# " + n.channel_name} ·{" "}
                    {n.creator_name} · {stamp.format(n.created_at)} · 확인{" "}
                    {n.ack_count}/{n.total_count}
                    {!n.acked_by_me && " · 미확인"}
                  </small>
                </button>
              </li>
            ))}
          </ul>
          {items && !shown.length && (
            <p className="emptyState">표시할 공지가 없습니다.</p>
          )}
        </>
      )}
      {editor && (
        <NoticeEditor
          channels={channels}
          channel={channel}
          admin={admin}
          notice={editor.notice}
          close={() => setEditor(undefined)}
          done={(n) => {
            setEditor(undefined);
            setOpen(n.id);
          }}
        />
      )}
    </Modal>
  );
}

// ---- the launcher ------------------------------------------------------------

type Tool = {
  id: ToolId;
  name: string;
  Icon: typeof Sheet;
  // A dialog of this window, or a window of its own.
  modal?: "notices" | "tasks" | "vault";
  win?: ToolWindow;
  // The page of the work hub it opens.
  page?: HubNav["tab"];
  // The tool the toolbox window shows.
  tool?: UtilityTool;
};
const utility = (tool: UtilityTool): Tool => ({
  id: tool,
  ...utilityTools[tool],
  win: "toolbox",
  tool,
});
const launcher: [string, Tool[]][] = [
  [
    "업무 · 허브",
    [
      { id: "workhub", name: "오늘 할 일함", Icon: Inbox, win: "workhub", page: "today" },
      { id: "meetings", name: "회의 허브", Icon: NotebookPen, win: "workhub", page: "meetings" },
      { id: "runbooks", name: "업무 절차서", Icon: ClipboardCheck, win: "workhub", page: "runbooks" },
      { id: "notices", name: "공지사항", Icon: Megaphone, modal: "notices" },
      { id: "tasks", name: "업무 보드", Icon: ListTodo, modal: "tasks" },
    ],
  ],
  [
    "비교 · 코드",
    [
      { id: "reconcile", name: "CSV · 표 비교", Icon: Sheet, win: "reconcile" },
      utility("diff"),
      utility("json"),
      utility("regex"),
      utility("encode"),
    ],
  ],
  [
    "시각화 · 보관",
    [
      { id: "whiteboard", name: "화이트보드", Icon: PenTool, win: "whiteboard" },
      { id: "diagram", name: "다이어그램", Icon: Workflow, win: "diagram" },
      { id: "vault", name: "개인 보관함", Icon: Bookmark, modal: "vault" },
    ],
  ],
  ["편의", [utility("count"), utility("qr"), utility("timer")]],
];
const allTools = launcher.flatMap(([, list]) => list);
const pinsKey = "lm:pinnedTools";
// Pins of tools that are gone, such as the old toolbox, are left out.
function readPins(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(pinsKey) || "[]");
    return Array.isArray(list)
      ? [...new Set<string>(list)].filter((id) => allTools.some((t) => t.id === id))
      : [];
  } catch {
    return [];
  }
}

export function ToolsButton({
  open,
  openWindow,
}: {
  open: (what: "notices" | "tasks" | "vault") => void;
  openWindow: (what: ToolWindow, page?: HubNav["tab"], tool?: UtilityTool) => void;
}) {
  const [menu, setMenu] = useState(false),
    [pins, setPins] = useState(readPins);
  const { items } = useNotices();
  const reminders = useReminders();
  const unread = unreadNotices(items);
  const waiting = unread + due(reminders.items).length;
  const count: Record<string, number> = { workhub: waiting, notices: unread };
  const at = () => {
    const r = document
      .querySelector<HTMLElement>(".brandTools .toolsEntry")
      ?.getBoundingClientRect();
    return { x: r ? r.left : 8, y: r ? r.bottom + 4 : 40 };
  };
  function pin(id: string) {
    const now = readPins();
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    setPins(next);
    try {
      localStorage.setItem(pinsKey, JSON.stringify(next));
    } catch {}
  }
  // A pinned tool moves up instead of being listed twice.
  const sections: [string, Tool[]][] = [
    ["고정됨", pins.map((id) => allTools.find((t) => t.id === id)!)],
    ...launcher.map(([name, list]): [string, Tool[]] => [
      name,
      list.filter((t) => !pins.includes(t.id)),
    ]),
  ];
  const shown = sections.filter(([, list]) => list.length);
  return (
    <>
      <button
        className="toolsEntry"
        title="도구"
        aria-label="도구"
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => {
          setPins(readPins());
          setMenu(true);
        }}
      >
        <LayoutGrid />
        <span>도구</span>
        {waiting > 0 && <em className="unreadBadge">{waiting}</em>}
      </button>
      {menu && (
        <Modal
          label="도구"
          className="contextMenu launcher"
          close={() => setMenu(false)}
          at={at()}
        >
          {shown.map(([name, list], s) => (
            <section key={name} aria-label={name}>
              <h4>{name}</h4>
              {list.map(({ id, name, Icon, modal, win, page, tool }, i) => (
                <div className="launchRow" key={id}>
                  <button
                    data-focus={!s && !i ? true : undefined}
                    // The count is read after the name, not as part of it.
                    aria-label={name}
                    aria-description={count[id] > 0 ? count[id] + "건" : undefined}
                    onClick={() => {
                      setMenu(false);
                      if (modal) open(modal);
                      else openWindow(win!, page, tool);
                    }}
                  >
                    <Icon />
                    {name}
                    {count[id] > 0 && (
                      <em className="unreadBadge">{count[id]}</em>
                    )}
                  </button>
                  {/* A switch, so that the row stays the one button of its name. */}
                  <button
                    className="pinTool"
                    role="switch"
                    aria-checked={pins.includes(id)}
                    aria-label={name + (pins.includes(id) ? " 고정 해제" : " 고정")}
                    title={pins.includes(id) ? "고정 해제" : "위에 고정"}
                    onClick={() => pin(id)}
                  >
                    {pins.includes(id) ? <PinOff /> : <Pin />}
                  </button>
                </div>
              ))}
            </section>
          ))}
        </Modal>
      )}
    </>
  );
}
