import React, {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  BellRing,
  CalendarDays,
  Check,
  CircleCheck,
  ClipboardCheck,
  Clock,
  Inbox,
  ListTodo,
  LockKeyhole,
  Megaphone,
  MessageSquare,
  RefreshCw,
  X,
} from "lucide-react";
import {
  desktop,
  request,
  type Channel,
  type MeetingSummary,
  type Notice,
  type RunbookRunSummary,
  type Task,
} from "./transport";
import {
  due,
  pending,
  remindersChanged,
  useServerList,
  type Reminder,
  type Scheduled,
} from "./chatExtras";
import { RadioChips, walkChoices } from "./ui";
import { usePrefs } from "./settings";
import {
  askMain,
  OfflineBar,
  onHubNav,
  openPopup,
  SyncState,
  ToolWinBar,
  useSync,
  type HubNav,
  type MainNav,
} from "./popup";
import { ToolHelp } from "./toolHelp";
import "./workspace.css";
import "./phase4.css";
import "./workhub.css";

// The work hub: one window for the business modules. Its first page gathers
// what waits for this user out of lists that already exist; nothing is kept
// here, and each list keeps its own access check on the server.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const minute = 60000,
  day = 86400000,
  // Calendar days are Korean days, as in the calendar window.
  offset = 9 * 60 * minute;
const date = (ms: number) => new Date(ms + offset).toISOString().slice(0, 10);
const midnight = (ms: number) => Date.parse(date(ms) + "T00:00+09:00");
const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", ...options });
const dayText = format({ month: "long", day: "numeric", weekday: "short" });
const clockText = format({ hour: "numeric", minute: "2-digit" });
const stamp = (ms: number) => dayText.format(ms) + " " + clockText.format(ms);

type Schedule = {
  id: string;
  display_name: string;
  channel_id: string;
  scope: string;
  title: string;
  memo: string;
  start_at: number;
  end_at: number;
  all_day: boolean;
};
// One line of "일정": an entry of the calendar or the minutes of a meeting.
type Coming =
  | { at: number; schedule: Schedule; meeting?: undefined }
  | { at: number; meeting: MeetingSummary; schedule?: undefined };
const SHOWN = 30;
type Filter = "all" | "notices" | "tasks" | "reminders" | "dates";

function Section<T>({
  id,
  title,
  Icon,
  source,
  rows,
  none,
  searching,
  children,
}: {
  id: string;
  title: string;
  Icon: typeof Inbox;
  source: { items: unknown[] | null; err: string; load: () => Promise<void> };
  rows: T[];
  none: string;
  searching: boolean;
  children: (row: T) => React.ReactNode;
}) {
  const [all, showAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <section className="hubCard" aria-labelledby={"hub-" + id}>
      <h3 id={"hub-" + id}>
        <Icon aria-hidden="true" />
        {title}
        {source.items && <span>{rows.length}</span>}
      </h3>
      {source.err && (
        <p role="alert" className="warning">
          {source.err}{" "}
          <button type="button" onClick={() => void source.load()}>
            다시 시도
          </button>
        </p>
      )}
      {!source.items ? (
        !source.err && <p className="hubNone">불러오는 중…</p>
      ) : rows.length ? (
        <ul>{shown.map(children)}</ul>
      ) : (
        <p className="hubNone">{searching ? "찾는 항목이 없습니다." : none}</p>
      )}
      {rows.length > shown.length && (
        <button type="button" className="outline" onClick={() => showAll(true)}>
          {rows.length - shown.length}개 더 보기
        </button>
      )}
    </section>
  );
}

// The title opens the thing itself; what can be done here stands beside it.
function Row({
  mark,
  tag,
  title,
  text,
  meta,
  hint,
  open,
  children,
}: {
  // Shown before the title, for what is already waiting.
  mark?: string;
  // What kind of thing it is, where a list holds more than one.
  tag?: string;
  title: string;
  text?: string;
  meta: React.ReactNode;
  hint: string;
  open: () => void;
  children?: React.ReactNode;
}) {
  return (
    <li data-mark={mark ? true : undefined}>
      <button type="button" className="hubOpen" title={hint} onClick={open}>
        <b>
          {mark && <em>{mark}</em>}
          {tag && <i>{tag}</i>}
          {title}
        </b>
        {text && <span>{text}</span>}
        <small>{meta}</small>
      </button>
      {children}
    </li>
  );
}
function Room({ name, type }: { name: string; type?: string }) {
  return (
    <>
      {type === "P" && <LockKeyhole aria-label="비공개" />}
      {type === "D" ? name + "님과의 대화" : "# " + name}
    </>
  );
}

