import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  BarChart3,
  BellRing,
  CalendarClock,
  ClipboardCheck,
  Clock,
  Download,
  Ellipsis,
  Megaphone,
  NotebookPen,
  Pencil,
  Send,
  Trash2,
} from "lucide-react";
import { Modal, Toast, Segments } from "./ui";
import { alertSound } from "./settings";
import { desktop, request, type Channel, type Post } from "./transport";

// Reminders, scheduled messages and chat export. Everything here is opened from
// small controls: a bell on a message, a clock at the composer and one "more"
// menu in the chat header.

export type Reminder = {
  id: string;
  channel_id: string;
  channel_name: string;
  channel_type: string;
  post_id: string;
  root_id: string | null;
  author_name: string;
  snippet: string;
  remind_at: number;
  note: string;
  fired_at: number;
  created_at: number;
};
export type Scheduled = {
  id: string;
  channel_id: string;
  // Empty once the author has left the channel.
  channel_name: string;
  channel_type: string;
  root_id: string | null;
  message: string;
  send_at: number;
  status: "pending" | "sent" | "canceled" | "failed";
  fail_reason: string;
  created_at: number;
};
export type PostRef = {
  channel_id: string;
  post_id: string;
  root_id: string | null;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pad = (n: number) => String(n).padStart(2, "0");
const dateValue = (t: number) => {
  const d = new Date(t);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
};
const timeValue = (t: number) => {
  const d = new Date(t);
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
};
const shown = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});
const tomorrowNine = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
};
const MIN = 60000;

function WhenPicker({
  presets,
  when,
  set,
}: {
  presets: [string, () => number][];
  when: number;
  set: (t: number) => void;
}) {
  const [day, setDay] = useState(dateValue(when)),
    [hour, setHour] = useState(timeValue(when));
  // The text boxes follow a chosen preset.
  const put = (t: number) => {
    setDay(dateValue(t));
    setHour(timeValue(t));
    set(t);
  };
  function edit(d: string, h: string) {
    setDay(d);
    setHour(h);
    const t = new Date(d + "T" + h).getTime();
    if (Number.isFinite(t)) set(t);
  }
  return (
    <>
      <div className="whenPresets" role="group" aria-label="빠른 선택">
        {presets.map(([label, at]) => (
          <button type="button" key={label} onClick={() => put(at())}>
            {label}
          </button>
        ))}
      </div>
      <div className="whenFields">
        <label>
          날짜
          <input
            type="date"
            value={day}
            onChange={(e) => edit(e.target.value, hour)}
          />
        </label>
        <label>
          시간
          <input
            type="time"
            value={hour}
            onChange={(e) => edit(day, e.target.value)}
          />
        </label>
      </div>
      <small className="whenSummary">{shown.format(when)}</small>
    </>
  );
}

const remindPresets: [string, () => number][] = [
  ["30분 뒤", () => Date.now() + 30 * MIN],
  ["1시간 뒤", () => Date.now() + 60 * MIN],
  ["내일 오전 9시", tomorrowNine],
];
const sendPresets: [string, () => number][] = [
  ["1시간 뒤", () => Date.now() + 60 * MIN],
  ["내일 오전 9시", tomorrowNine],
];

// ---- lists that follow the server --------------------------------------------

export function useServerList<T>(path: string, event: string) {
  const [items, set] = useState<T[] | null>(null),
    [err, fail] = useState("");
  const load = useCallback(async () => {
    try {
      set(await request(path));
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
    window.addEventListener(event, load);
    return () => window.removeEventListener(event, load);
  }, [load, event]);
  return { items, err, load };
}

// The server announces only a reminder that comes due, so a change made in one
// window is passed on to the others of this PC here.
const remindersKey = "lm:touch:reminders";
export function remindersChanged() {
  window.dispatchEvent(new Event("lm-reminders"));
  try {
    localStorage.setItem(remindersKey, String(Date.now()));
  } catch {}
}
window.addEventListener("storage", (e) => {
  if (e.key === remindersKey) window.dispatchEvent(new Event("lm-reminders"));
});

export function useReminders() {
  return useServerList<Reminder>("reminders", "lm-reminders");
}
export function useScheduled(cid?: string) {
  return useServerList<Scheduled>(
    "scheduled-posts" + (cid ? "?channel_id=" + cid : ""),
    "lm-scheduled",
  );
}
export const pending = (list: Scheduled[] | null) =>
  (list || []).filter((s) => s.status === "pending");
export const due = (list: Reminder[] | null) =>
  (list || []).filter((r) => r.fired_at > 0);

// ---- reminder on one message -------------------------------------------------

export function ReminderDialog({
  post,
  close,
}: {
  post: Post;
  close: () => void;
}) {
  const [when, set] = useState(() => Date.now() + 60 * MIN),
    [note, setNote] = useState(""),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  async function save() {
    if (when < Date.now() + 5000) return fail("지금보다 나중 시각을 고르세요.");
    wait(true);
    fail("");
    try {
      await request("reminders", "POST", {
        post_id: post.id,
        remind_at: when,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      remindersChanged();
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal label="리마인더 설정" className="panel chatExtra" close={close}
      title="리마인더 설정"
      foot={
        <>
          <button type="button" data-dismiss onClick={close}>
            취소
          </button>
          <button className="solid" disabled={busy} onClick={() => void save()}>
            설정
          </button>
        </>
      }
    >
      <p className="extraQuote">{post.message || "(첨부파일)"}</p>
      <WhenPicker presets={remindPresets} when={when} set={set} />
      <label>
        메모 (선택)
        <input
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="알림에 함께 표시됩니다"
        />
      </label>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </Modal>
  );
}

// ---- the composer's clock ----------------------------------------------------

export function ScheduleDialog({
  cid,
  root,
  text,
  attachments,
  close,
  done,
}: {
  cid: string;
  root?: string;
  text: string;
  attachments: number;
  close: () => void;
  // The text is now held by the server.
  done: () => void;
}) {
  const [when, set] = useState(() => Date.now() + 60 * MIN),
    [body, setBody] = useState(text),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  async function save() {
    if (!body.trim()) return fail("보낼 내용을 입력하세요.");
    if (when < Date.now() + 5000) return fail("지금보다 나중 시각을 고르세요.");
    wait(true);
    fail("");
    try {
      await request("channels/" + cid + "/scheduled-posts", "POST", {
        message: body,
        send_at: when,
        ...(root ? { root_id: root } : {}),
      });
      window.dispatchEvent(new Event("lm-scheduled"));
      done();
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal label="메시지 예약 전송" className="panel chatExtra" close={close}
      title="메시지 예약 전송"
      foot={
        <>
          <button type="button" data-dismiss onClick={close}>
            취소
          </button>
          <button className="solid" disabled={busy} onClick={() => void save()}>
            예약하기
          </button>
        </>
      }
    >
      <label>
        내용
        <textarea
          rows={3}
          maxLength={16384}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      {attachments > 0 && (
        <small role="status">예약 전송은 텍스트 메시지만 지원합니다.</small>
      )}
      <WhenPicker presets={sendPresets} when={when} set={set} />
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </Modal>
  );
}

// The clock and the one-line pill that appear in a composer.
export function ScheduleControls({
  cid,
  root,
  text,
  attachments,
  clear,
  disabled,
  pill,
}: {
  cid: string;
  root?: string;
  text: string;
  attachments: number;
  clear: () => void;
  disabled: boolean;
  pill: boolean;
}) {
  const [dialog, setDialog] = useState<"" | "new" | "list">("");
  const list = useScheduled(pill ? cid : undefined);
  const count = pill ? pending(list.items).length : 0;
  return (
    <>
      <button
        type="button"
        aria-label="예약 전송"
        title="예약 전송"
        disabled={disabled}
        onClick={() => setDialog("new")}
      >
        <Clock />
      </button>
      {pill && count > 0 && (
        <button
          type="button"
          className="scheduledPill"
          onClick={() => setDialog("list")}
        >
          <CalendarClock />
          예약된 메시지 {count}건
        </button>
      )}
      {dialog === "new" && (
        <ScheduleDialog
          cid={cid}
          root={root}
          text={text}
          attachments={attachments}
          close={() => setDialog("")}
          done={clear}
        />
      )}
      {dialog === "list" && (
        <ScheduledList cid={cid} close={() => setDialog("")} />
      )}
    </>
  );
}

// ---- lists -------------------------------------------------------------------

function where(name: string, type: string) {
  return name
    ? (type === "P" ? "비공개 · " : "# ") + name
    : "접근할 수 없는 대화";
}

export function RemindersList({
  close,
  goto,
}: {
  close: () => void;
  goto: (r: PostRef) => void;
}) {
  const { items, err, load } = useReminders();
  const [busy, wait] = useState(""),
    [problem, fail] = useState(""),
    [moving, move] = useState<{ id: string; when: number }>();
  async function act(id: string, run: () => Promise<unknown>) {
    wait(id);
    fail("");
    try {
      await run();
      await load();
      remindersChanged();
    } catch (e) {
      fail(message(e));
    } finally {
      wait("");
    }
  }
  return (
    <Modal label="메시지 리마인더" className="panel chatExtra" close={close}
      title="메시지 리마인더"
      foot={
        <>
          <button type="button" data-dismiss data-focus onClick={close}>
            닫기
          </button>
        </>
      }
    >
      {(err || problem) && (
        <p role="alert" className="warning">
          {problem || err}
        </p>
      )}
      <ul className="extraList">
        {items?.map((r) => (
          <li key={r.id} data-due={r.fired_at > 0 || undefined}>
            <b>
              {r.fired_at > 0 ? <BellRing /> : <Bell />}
              {shown.format(r.remind_at)}
            </b>
            <small>
              {where(r.channel_name, r.channel_type)} · {r.author_name}
            </small>
            <p>{r.snippet}</p>
            {r.note && <p className="extraNote">{r.note}</p>}
            {moving?.id === r.id ? (
              <div className="extraMove">
                <WhenPicker
                  presets={remindPresets}
                  when={moving.when}
                  set={(t) => move({ id: r.id, when: t })}
                />
                <button
                  type="button"
                  className="solid"
                  disabled={busy === r.id}
                  onClick={() =>
                    void act(r.id, async () => {
                      await request("reminders/" + r.id, "PATCH", {
                        remind_at: moving.when,
                      });
                      move(undefined);
                    })
                  }
                >
                  변경
                </button>
                <button type="button" onClick={() => move(undefined)}>
                  취소
                </button>
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => {
                    close();
                    goto(r);
                  }}
                >
                  메시지로 이동
                </button>
                <button
                  type="button"
                  onClick={() =>
                    move({ id: r.id, when: Date.now() + 60 * MIN })
                  }
                >
                  다시 알림
                </button>
                {r.fired_at > 0 && (
                  <button
                    type="button"
                    disabled={busy === r.id}
                    onClick={() =>
                      void act(r.id, () =>
                        request("reminders/" + r.id, "PATCH", {
                          dismiss: true,
                        }),
                      )
                    }
                  >
                    확인
                  </button>
                )}
                <button
                  type="button"
                  className="danger"
                  aria-label="리마인더 삭제"
                  disabled={busy === r.id}
                  onClick={() =>
                    void act(r.id, () => request("reminders/" + r.id, "DELETE"))
                  }
                >
                  <Trash2 />
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {items && !items.length && (
        <p className="emptyState">설정한 리마인더가 없습니다.</p>
      )}
    </Modal>
  );
}

export function ScheduledList({
  cid,
  close,
}: {
  cid?: string;
  close: () => void;
}) {
  const { items, err, load } = useScheduled(cid);
  const [busy, wait] = useState(""),
    [problem, fail] = useState(""),
    [edit, setEdit] = useState<{ id: string; text: string; when: number }>();
  async function act(id: string, run: () => Promise<unknown>) {
    wait(id);
    fail("");
    try {
      await run();
    } catch (e) {
      fail(message(e));
    } finally {
      // A failed send-now still changes the row (it becomes failed).
      await load();
      window.dispatchEvent(new Event("lm-scheduled"));
      wait("");
    }
  }
  return (
    <Modal label="예약된 메시지" className="panel chatExtra" close={close}
      title="예약된 메시지"
      foot={
        <>
          <button type="button" data-dismiss data-focus onClick={close}>
            닫기
          </button>
        </>
      }
    >
      {(err || problem) && (
        <p role="alert" className="warning">
          {problem || err}
        </p>
      )}
      <ul className="extraList">
        {items?.map((s) => (
          <li key={s.id} data-failed={s.status === "failed" || undefined}>
            <b>
              <CalendarClock />
              {shown.format(s.send_at)}
              {s.status === "failed" && " · 전송 실패"}
            </b>
            <small>{where(s.channel_name, s.channel_type)}</small>
            {edit?.id === s.id ? (
              <div className="extraMove">
                <textarea
                  aria-label="예약 내용"
                  rows={3}
                  maxLength={16384}
                  value={edit.text}
                  onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                />
                <WhenPicker
                  presets={sendPresets}
                  when={edit.when}
                  set={(t) => setEdit({ ...edit, when: t })}
                />
                <button
                  type="button"
                  className="solid"
                  disabled={busy === s.id || !edit.text.trim()}
                  onClick={() =>
                    void act(s.id, async () => {
                      await request("scheduled-posts/" + s.id, "PATCH", {
                        message: edit.text,
                        send_at: edit.when,
                      });
                      setEdit(undefined);
                    })
                  }
                >
                  저장
                </button>
                <button type="button" onClick={() => setEdit(undefined)}>
                  취소
                </button>
              </div>
            ) : (
              <>
                <p>{s.message}</p>
                {s.status === "failed" && (
                  <p className="extraNote" role="status">
                    {s.fail_reason || "전송하지 못했습니다."}
                  </p>
                )}
                <div>
                  {s.status === "pending" && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setEdit({
                            id: s.id,
                            text: s.message,
                            when: Math.max(s.send_at, Date.now() + 60 * MIN),
                          })
                        }
                      >
                        <Pencil />
                        수정
                      </button>
                      <button
                        type="button"
                        disabled={busy === s.id}
                        onClick={() =>
                          void act(s.id, () =>
                            request(
                              "scheduled-posts/" + s.id + "/send-now",
                              "POST",
                              {},
                            ),
                          )
                        }
                      >
                        <Send />
                        지금 전송
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="danger"
                    disabled={busy === s.id}
                    onClick={() =>
                      void act(s.id, () =>
                        request("scheduled-posts/" + s.id, "DELETE"),
                      )
                    }
                  >
                    <Trash2 />
                    {s.status === "pending" ? "예약 취소" : "삭제"}
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      {items && !items.length && (
        <p className="emptyState">예약된 메시지가 없습니다.</p>
      )}
    </Modal>
  );
}

// ---- a due reminder ----------------------------------------------------------

// One quiet banner for the oldest reminder that has come due and is not yet
// confirmed. It also covers reminders that fired while the app was closed.
export function DueBanner({ goto }: { goto: (r: PostRef) => void }) {
  const { items, load } = useReminders();
  const heard = useRef(new Set<string>());
  useEffect(() => {
    const onDue = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const id = detail?.id;
      if (!id || heard.current.has(id)) return;
      heard.current.add(id);
      alertSound();
      if (desktop && detail.channel_id && !document.hasFocus())
        void desktop.NotifyChannel(detail.channel_id).catch(() => {});
    };
    window.addEventListener("lm-reminders", onDue);
    return () => window.removeEventListener("lm-reminders", onDue);
  }, []);
  const first = due(items).sort((a, b) => a.remind_at - b.remind_at)[0];
  if (!first) return null;
  return (
    <div className="dueBanner" role="status">
      <BellRing aria-hidden="true" />
      <span>
        <b>리마인더</b> {first.snippet}
        {first.note && " · " + first.note}
      </span>
      <button type="button" onClick={() => goto(first)}>
        메시지로 이동
      </button>
      <button
        type="button"
        onClick={() =>
          void request("reminders/" + first.id, "PATCH", { dismiss: true })
            .catch(() => {})
            .then(() => {
              void load();
              remindersChanged();
            })
        }
      >
        확인
      </button>
    </div>
  );
}

// ---- export ------------------------------------------------------------------

const stamp = () => {
  const d = new Date();
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
};
const clean = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 60);

export function ExportDialog({
  channel,
  close,
  done,
}: {
  channel: Channel;
  close: () => void;
  done: (name: string) => void;
}) {
  const [format, setFormat] = useState<"txt" | "html">("txt"),
    [ranged, setRanged] = useState(false),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  async function run() {
    let fromMs = 0,
      toMs = 0;
    if (ranged) {
      if (from) fromMs = new Date(from + "T00:00:00").getTime();
      if (to) toMs = new Date(to + "T23:59:59.999").getTime();
      if (from && to && fromMs > toMs)
        return fail("시작일이 종료일보다 늦습니다.");
    }
    wait(true);
    fail("");
    const fallback =
      "랜톡_" + clean(channel.name) + "_" + stamp() + "." + format;
    try {
      let name = "";
      if (desktop) {
        name = await desktop.ExportChat(
          channel.id,
          format,
          fromMs,
          toMs,
          fallback,
          "chat-export-" + crypto.randomUUID(),
        );
        // The save dialog was closed.
        if (!name) return wait(false);
      } else {
        const q = new URLSearchParams({ format });
        if (fromMs) q.set("from_ms", String(fromMs));
        if (toMs) q.set("to_ms", String(toMs));
        const res = await fetch(
          "/api/v1/channels/" + channel.id + "/export?" + q,
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw Error(body.error || "내보내지 못했습니다.");
        }
        const encoded = /filename\*=UTF-8''([^;]+)/i.exec(
          res.headers.get("Content-Disposition") ?? "",
        );
        name = encoded ? decodeURIComponent(encoded[1]) : fallback;
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
      done(name);
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal label="대화 기록 내보내기" className="panel chatExtra" close={close}
      title="대화 기록 내보내기"
      foot={
        <>
          <button type="button" data-dismiss onClick={close}>
            취소
          </button>
          <button className="solid" disabled={busy} onClick={() => void run()}>
            <Download />
            내보내기
          </button>
        </>
      }
    >
      <p className="extraQuote">{channel.name}</p>
      <Segments
        label="파일 형식"
        choices={{ txt: "텍스트 (.txt)", html: "HTML 문서 (.html)" }}
        value={format}
        onChange={(v) => setFormat(v as "txt" | "html")}
      />
      <Segments
        label="기간"
        choices={{ all: "전체 기간", range: "기간 지정" }}
        value={ranged ? "range" : "all"}
        onChange={(v) => setRanged(v === "range")}
      />
      {ranged && (
        <div className="whenFields">
          <label>
            시작일
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            종료일
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
      )}
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </Modal>
  );
}

export function ExportToast({ text }: { text: string }) {
  return text ? <Toast key={text} text={text} /> : null;
}

// ---- the header menu ---------------------------------------------------------

// Under the header button that opened the menu.
function menuAt() {
  const b = document.querySelector<HTMLElement>(
    '.stage > header [aria-label="대화 더보기"]',
  );
  const r = b?.getBoundingClientRect();
  return { x: r ? r.left : 40, y: r ? r.bottom + 4 : 44 };
}

export function ChatMore({
  channel,
  goto,
  exportChat,
  newPoll,
  newNotice,
  openMeetings,
  openRunbooks,
}: {
  channel: Channel;
  goto: (r: PostRef) => void;
  exportChat: (c: Channel) => void;
  newPoll: () => void;
  newNotice: () => void;
  openMeetings: () => void;
  openRunbooks: () => void;
}) {
  const [open, setOpen] = useState(false),
    [view, setView] = useState<"" | "reminders" | "scheduled">("");
  const reminders = useReminders();
  const scheduled = useScheduled();
  const dueCount = due(reminders.items).length,
    waiting = pending(scheduled.items).length;
  return (
    <>
      <button
        aria-label="대화 더보기"
        title="대화 더보기"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Ellipsis />
        {dueCount > 0 && <em className="mentionBadge">{dueCount}</em>}
      </button>
      {open && (
        <Modal
          label="대화 더보기"
          className="contextMenu"
          close={() => setOpen(false)}
          at={menuAt()}
        >
          <button
            data-focus
            onClick={() => {
              setOpen(false);
              setView("reminders");
            }}
          >
            <Bell />
            리마인더
            {dueCount > 0 && <em className="mentionBadge">{dueCount}</em>}
          </button>
          <button
            onClick={() => {
              setOpen(false);
              setView("scheduled");
            }}
          >
            <CalendarClock />
            예약된 메시지
            {waiting > 0 && <em className="unreadBadge">{waiting}</em>}
          </button>
          <button
            onClick={() => {
              setOpen(false);
              newPoll();
            }}
          >
            <BarChart3 />
            투표 만들기
          </button>
          {channel.type !== "D" && (
            <button
              onClick={() => {
                setOpen(false);
                newNotice();
              }}
            >
              <Megaphone />
              공지 작성
            </button>
          )}
          {channel.type !== "D" && (
            <button
              onClick={() => {
                setOpen(false);
                openMeetings();
              }}
            >
              <NotebookPen />이 채널 회의록
            </button>
          )}
          {channel.type !== "D" && (
            <button
              onClick={() => {
                setOpen(false);
                openRunbooks();
              }}
            >
              <ClipboardCheck />
              절차서 실행
            </button>
          )}
          <button
            onClick={() => {
              setOpen(false);
              exportChat(channel);
            }}
          >
            <Download />
            대화 기록 내보내기
          </button>
        </Modal>
      )}
      {view === "reminders" && (
        <RemindersList close={() => setView("")} goto={goto} />
      )}
      {view === "scheduled" && <ScheduledList close={() => setView("")} />}
    </>
  );
}