type TodayProps = {
  offline: boolean;
  // Told when everything should be read again.
  listen: (fn: () => void) => () => void;
  go: (nav: HubNav) => void;
};
function Today({ offline, listen, go }: TodayProps) {
  const [now, tick] = useState(Date.now);
  const today = midnight(now);
  const notices = useServerList<Notice>("notices", "lm-notices"),
    reminders = useServerList<Reminder>("reminders", "lm-reminders"),
    tasks = useServerList<Task>("tasks?mine=1", "lm-tasks"),
    schedules = useServerList<Schedule>(
      "schedules?from=" + today + "&to=" + (today + 7 * day),
      "lm-calendar",
    ),
    meetings = useServerList<MeetingSummary>(
      "meetings?from=" + date(now) + "&to=" + date(now + 7 * day),
      "lm-meetings",
    ),
    runs = useServerList<RunbookRunSummary>(
      "runbook-runs?status=in_progress",
      "lm-runbooks",
    ),
    messages = useServerList<Scheduled>("scheduled-posts", "lm-scheduled"),
    // Schedules come without the names of their rooms.
    rooms = useServerList<Channel>("channels", "lm-profiles");
  const sources = [notices, reminders, tasks, runs, schedules, meetings, messages];
  const [filter, choose] = useState<Filter>("all"),
    [query, search] = useState(""),
    [busy, wait] = useState(""),
    [note, say] = useState<{
      text: string;
      bad?: boolean;
      undo?: () => Promise<void>;
    }>();

  // Lists are read again after a reconnection, on request and when the window
  // comes back to the front; a clock keeps "지남" and the day itself right.
  const again = useRef(() => {});
  again.current = () => {
    tick(Date.now());
    for (const s of [...sources, rooms]) void s.load();
  };
  useEffect(() => listen(() => again.current()), []);
  useEffect(() => {
    let seen = Date.now();
    const back = () => {
      if (Date.now() - seen < 10000) return;
      seen = Date.now();
      again.current();
    };
    window.addEventListener("focus", back);
    const timer = setInterval(() => tick(Date.now()), 30000);
    return () => {
      window.removeEventListener("focus", back);
      clearInterval(timer);
    };
  }, []);

  async function act(
    id: string,
    run: () => Promise<unknown>,
    done: { text: string; undo?: () => Promise<void> },
  ) {
    wait(id);
    say(undefined);
    try {
      await run();
      say(done);
    } catch (e) {
      say({ text: message(e), bad: true });
    } finally {
      wait("");
    }
  }
  const toMain = (nav: MainNav) =>
    askMain(nav, () =>
      say({ text: "기본 창을 찾을 수 없습니다. 기본 창을 연 뒤 다시 누르세요.", bad: true }),
    );
  function toCalendar(s: Schedule) {
    try {
      localStorage.setItem(
        "lm:nav:calendar",
        JSON.stringify({
          id: s.id,
          start_at: s.start_at,
          scope: s.scope,
          channel_id: s.channel_id,
          ts: Date.now(),
        }),
      );
    } catch {}
    // Only the main window of the desktop app may start another window.
    if (desktop) toMain({ kind: "calendar" });
    else
      openPopup("calendar", () =>
        say({ text: "팝업이 차단되어 새 탭으로 엽니다." }),
      );
  }
  const setTask = (t: Task, status: Task["status"]) =>
    request("tasks/" + t.id, "PATCH", { status }).then(() => {
      window.dispatchEvent(new Event("lm-tasks"));
    });

  const room = (s: Schedule) =>
    s.scope === "channel"
      ? rooms.items?.find((c) => c.id === s.channel_id)
      : undefined;
  const key = query.trim().normalize().toLowerCase();
  const hit = (...parts: (string | undefined)[]) =>
    !key || parts.join("\n").normalize().toLowerCase().includes(key);
  const date0 = date(now),
    date1 = date(now + day);
  const openNotices = (notices.items || []).filter((n) => !n.acked_by_me),
    openTasks = (tasks.items || []).filter((t) => t.status !== "done"),
    coming: Coming[] = [
      ...(schedules.items || [])
        .filter((s) => s.end_at > now || s.start_at >= now)
        .map((schedule) => ({ at: schedule.start_at, schedule })),
      // Minutes stay until they are closed: a meeting may run late.
      ...(meetings.items || [])
        .filter((m) => m.status !== "completed")
        .map((meeting) => ({
          at: Date.parse(
            meeting.meeting_date + "T" + (meeting.start_time || "00:00") + "+09:00",
          ),
          meeting,
        })),
    ],
    // A run waits for an approval by anyone, or for a step of this user.
    openRuns = (runs.items || []).filter(
      (r) => r.pending_signoff_count > 0 || r.my_pending_steps > 0,
    ),
    waiting = pending(messages.items),
    ringing = due(reminders.items),
    late = openTasks.filter((t) => t.due_date && t.due_date <= date0);
  const weight = { high: 0, normal: 1, low: 2 };
  const shown = {
    notices: openNotices.filter((n) =>
      hit(n.title, n.body, n.creator_name, n.channel_name),
    ),
    tasks: openTasks
      .filter((t) => hit(t.title, t.description, t.channel_name))
      .sort(
        (a, b) =>
          (a.due_date || "9999").localeCompare(b.due_date || "9999") ||
          weight[a.priority] - weight[b.priority] ||
          b.updated_at - a.updated_at,
      ),
    runs: openRuns
      .filter((r) => hit(r.title, r.category, r.channel_name, "절차서"))
      .sort(
        (a, b) =>
          Number(!a.pending_signoff_count) - Number(!b.pending_signoff_count) ||
          a.started_at - b.started_at,
      ),
    reminders: (reminders.items || [])
      .filter((r) => hit(r.snippet, r.note, r.author_name, r.channel_name))
      .sort(
        (a, b) =>
          Number(!a.fired_at) - Number(!b.fired_at) || a.remind_at - b.remind_at,
      ),
    schedules: coming
      .filter(({ schedule: s, meeting: m }) =>
        s
          ? hit(s.title, s.memo, s.display_name, room(s)?.name)
          : hit(m.title, m.channel_name, m.creator_name, "회의"),
      )
      .sort((a, b) => a.at - b.at),
    messages: waiting.filter((s) => hit(s.message, s.channel_name)),
  };
  const counts = {
    notices: shown.notices.length,
    tasks: shown.tasks.length + shown.runs.length,
    reminders: shown.reminders.length,
    dates: shown.schedules.length + shown.messages.length,
  };
  const ready = sources.every((s) => s.items && !s.err);
  const total = Object.values(counts).reduce((a, b) => a + b);
  const isToday = ({ at }: Coming) => at < today + day;
  // Both kinds of dates share one card.
  const dates = {
    items: schedules.items && meetings.items,
    err: schedules.err || meetings.err,
    load: async () => {
      await Promise.all([schedules.load(), meetings.load()]);
    },
  };
  const on = (f: Filter) => filter === "all" || filter === f;
  const label = (text: string, n?: number) => (
    <>
      {text}
      {n !== undefined && <span>{n}</span>}
    </>
  );

  return (
    <>
      <div className="hubTop">
        <dl className="numberStrip">
          {(
            [
              ["지금 확인", openNotices.length + ringing.length, notices.items && reminders.items],
              ["오늘까지 할 일", late.length, tasks.items],
              ["오늘 남은 일정", coming.filter(isToday).length, dates.items],
              ["보낼 예약 메시지", waiting.length, messages.items],
            ] as [string, number, unknown][]
          ).map(([name, n, known]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{known ? n : "–"}</dd>
            </div>
          ))}
        </dl>
        <div className="hubFilter">
          <RadioChips
            label="보기"
            value={filter}
            onChange={(v) => choose(v as Filter)}
            options={[
              ["all", label("전체", total)],
              ["notices", label("미확인 공지", counts.notices)],
              ["tasks", label("내 할 일", counts.tasks)],
              ["reminders", label("리마인더", counts.reminders)],
              ["dates", label("일정 · 예약", counts.dates)],
            ]}
          />
          <input
            type="search"
            aria-label="할 일함 검색"
            placeholder="제목 · 내용 · 대화방 검색"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
      </div>
      <div className="modalBody">
        {ready && !total && !key && filter === "all" ? (
          <div className="emptyState">
            <CircleCheck aria-hidden="true" />
            <p>모두 확인했습니다. 지금 처리할 일이 없습니다.</p>
          </div>
        ) : (
          <div className="hubGrid" data-single={filter !== "all" || undefined}>
            {(on("notices") || on("tasks")) && (
              <div>
                {on("notices") && (
                  <Section
                    id="notices"
                    title="미확인 공지"
                    Icon={Megaphone}
                    source={notices}
                    rows={shown.notices}
                    none="확인하지 않은 공지가 없습니다."
                    searching={!!key}
                  >
                    {(n) => (
                      <Row
                        key={n.id}
                        title={n.title}
                        text={n.body}
                        hint="공지 열기"
                        meta={
                          <>
                            {n.scope === "global" ? "전체 공지" : <Room name={n.channel_name} />}
                            {" · "}
                            {n.creator_name} · {stamp(n.created_at)}
                          </>
                        }
                        open={() => toMain({ kind: "notices", id: n.id })}
                      >
                        <button
                          type="button"
                          className="outline"
                          disabled={offline || busy === n.id}
                          onClick={() =>
                            void act(
                              n.id,
                              async () => {
                                await request("notices/" + n.id + "/ack", "POST", {});
                                window.dispatchEvent(new Event("lm-notices"));
                              },
                              { text: `‘${n.title}’ 공지를 확인했습니다.` },
                            )
                          }
                        >
                          <Check /> 확인했습니다
                        </button>
                      </Row>
                    )}
                  </Section>
                )}
                {on("tasks") && (runs.err || openRuns.length > 0) && (
                  <Section
                    id="runs"
                    title="업무 절차서"
                    Icon={ClipboardCheck}
                    source={runs}
                    rows={shown.runs}
                    none="진행할 절차서가 없습니다."
                    searching={!!key}
                  >
                    {(r) => (
                      <Row
                        key={r.id}
                        mark={r.pending_signoff_count > 0 ? "승인 대기" : undefined}
                        tag={r.pending_signoff_count > 0 ? undefined : "절차서"}
                        title={r.title}
                        hint="절차서 열기"
                        meta={
                          <>
                            완료 {r.done_steps} / {r.total_steps}단계
                            {r.pending_signoff_count > 0 &&
                              ` · 승인 대기 ${r.pending_signoff_count}건`}
                            {r.my_pending_steps > 0 &&
                              ` · 내 단계 ${r.my_pending_steps}개`}
                            {" · "}
                            {r.scope === "channel" ? (
                              <Room
                                name={r.channel_name}
                                type={rooms.items?.find((c) => c.id === r.channel_id)?.type}
                              />
                            ) : (
                              "개인"
                            )}
                          </>
                        }
                        open={() => go({ tab: "runbooks", run_id: r.id })}
                      />
                    )}
                  </Section>
                )}
                {on("tasks") && (
                  <Section
                    id="tasks"
                    title="내 할 일"
                    Icon={ListTodo}
                    source={tasks}
                    rows={shown.tasks}
                    none="남은 할 일이 없습니다."
                    searching={!!key}
                  >
                    {(t) => {
                      const was = t.status;
                      return (
                        <Row
                          key={t.id}
                          mark={
                            !t.due_date || t.due_date > date0
                              ? undefined
                              : t.due_date < date0
                                ? "지남"
                                : "오늘"
                          }
                          title={t.title}
                          hint="업무 보드 열기"
                          meta={
                            <>
                              {t.due_date
                                ? "마감 " +
                                  (t.due_date === date1
                                    ? "내일"
                                    : dayText.format(Date.parse(t.due_date + "T00:00+09:00")))
                                : "마감일 없음"}
                              {t.priority === "high" && " · 중요"}
                              {was === "doing" && " · 진행 중"}
                              {" · "}
                              {t.scope === "channel" ? <Room name={t.channel_name} /> : "개인"}
                            </>
                          }
                          open={() => toMain({ kind: "tasks" })}
                        >
                          {t.source_post_id && t.source_channel_id && (
                            <button
                              type="button"
                              className="hubIcon"
                              aria-label="원문 메시지로 이동"
                              title="원문 메시지로 이동"
                              onClick={() =>
                                toMain({
                                  kind: "post",
                                  ref: {
                                    channel_id: t.source_channel_id!,
                                    post_id: t.source_post_id!,
                                    root_id: t.source_root_id,
                                  },
                                })
                              }
                            >
                              <MessageSquare />
                            </button>
                          )}
                          <button
                            type="button"
                            className="outline"
                            disabled={offline || busy === t.id}
                            onClick={() =>
                              void act(t.id, () => setTask(t, "done"), {
                                text: `‘${t.title}’ 할 일을 완료했습니다.`,
                                undo: () =>
                                  act(t.id, () => setTask(t, was), {
                                    text: `‘${t.title}’ 할 일을 되돌렸습니다.`,
                                  }),
                              })
                            }
                          >
                            <Check /> 완료
                          </button>
                        </Row>
                      );
                    }}
                  </Section>
                )}
              </div>
            )}
            {(on("reminders") || on("dates")) && (
              <div>
                {on("reminders") && (
                  <Section
                    id="reminders"
                    title="리마인더"
                    Icon={BellRing}
                    source={reminders}
                    rows={shown.reminders}
                    none="등록한 리마인더가 없습니다."
                    searching={!!key}
                  >
                    {(r) => (
                      <Row
                        key={r.id}
                        mark={r.fired_at || r.remind_at <= now ? "도착" : undefined}
                        title={r.note || r.snippet}
                        text={r.note ? r.snippet : undefined}
                        hint="메시지로 이동"
                        meta={
                          <>
                            {stamp(r.remind_at)} · {r.author_name} ·{" "}
                            <Room name={r.channel_name} type={r.channel_type} />
                          </>
                        }
                        open={() =>
                          toMain({
                            kind: "post",
                            ref: {
                              channel_id: r.channel_id,
                              post_id: r.post_id,
                              root_id: r.root_id,
                            },
                          })
                        }
                      >
                        <button
                          type="button"
                          className="outline"
                          disabled={offline || busy === r.id}
                          onClick={() =>
                            void act(
                              r.id,
                              async () => {
                                await request("reminders/" + r.id, "DELETE");
                                remindersChanged();
                              },
                              {
                                text:
                                  r.fired_at || r.remind_at <= now
                                    ? "리마인더를 확인했습니다."
                                    : "리마인더를 취소했습니다.",
                              },
                            )
                          }
                        >
                          {r.fired_at || r.remind_at <= now ? (
                            <>
                              <Check /> 확인
                            </>
                          ) : (
                            <>
                              <X /> 취소
                            </>
                          )}
                        </button>
                      </Row>
                    )}
                  </Section>
                )}
                {on("dates") && (
                  <>
                    <Section
                      id="schedules"
                      title="일정 (오늘부터 7일)"
                      Icon={CalendarDays}
                      source={dates}
                      rows={shown.schedules}
                      none="7일 안에 잡힌 일정이 없습니다."
                      searching={!!key}
                    >
                      {({ at, schedule: s, meeting: m }) =>
                        m ? (
                          <Row
                            key={m.id}
                            mark={at < today + day ? "오늘" : undefined}
                            tag="회의"
                            title={m.title}
                            hint="회의록 열기"
                            meta={
                              <>
                                {dayText.format(at)}{" "}
                                {m.start_time ? clockText.format(at) : "시간 미정"}
                                {m.status === "in_progress" && " · 진행 중"}
                                {" · "}
                                {m.scope === "channel" ? (
                                  <Room
                                    name={m.channel_name}
                                    type={rooms.items?.find((c) => c.id === m.channel_id)?.type}
                                  />
                                ) : (
                                  "개인"
                                )}
                              </>
                            }
                            open={() => go({ tab: "meetings", meeting_id: m.id })}
                          />
                        ) : (
                          <Row
                            key={s.id + s.start_at}
                            mark={at < today + day ? "오늘" : undefined}
                            title={s.title}
                            hint="팀 일정에서 보기"
                            meta={
                              <>
                                {dayText.format(Math.max(s.start_at, today))}{" "}
                                {s.all_day
                                  ? "종일"
                                  : s.start_at < today
                                    ? "진행 중"
                                    : clockText.format(s.start_at)}
                                {" · "}
                                {room(s) ? (
                                  <Room name={room(s)!.name} type={room(s)!.type} />
                                ) : s.scope === "channel" ? (
                                  "채널 일정"
                                ) : (
                                  "개인 일정"
                                )}
                                {s.scope === "channel" && " · " + s.display_name}
                              </>
                            }
                            open={() => toCalendar(s)}
                          />
                        )
                      }
                    </Section>
                    <Section
                      id="messages"
                      title="예약된 메시지"
                      Icon={Clock}
                      source={messages}
                      rows={shown.messages}
                      none="보낼 예약 메시지가 없습니다."
                      searching={!!key}
                    >
                      {(s) => (
                        <li key={s.id}>
                          <div className="hubOpen">
                            <b>{s.message}</b>
                            <small>
                              {stamp(s.send_at)} 전송 ·{" "}
                              {s.channel_name ? (
                                <Room name={s.channel_name} type={s.channel_type} />
                              ) : (
                                "나간 대화방"
                              )}
                            </small>
                          </div>
                        </li>
                      )}
                    </Section>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {note && (
        <div className="hubNote" role={note.bad ? "alert" : "status"} data-bad={note.bad || undefined}>
          <span>{note.text}</span>
          {note.undo && (
            <button type="button" disabled={offline} onClick={() => void note.undo!()}>
              되돌리기
            </button>
          )}
          <button type="button" onClick={() => say(undefined)}>
            닫기
          </button>
        </div>
      )}
    </>
  );
}

// Each module is a page of this window, loaded when it is first opened.
const Meetings = lazy(() =>
  import("./meetings").then((m) => ({ default: m.Meetings })),
);
const Runbooks = lazy(() =>
  import("./runbooks").then((m) => ({ default: m.Runbooks })),
);
const editors = { meetings: Meetings, runbooks: Runbooks };
const pages = {
  today: "오늘 할 일함",
  meetings: "회의 허브",
  runbooks: "업무 절차서",
};
type Page = keyof typeof pages;

export function WorkHubApp({
  user,
  exit,
}: {
  user: { Id: string; Role: string };
  exit: () => void;
}) {
  usePrefs();
  const [page, turn] = useState<Page>("today"),
    // A page that was opened stays: text and a running timer survive a look
    // at the other one.
    [opened, keep] = useState<Page[]>([]),
    [target, aim] = useState<HubNav & { key: number }>();
  const readers = useRef(new Set<() => void>());
  const later = useRef(0);
  const offline = useSync(exit, () => {
    clearTimeout(later.current);
    later.current = window.setTimeout(refresh, 500);
  });
  function go(nav: HubNav) {
    const tab: Page = Object.hasOwn(pages, nav.tab) ? nav.tab : "today";
    turn(tab);
    if (tab === "today") return;
    keep((old) => (old.includes(tab) ? old : [...old, tab]));
    if (nav.meeting_id || nav.run_id || nav.channel_id)
      aim((t) => ({ ...nav, key: (t?.key || 0) + 1 }));
  }
  useEffect(() => onHubNav(go), []);
  useEffect(() => () => clearTimeout(later.current), []);
  function refresh() {
    for (const fn of readers.current) fn();
  }
  const listen = (fn: () => void) => {
    readers.current.add(fn);
    return () => void readers.current.delete(fn);
  };
  return (
    <div className="workspace toolWin hubWin">
      <ToolWinBar icon={<Inbox aria-hidden="true" />} title="업무 허브">
        <div className="hubTabs" role="tablist" aria-label="업무 허브" onKeyDown={walkChoices}>
          {(Object.keys(pages) as Page[]).map((id) => (
            <button
              type="button"
              role="tab"
              key={id}
              aria-selected={page === id}
              tabIndex={page === id ? 0 : -1}
              onClick={() => go({ tab: id })}
            >
              {pages[id]}
            </button>
          ))}
        </div>
        <SyncState offline={offline} />
        <button
          type="button"
          aria-label="새로고침"
          title="새로고침"
          disabled={offline}
          onClick={refresh}
        >
          <RefreshCw />
        </button>
      </ToolWinBar>
      <OfflineBar offline={offline} />
      <ToolHelp key={page} tool={page === "today" ? "workhub" : page} />
      {page === "today" && <Today offline={offline} listen={listen} go={go} />}
      {opened.map((id) => {
        const Page = editors[id as keyof typeof editors];
        return (
          <div className="hubPage" key={id} data-page={id} hidden={page !== id}>
            <Suspense fallback={<p className="welcome">불러오는 중…</p>}>
              <Page
                me={user.Id}
                admin={user.Role === "admin"}
                offline={offline}
                shown={page === id}
                listen={listen}
                target={target?.tab === id ? target : undefined}
              />
            </Suspense>
          </div>
        );
      })}
    </div>
  );
}
