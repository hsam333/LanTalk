import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  X,
  Plus,
  CalendarDays,
  Clock3,
  Repeat2,
  Bell,
  Trash2,
  Copy,
  Lock,
  Calendar as CalendarIcon,
  Hash,
  LockKeyhole,
  MessageSquare,
  NotebookPen,
  Paperclip,
} from "lucide-react";
import {
  type Channel,
  type FileMeta,
  type Profile,
  request,
  desktop,
  type MeetingSummary,
  type Task,
} from "./transport";
import { Attachments, useAttachments } from "./extras";
import { Modal, Segments, Toast, useConfirm } from "./ui";
import { alertSound, ThemeToggle } from "./settings";
import { Combo } from "./combo";
import {
  dayNames,
  type CustomHoliday,
  type DayName,
  type UserBirthday,
} from "./holidays";
import { HolidayAdmin } from "./holidayAdmin";
import { OfflineBar, openHub, SyncState, useSync } from "./popup";
import "./workspace.css";
import "./phase4.css";
import "./calendar.css";

type Item = {
  id: string;
  owner_id: string;
  display_name: string;
  channel_id: string;
  scope: string;
  is_locked?: boolean;
  title: string;
  memo: string;
  color: string;
  start_at: number;
  end_at: number;
  series_start: number;
  all_day: boolean;
  repeat_rule: string;
  repeat_until: number;
  remind_minutes: number;
  files: FileMeta[];
  // A task due that day; shown read-only (edited in the 업무 보드).
  task?: Task;
  // Minutes of a meeting that day; kept in the 회의 허브 of the work hub.
  meeting?: MeetingSummary;
};
type Source = {
  id: string;
  name: string;
  tint: string;
  // Plain channel name for display next to <SourceMark />; `name` keeps the text prefix for combos.
  plain?: string;
  priv?: boolean;
};
function SourceMark({ src }: { src: Source }) {
  if (src.plain === undefined) return null;
  return src.priv ? (
    <LockKeyhole aria-hidden="true" className="srcMark" />
  ) : (
    <Hash aria-hidden="true" className="srcMark" />
  );
}
type Editor = { item?: Item; copy?: boolean };
const minute = 60000,
  day = 86400000,
  offset = 9 * 60 * minute;
const local = (ms: number) => new Date(ms + offset);
const iso = (ms: number) => local(ms).toISOString();
const date = (ms: number) => iso(ms).slice(0, 10);
const parse = (value: string) => Date.parse(value + "+09:00");
const midnight = (ms: number) => parse(date(ms) + "T00:00");
const monthStart = (ms: number, delta = 0) =>
  Date.UTC(local(ms).getUTCFullYear(), local(ms).getUTCMonth() + delta, 1) -
  offset;
const weekday = (ms: number) => local(ms).getUTCDay();
const weekStart = (ms: number) => midnight(ms) - weekday(ms) * day;
const days = "일월화수목금토".split("");
const short = (ms: number) =>
  local(ms).getUTCMonth() + 1 + "월 " + local(ms).getUTCDate() + "일";
const clock = (ms: number) => iso(ms).slice(11, 16);
const occurrence = (s: Item) => s.id + "-" + s.start_at;
const rules: Record<string, string> = {
  "": "없음",
  daily: "매일",
  weekly: "매주",
  monthly: "매월",
};
const palette = [
  "#127964",
  "#436dcd",
  "#9b55bf",
  "#c56518",
  "#c44771",
  "#317b99",
];
function tint(id: string) {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return id ? palette[1 + (hash % (palette.length - 1))] : palette[0];
}
const taskStatus = { todo: "대기", doing: "진행", done: "완료" };
// A task's due date as an all-day calendar entry.
function taskItem(t: Task): Item {
  const start = parse(t.due_date + "T00:00");
  return {
    id: "task:" + t.id,
    owner_id: t.creator_id,
    display_name: t.assignee_name || t.creator_name,
    channel_id: t.scope === "channel" ? t.channel_id || "" : "",
    scope: "task",
    title: "[할 일] " + t.title,
    memo: "",
    color: "",
    start_at: start,
    end_at: start + day,
    series_start: start,
    all_day: true,
    repeat_rule: "",
    repeat_until: 0,
    remind_minutes: 0,
    files: [],
    task: t,
  };
}
const meetingStatus = {
  scheduled: "예정",
  in_progress: "진행 중",
  completed: "완료",
};
// A meeting without a start time stands at the top of its day.
function meetingItem(m: MeetingSummary): Item {
  const start = parse(m.meeting_date + "T" + (m.start_time || "00:00"));
  return {
    id: "meeting:" + m.id,
    owner_id: m.creator_id,
    display_name: m.creator_name,
    channel_id: m.channel_id || "",
    scope: "meeting",
    title: "[회의] " + m.title,
    memo: "",
    color: "",
    start_at: start,
    end_at: m.start_time
      ? m.end_time
        ? parse(m.meeting_date + "T" + m.end_time)
        : start
      : start + day,
    series_start: start,
    all_day: !m.start_time,
    repeat_rule: "",
    repeat_until: 0,
    remind_minutes: 0,
    files: [],
    meeting: m,
  };
}
const personal: Source = { id: "", name: "내 일정", tint: tint("") };
const load = (from: number, to: number): Promise<Item[]> =>
  request("schedules?from=" + from + "&to=" + to);
function notify(item: Item, now: number) {
  const message =
    Math.ceil((item.start_at - now) / minute) + "분 뒤 일정: " + item.title;
  alertSound();
  if (desktop) void desktop.NotifySchedule().catch(() => {});
  else if ("Notification" in window && Notification.permission === "granted") {
    try {
      const n = new Notification("랜톡 · 일정", {
        body: "곧 시작하는 일정이 있습니다.",
        tag: occurrence(item),
        silent: true,
        icon: "/favicon.ico",
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {}
  }
  return message;
}

const membersOf = (channels: Channel[]) =>
  channels
    .filter((c) => c.type !== "D" && c.joined_seq !== null)
    .map((c) => c.id)
    .sort()
    .join(",");

// Only the signed-in main window mounts this, so an open or closed calendar
// window never doubles or drops an alert. Fetch on change, then check the
// in-memory horizon every 20 seconds without polling the month.
export function Reminders({ channels }: { channels: Channel[] }) {
  const membership = membersOf(channels);
  const [rev, bump] = useState(0),
    [notice, show] = useState<{ text: string; key: number }>();
  const sent = useRef(new Map<string, number>());
  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => bump((n) => n + 1), 90);
    };
    window.addEventListener("lm-calendar", refresh);
    return () => {
      window.removeEventListener("lm-calendar", refresh);
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    let ended = false,
      loading = false,
      until = 0,
      items: Item[] = [];
    async function check() {
      if (loading) return;
      const now = Date.now();
      if (now + 60 * minute >= until) {
        loading = true;
        try {
          items = await load(now, now + 90 * minute);
          until = now + 90 * minute;
        } catch {
          return;
        } finally {
          loading = false;
        }
      }
      if (ended) return;
      for (const [id, expires] of sent.current)
        if (expires <= now) sent.current.delete(id);
      const alerts: string[] = [];
      for (const s of items) {
        if (
          !s.remind_minutes ||
          s.start_at <= now ||
          s.start_at - s.remind_minutes * minute > now ||
          sent.current.has(occurrence(s))
        )
          continue;
        sent.current.set(occurrence(s), s.start_at);
        alerts.push(notify(s, now));
      }
      if (alerts.length) show({ text: alerts.join(" · "), key: now });
    }
    void check();
    const timer = window.setInterval(check, 20000);
    return () => {
      ended = true;
      clearInterval(timer);
    };
  }, [membership, rev]);
  return notice ? <Toast key={notice.key} text={notice.text} /> : null;
}

// The calendar's own window. It follows schedule and channel changes but
// leaves every reminder to the main window.
export function CalendarApp({
  user,
  exit,
}: {
  user: { Id: string; Role: string };
  exit: () => void;
}) {
  const [sources, setSources] = useState<Source[]>([personal]),
    [rev, bump] = useState(0),
    [channelRev, reload] = useState(0),
    [today, setToday] = useState(() => midnight(Date.now()));
  const timers = useRef({ items: 0, channels: 0 });
  const offline = useSync(exit, () => {
    clearTimeout(timers.current.channels);
    timers.current.channels = window.setTimeout(
      () => reload((n) => n + 1),
      500,
    );
  });
  useEffect(() => {
    const refresh = () => {
      clearTimeout(timers.current.items);
      timers.current.items = window.setTimeout(() => bump((n) => n + 1), 90);
    };
    window.addEventListener("lm-calendar", refresh);
    const clock = window.setInterval(
      () => setToday(midnight(Date.now())),
      30000,
    );
    return () => {
      window.removeEventListener("lm-calendar", refresh);
      clearInterval(clock);
      clearTimeout(timers.current.items);
      clearTimeout(timers.current.channels);
    };
  }, []);
  useEffect(() => {
    let stale = false;
    request("channels")
      .then((channels: Channel[]) => {
        if (stale) return;
        const next = [
          personal,
          ...channels
            .filter((c) => c.type !== "D" && c.joined_seq !== null)
            .map((c) => ({
              id: c.id,
              name: (c.type === "P" ? "비공개 · " : "# ") + c.name,
              plain: c.name,
              priv: c.type === "P",
              tint: tint(c.id),
            }))
            .sort((a, b) => a.name.localeCompare(b.name, "ko")),
        ];
        // Chat traffic also lands here. Keep the same list when nothing moved.
        setSources((old) =>
          JSON.stringify(old) === JSON.stringify(next) ? old : next,
        );
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [channelRev]);
  return (
    <Planner
      sources={sources}
      me={user.Id}
      admin={user.Role === "admin"}
      today={today}
      offline={offline}
      revision={sources.map((s) => s.id).join() + "/" + rev}
    />
  );
}

// Direct jump: type a year or step it, then choose a month.
function MonthJump({
  at,
  today,
  go,
}: {
  at: number;
  today: number;
  go: (year: number, month: number) => void;
}) {
  const [open, show] = useState(false),
    [text, type] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const year = local(at).getUTCFullYear(),
    month = local(at).getUTCMonth();
  const typed = /^\d{4}$/.test(text) ? Number(text) : NaN;
  const valid = typed >= 1970 && typed <= 2100;
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) show(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function leave(y: number, m: number) {
    show(false);
    go(y, m);
  }
  const step = (n: number) =>
    type(String(Math.min(2100, Math.max(1970, (valid ? typed : year) + n))));
  return (
    <div
      className="calJump"
      ref={box}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          show(false);
          box.current?.querySelector("button")?.focus();
        }
      }}
    >
      <button
        className="calTitle"
        aria-expanded={open}
        title="연도와 월 선택"
        onClick={() => {
          type(String(year));
          show(!open);
        }}
      >
        {year}년 {month + 1}월
        <ChevronDown />
      </button>
      {open && (
        <div className="calPicker" role="group" aria-label="연도와 월 선택">
          <div>
            <button aria-label="이전 연도" onClick={() => step(-1)}>
              <ChevronLeft />
            </button>
            <input
              autoFocus
              aria-label="연도"
              inputMode="numeric"
              maxLength={4}
              value={text}
              aria-invalid={!valid}
              onFocus={(e) => e.target.select()}
              onChange={(e) => type(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                  e.preventDefault();
                  step(e.key === "ArrowUp" ? 1 : -1);
                }
                if (e.key === "Enter" && valid) leave(typed, month);
              }}
            />
            <button aria-label="다음 연도" onClick={() => step(1)}>
              <ChevronRight />
            </button>
          </div>
          {!valid && <small role="alert">1970~2100년을 입력하세요.</small>}
          <div className="calMonths">
            {Array.from({ length: 12 }, (_, m) => (
              <button
                key={m}
                disabled={!valid}
                aria-pressed={typed === year && m === month}
                onClick={() => leave(typed, m)}
              >
                {m + 1}월
              </button>
            ))}
          </div>
          <button
            className="link"
            onClick={() =>
              leave(local(today).getUTCFullYear(), local(today).getUTCMonth())
            }
          >
            이번 달로 이동
          </button>
        </div>
      )}
    </div>
  );
}
function Names({ names }: { names: DayName[] }) {
  return names.length ? (
    <span className="calNames">
      {names.map((n, i) => (
        <em
          key={i + n.name}
          data-off={n.off || undefined}
          data-birthday={n.birthday || undefined}
          title={n.name}
        >
          {n.name}
        </em>
      ))}
    </span>
  ) : null;
}
const tall = matchMedia("(min-height: 640px)"),
  taller = matchMedia("(min-height: 880px)");
const watchTall = (fn: () => void) => {
  tall.addEventListener("change", fn);
  return () => tall.removeEventListener("change", fn);
};
const watchTaller = (fn: () => void) => {
  taller.addEventListener("change", fn);
  return () => taller.removeEventListener("change", fn);
};
// How many bars a month cell shows before it counts the rest.
const useBars = () => {
  const high = useSyncExternalStore(watchTall, () => tall.matches),
    higher = useSyncExternalStore(watchTaller, () => taller.matches);
  return higher ? 4 : high ? 3 : 2;
};
// The same number, but never more than the cells have room for, with a line
// kept for "+N". Below 611px "+N" sits beside the date and needs no line.
const useFittingBars = (
  grid: React.RefObject<HTMLDivElement | null>,
  weeks: number,
  shown: boolean,
) => {
  const most = useBars(),
    [room, measure] = useState(most);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!shown || !el) return;
    const fit = () => {
      const line = matchMedia("(max-width:610px)").matches ? 0 : 16;
      measure(
        Math.max(1, Math.floor((el.clientHeight / weeks - 24 - line) / 17)),
      );
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [weeks, shown]);
  return Math.min(most, room);
};

function Planner({
  sources,
  me,
  admin,
  today,
  offline,
  revision,
}: {
  sources: Source[];
  me: string;
  admin: boolean;
  today: number;
  offline: boolean;
  revision: string;
}) {
  const [selected, pick] = useState(today),
    [view, setView] = useState("month"),
    [disabled, exclude] = useState<string[]>([]);
  const [rows, setRows] = useState<Item[]>([]),
    [tasks, setTasks] = useState<Task[]>([]),
    [meetings, setMeetings] = useState<MeetingSummary[]>([]),
    [loading, busy] = useState(false),
    [error, warn] = useState("");
  const [editor, edit] = useState<Editor>(),
    [saving, save] = useState(false),
    [note, tell] = useState({ text: "", key: 0 });
  const say = (text: string) => tell((n) => ({ text, key: n.key + 1 }));
  // Set by "첨부 위치로 이동": the card to reveal once its day is loaded.
  const [target, aim] = useState<{ id: string; at: number; key: number }>();
  const shown = useRef(0);
  const planner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function consume() {
      try {
        const raw = localStorage.getItem("lm:nav:calendar");
        if (!raw) return;
        const nav = JSON.parse(raw);
        localStorage.removeItem("lm:nav:calendar");
        if (!nav || typeof nav.ts !== "number" || Date.now() - nav.ts > 30000)
          return;
        if (!nav.id || typeof nav.start_at !== "number") return;
        const at = midnight(nav.start_at);
        pick(at);
        const srcId = nav.scope === "channel" ? nav.channel_id || "" : "";
        exclude((cur) => cur.filter((id) => id !== srcId));
        aim({ id: nav.id, at, key: nav.ts });
      } catch {}
    }
    consume();
    window.addEventListener("storage", consume);
    window.addEventListener("focus", consume);
    return () => {
      window.removeEventListener("storage", consume);
      window.removeEventListener("focus", consume);
    };
  }, []);
  useEffect(() => {
    if (!target || shown.current === target.key) return;
    const card = planner.current?.querySelector(".calCard.highlighted");
    if (!card) return;
    shown.current = target.key;
    card.scrollIntoView({ block: "nearest" });
  }, [rows, target]);
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(() => aim(undefined), 6000);
    return () => clearTimeout(timer);
  }, [target]);
  // Everyone reads the administrator's dates; a schedule_change reloads them.
  const [custom, setCustom] = useState<CustomHoliday[]>([]),
    [holidayRev, holidayChanged] = useState(0),
    [managing, manage] = useState(false);
  useEffect(() => {
    let stale = false;
    request("holidays")
      .then((list: CustomHoliday[]) => {
        if (!stale) setCustom(list);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [revision, holidayRev, offline]);
  const [birthdays, setBirthdays] = useState<UserBirthday[]>([]),
    [profileRev, profilesChanged] = useState(0);
  useEffect(() => {
    const changed = () => profilesChanged((n) => n + 1);
    window.addEventListener("lm-profiles", changed);
    return () => window.removeEventListener("lm-profiles", changed);
  }, []);
  useEffect(() => {
    let stale = false;
    request("users")
      .then((list: Profile[]) => {
        if (stale) return;
        setBirthdays(
          list.flatMap((p) =>
            /^\d{4}-\d{2}-\d{2}$/.test(p.birthday ?? "")
              ? [{ id: p.id, name: p.display_name, birthday: p.birthday! }]
              : [],
          ),
        );
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [revision, profileRev, offline]);
  const names = (at: number) => dayNames(date(at), custom, birthdays);
  const holiday = (at: number) => names(at).some((n) => n.off);
  const confirm = useConfirm();
  const month = monthStart(selected),
    next = monthStart(selected, 1);
  const weekly = view === "week",
    list = view === "list";
  const from = weekly ? weekStart(selected) : list ? month : weekStart(month);
  const to = weekly
    ? from + 7 * day
    : list
      ? next
      : weekStart(next - 1) + 7 * day;
  const period = Array.from(
    { length: Math.round((to - from) / day) },
    (_, idx) => from + idx * day,
  );
  const grid = useRef<HTMLDivElement>(null);
  const bars = useFittingBars(grid, period.length / 7, view === "month");
  // A narrow window shows part of the week: bring the chosen day into it.
  useLayoutEffect(() => {
    const board = grid.current?.parentElement;
    if (!weekly || !board) return;
    const reveal = () => {
      const cell = board.querySelector<HTMLElement>(
        ".calGrid [aria-pressed=true]",
      );
      if (cell && board.scrollWidth > board.clientWidth)
        board.scrollLeft +=
          cell.getBoundingClientRect().left -
          board.getBoundingClientRect().left -
          (board.clientWidth - cell.offsetWidth) / 2;
    };
    reveal();
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [weekly, selected]);
  const visible = sources.filter((src) => !disabled.includes(src.id));
  const byId = new Map(visible.map((src) => [src.id, src]));
  const filtered = [...rows, ...tasks.map(taskItem), ...meetings.map(meetingItem)]
    .filter((s) => byId.has(s.channel_id))
    .sort((a, b) => a.start_at - b.start_at);
  const onDay = (d: number) =>
    filtered.filter(
      (s) => s.start_at < d + day && (s.end_at > d || s.start_at >= d),
    );
  const active = onDay(selected);
  function jump(year: number, index: number) {
    const start = Date.UTC(year, index, 1) - offset;
    pick(
      Math.min(
        start + (local(selected).getUTCDate() - 1) * day,
        monthStart(start, 1) - day,
      ),
    );
  }
  function move(n: number) {
    pick(
      weekly
        ? selected + n * 7 * day
        : Math.min(
            monthStart(selected, n) + (local(selected).getUTCDate() - 1) * day,
            monthStart(selected, n + 1) - day,
          ),
    );
  }
  useEffect(() => {
    let ended = false;
    busy(true);
    warn("");
    load(from, to)
      .then((result) => {
        if (!ended) setRows(result);
      })
      .catch((e) => {
        if (!ended) {
          warn(String(e));
          setRows([]);
        }
      })
      .finally(() => {
        if (!ended) busy(false);
      });
    return () => {
      ended = true;
    };
  }, [from, to, revision]);
  useEffect(() => {
    let ended = false;
    const fetchTasks = () =>
      request("tasks?from=" + date(from) + "&to=" + date(to - day))
        .then((r: Task[]) => !ended && setTasks(r.filter((t) => t.due_date)))
        .catch(() => !ended && setTasks([]));
    void fetchTasks();
    window.addEventListener("lm-tasks", fetchTasks);
    return () => {
      ended = true;
      window.removeEventListener("lm-tasks", fetchTasks);
    };
  }, [from, to, revision, offline]);
  useEffect(() => {
    let ended = false;
    const fetchMeetings = () =>
      request("meetings?from=" + date(from) + "&to=" + date(to - day))
        .then((r: MeetingSummary[]) => !ended && setMeetings(r))
        .catch(() => !ended && setMeetings([]));
    void fetchMeetings();
    window.addEventListener("lm-meetings", fetchMeetings);
    return () => {
      ended = true;
      window.removeEventListener("lm-meetings", fetchMeetings);
    };
  }, [from, to, revision, offline]);
  function refresh() {
    window.dispatchEvent(new Event("lm-calendar"));
  }
  async function action(path: string, post = false) {
    if (saving) return;
    save(true);
    warn("");
    try {
      await request(
        "schedules/" + path,
        post ? "POST" : "DELETE",
        post ? {} : undefined,
      );
      if (post) say("채널에 일정을 공유했습니다.");
      else refresh();
    } catch (e) {
      warn(String(e));
    } finally {
      save(false);
    }
  }
  function remove(s: Item, files?: string) {
    const title =
      files === undefined
        ? "일정 삭제"
        : files
          ? "첨부만 삭제"
          : "첨부 전체 삭제";
    confirm.ask({
      title,
      detail:
        files === undefined
          ? "‘" + s.title + "’ 일정과 모든 반복 회차, 첨부파일을 삭제합니다."
          : "일정은 유지하고 " +
            (files
              ? s.files.find((f) => f.id === files)?.name
              : "모든 첨부파일") +
            "을 삭제합니다. 반복 회차 전체에 적용됩니다.",
      accept: "삭제",
      action: () =>
        void action(
          s.id +
            (files === undefined ? "" : "/files" + (files ? "/" + files : "")),
        ),
    });
  }
  function card(s: Item) {
    const src = byId.get(s.channel_id)!;
    if (s.task)
      return (
        <section
          className="calCard calTask"
          key={occurrence(s)}
          style={{ "--tint": src.tint } as React.CSSProperties}
        >
          <small className="calSource">
            <i />
            <SourceMark src={src} />
            {src.plain ?? src.name} · {s.display_name}
          </small>
          <strong>{s.title}</strong>
          <div className="calMeta">
            <Clock3 />
            마감일 · {taskStatus[s.task.status]}
          </div>
        </section>
      );
    if (s.meeting) {
      const m = s.meeting;
      return (
        <section
          className="calCard calTask"
          key={occurrence(s)}
          style={{ "--tint": src.tint } as React.CSSProperties}
        >
          <small className="calSource">
            <i />
            <SourceMark src={src} />
            {src.plain ?? src.name} · {s.display_name}
          </small>
          <strong>{s.title}</strong>
          <div className="calMeta">
            <Clock3 />
            {m.start_time || (m.end_time ? "" : "시간 미정")}
            {m.end_time && " – " + m.end_time} · {meetingStatus[m.status]}
          </div>
          <div className="calActions">
            <button
              onClick={() =>
                openHub({ tab: "meetings", meeting_id: m.id }, () =>
                  say(
                    desktop
                      ? "기본 창을 찾을 수 없습니다."
                      : "팝업이 차단되어 새 탭으로 엽니다.",
                  ),
                )
              }
            >
              <NotebookPen aria-hidden="true" />
              회의록 열기
            </button>
          </div>
        </section>
      );
    }
    const owns = s.owner_id === me || (!!s.channel_id && admin);
    // A channel's schedule belongs to its members until its owner locks it.
    const canEdit = owns || (!!s.channel_id && !s.is_locked);
    const multi =
      date(s.start_at) !==
      date(Math.max(s.start_at, s.end_at - (s.all_day ? 1 : 0)));
    return (
      <section
        className={
          "calCard" +
          (target?.id === s.id && target.at === midnight(s.start_at)
            ? " highlighted"
            : "")
        }
        key={occurrence(s)}
        style={{ "--tint": src.tint } as React.CSSProperties}
      >
        <small className="calSource">
          <i />
          <SourceMark src={src} />
          {src.plain ?? src.name} · {s.display_name}
          {s.is_locked && (
            <em className="calLocked">
              <Lock />
              잠김
            </em>
          )}
        </small>
        <strong>{s.title}</strong>
        <div className="calMeta">
          <Clock3 />
          {multi ? short(s.start_at) + " " : ""}
          {s.all_day ? "종일" : clock(s.start_at)}
          {multi ? " – " + short(s.end_at - (s.all_day ? 1 : 0)) : ""}
          {s.all_day ? "" : (multi ? " " : " – ") + clock(s.end_at)}
        </div>
        {(s.repeat_rule || s.remind_minutes > 0) && (
          <div className="calMeta">
            {s.repeat_rule && (
              <>
                <Repeat2 />
                {rules[s.repeat_rule]}
                {s.repeat_until > 0
                  ? " · " + date(s.repeat_until) + "까지"
                  : ""}
              </>
            )}
            {s.remind_minutes > 0 && (
              <>
                <Bell />
                {s.remind_minutes}분 전
              </>
            )}
          </div>
        )}
        {s.memo && <p>{s.memo}</p>}
        {s.files.map((f) => (
          <div key={f.id} className="calFile">
            <Attachments files={[f]} />
            {!f.deleted && canEdit && (
              <button
                disabled={saving}
                className="danger"
                title={f.name + " 첨부만 삭제"}
                aria-label="첨부만 삭제"
                onClick={() => remove(s, f.id)}
              >
                <Trash2 />
              </button>
            )}
          </div>
        ))}
        {canEdit && s.files.some((f) => !f.deleted) && (
          <button
            className="danger"
            disabled={saving}
            onClick={() => remove(s, "")}
          >
            첨부 전체 삭제
          </button>
        )}
        <div className="calActions">
          <button onClick={() => edit({ item: s, copy: true })}>
            <Copy />
            복사
          </button>
          {s.channel_id && owns && (
            <button
              disabled={saving}
              onClick={() => void action(s.id + "/share", true)}
            >
              <MessageSquare aria-hidden="true" />
              채널에 공유
            </button>
          )}
          {canEdit && (
            <>
              <button onClick={() => edit({ item: s })}>수정</button>
              <button
                className="danger"
                disabled={saving}
                onClick={() => remove(s)}
              >
                삭제
              </button>
            </>
          )}
        </div>
      </section>
    );
  }
  return (
    <div className="workspace planner" ref={planner}>
      <div className="calHead">
        <strong>
          <CalendarIcon aria-hidden="true" />팀 일정
        </strong>
        <div className="calNav">
          <button aria-label="이전 기간" onClick={() => move(-1)}>
            <ChevronLeft />
          </button>
          <MonthJump at={month} today={today} go={jump} />
          <button aria-label="다음 기간" onClick={() => move(1)}>
            <ChevronRight />
          </button>
          <button className="calToday" onClick={() => pick(today)}>
            오늘
          </button>
          {weekly && (
            <small>
              {short(from)} – {short(to - day)}
            </small>
          )}
        </div>
        <Segments
          label="보기"
          choices={{ month: "월간", week: "주간", list: "목록" }}
          value={view}
          onChange={setView}
        />
        {admin && (
          <button className="outline" onClick={() => manage(true)}>
            공휴일 관리
          </button>
        )}
        <button className="solid" onClick={() => edit({})}>
          <Plus />
          일정 추가
        </button>
        <SyncState offline={offline} />
        <ThemeToggle />
      </div>
      <OfflineBar offline={offline} />
      <div className="calFilters">
        <button
          aria-pressed={visible.length === sources.length}
          onClick={() => exclude([])}
        >
          전체
        </button>
        {sources.map((c) => (
          <button
            key={c.id}
            title={c.name + " · 두 번 클릭하면 단독 보기"}
            style={{ "--tint": c.tint } as React.CSSProperties}
            aria-pressed={!disabled.includes(c.id)}
            onClick={() =>
              exclude((prev) =>
                prev.includes(c.id)
                  ? prev.filter((v) => v !== c.id)
                  : [...prev, c.id],
              )
            }
            onDoubleClick={() =>
              exclude(sources.filter((v) => v.id !== c.id).map((v) => v.id))
            }
          >
            <i />
            <SourceMark src={c} />
            {c.plain ?? c.name}
          </button>
        ))}
      </div>
      {error && (
        <div role="alert" className="warning">
          {error} <button onClick={refresh}>다시 시도</button>
        </div>
      )}
      {list ? (
        <div className="calList" aria-busy={loading}>
          {filtered.length ? (
            filtered.map((s) => (
              <div key={occurrence(s)}>
                <b data-off={holiday(s.start_at) || undefined}>
                  {short(s.start_at)} ({days[weekday(s.start_at)]})
                  <Names names={names(s.start_at)} />
                </b>
                {card(s)}
              </div>
            ))
          ) : (
            <p>{loading ? "불러오는 중" : "이 기간에 일정이 없습니다."}</p>
          )}
        </div>
      ) : (
        <div className="calBody">
          <div className={"calBoard " + view}>
            <div className="calWeekdays">
              {days.map((d) => (
                <b key={d}>{d}</b>
              ))}
            </div>
            <div
              ref={grid}
              className="calGrid"
              style={{
                gridTemplateRows:
                  "repeat(" + period.length / 7 + ",minmax(0,1fr))",
              }}
            >
              {period.map((d) => {
                const events = onDay(d),
                  limit = weekly ? events.length : bars;
                return (
                  <button
                    key={d}
                    aria-label={date(d)}
                    aria-current={d === today ? "date" : undefined}
                    aria-pressed={selected === d}
                    data-muted={!weekly && (d < month || d >= next)}
                    onClick={() => pick(d)}
                  >
                    <span className="calDate">
                      <b data-off={holiday(d) || undefined}>
                        {local(d).getUTCDate()}
                      </b>
                      <Names names={names(d)} />
                    </span>
                    {events.slice(0, limit).map((s) => (
                      <span
                        className="calBar"
                        key={occurrence(s)}
                        title={s.title}
                        style={
                          {
                            "--tint": tint(s.channel_id),
                          } as React.CSSProperties
                        }
                      >
                        {weekly && (
                          <small>
                            {s.all_day ? "종일" : clock(s.start_at)}
                          </small>
                        )}
                        {s.files.some((f) => !f.deleted) && (
                          <Paperclip aria-hidden="true" className="calClip" />
                        )}
                        {s.title}
                      </span>
                    ))}
                    {events.length > limit && (
                      <small>+{events.length - limit}</small>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="calDetail" key={selected}>
            <div className="calDay" data-off={holiday(selected) || undefined}>
              {short(selected)} ({days[weekday(selected)]})
              <Names names={names(selected)} />
              <small>{active.length}건</small>
            </div>
            {active.length ? (
              active.map(card)
            ) : (
              <div className="calEmpty emptyState">
                <CalendarDays />
                {loading ? "불러오는 중" : "등록된 일정이 없습니다."}
                <button className="outline" onClick={() => edit({})}>
                  + 이 날에 추가
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {editor &&
        (!editor.item ||
          sources.some((c) => c.id === editor.item?.channel_id)) && (
          <ScheduleEditor
            me={me}
            admin={admin}
            {...editor}
            sources={sources}
            selected={selected}
            close={() => edit(undefined)}
            done={(s) => {
              edit(undefined);
              pick(midnight(s.start_at));
              exclude((prev) => prev.filter((id) => id !== s.channel_id));
              refresh();
            }}
          />
        )}
      {managing && admin && (
        <HolidayAdmin
          items={custom}
          selected={date(selected)}
          changed={() => holidayChanged((n) => n + 1)}
          close={() => manage(false)}
        />
      )}
      {confirm.dialog}
      {note.text && <Toast key={note.key} text={note.text} />}
    </div>
  );
}

function ScheduleEditor({
  item,
  copy,
  selected,
  sources,
  me,
  admin,
  close,
  done,
}: Editor & {
  me: string;
  admin: boolean;
  selected: number;
  sources: Source[];
  close: () => void;
  done: (s: Item) => void;
}) {
  const updating = !!item && !copy;
  const [cid, choose] = useState(
    copy
      ? item?.channel_id
        ? ""
        : sources[1]?.id || ""
      : item?.channel_id || "",
  );
  const [title, setTitle] = useState(item?.title || ""),
    [memo, setMemo] = useState(item?.memo || "");
  const [allDay, all] = useState(item?.all_day || false);
  const start = item ? item.series_start : selected + 9 * 60 * minute;
  const end = start + (item ? item.end_at - item.start_at : 60 * minute);
  const [begin, setBegin] = useState(iso(start).slice(0, 16)),
    [finish, setFinish] = useState(
      iso(item?.all_day ? Math.max(start, end - 1) : end).slice(0, 16),
    );
  const [rule, repeat] = useState(item?.repeat_rule || ""),
    [until, limit] = useState(
      item?.repeat_until ? date(item.repeat_until) : "",
    ),
    [reminder, remind] = useState(String(item?.remind_minutes || 0));
  const [share, announce] = useState(false),
    [withFiles, include] = useState(false),
    [removed, remove] = useState<string[]>([]);
  const [saving, busy] = useState(false),
    [error, warn] = useState("");
  const scope = cid ? "channel" : "personal";
  const [fixed, fix] = useState(!!item?.is_locked && !copy);
  // Only its author and an administrator decide who else may change it.
  const canLock = !!cid && !copy && (!item || item.owner_id === me || admin);
  const upload = useAttachments(cid, saving, scope);
  const label = copy ? "일정 복사" : updating ? "일정 수정" : "일정 추가";
  const hasFiles = item?.files.some((f) => !f.deleted);
  const locked = upload.loading || saving;
  // What the form opened with. Leaving asks once anything differs from it.
  const state = JSON.stringify([
    cid,
    title,
    memo,
    allDay,
    begin,
    finish,
    rule,
    until,
    reminder,
    share,
    withFiles,
    removed,
    fixed,
  ]);
  const [opened] = useState(state);
  const { ask, dialog } = useConfirm();
  function mayLeave() {
    if (saving || (state === opened && !upload.files.length && !upload.loading))
      return true;
    ask({
      title: label + " 취소",
      detail:
        "저장하지 않은 일정 내용을 버릴까요?" +
        (upload.files.length ? " 올린 첨부도 제거됩니다." : ""),
      accept: "버리기",
      action: close,
    });
    return false;
  }
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function submit() {
    if (locked) return;
    const start_at = allDay
      ? parse(begin.slice(0, 10) + "T00:00")
      : parse(begin);
    const end_at = allDay
      ? parse(finish.slice(0, 10) + "T00:00") + day
      : parse(finish);
    const repeat_until = rule && until ? parse(until + "T23:59:59.999") : 0;
    if (!title.trim()) return warn("제목을 입력하세요.");
    if (
      !Number.isFinite(start_at) ||
      !Number.isFinite(end_at) ||
      end_at < start_at
    )
      return warn("시작과 종료 일시를 확인하세요.");
    if (repeat_until && repeat_until < start_at)
      return warn("반복 종료일은 시작일 이후로 지정하세요.");
    if (!sources.some((s) => s.id === cid))
      return warn("일정을 저장할 채널을 다시 선택하세요.");
    if (
      !copy &&
      reminder !== "0" &&
      !desktop &&
      "Notification" in window &&
      Notification.permission === "default"
    )
      void Notification.requestPermission().catch(() => {});
    busy(true);
    warn("");
    try {
      const target = { scope, channel_id: cid };
      const result: Item = await request(
        "schedules" + (item ? "/" + item.id : "") + (copy ? "/copy" : ""),
        updating ? "PATCH" : "POST",
        copy
          ? {
              ...target,
              copy_files: withFiles,
              ...(start_at !== start ? { start_at } : {}),
              ...(end_at !== end ? { end_at } : {}),
            }
          : {
              ...target,
              title,
              memo,
              color: item?.color || tint(cid),
              start_at,
              end_at,
              all_day: allDay,
              repeat_rule: rule,
              repeat_until,
              remind_minutes: Number(reminder),
              share_to_channel: !updating && !!cid && share,
              file_ids: upload.files.map((f) => f.id),
              remove_file_ids: removed,
              ...(canLock ? { is_locked: fixed } : {}),
            },
      );
      upload.clear();
      if (mounted.current) done(result);
    } catch (e) {
      warn(String(e));
    } finally {
      busy(false);
    }
  }
  return (
    <Modal
      className="panel scheduleEditor"
      label={label}
      close={close}
      guard={mayLeave}
    >
      <form
        className="calPasteZone"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onPaste={(e) => {
          if (copy || !e.clipboardData.files.length) return;
          e.preventDefault();
          void upload.add(Array.from(e.clipboardData.files));
        }}
      >
        <div className="calHead">
          <strong>{label}</strong>
          <button type="button" data-dismiss aria-label="편집 닫기">
            <X />
          </button>
        </div>
        {item?.repeat_rule && (
          <small>
            반복 일정 전체에 적용됩니다. 첫 회차 기준으로 표시합니다.
          </small>
        )}
        <Combo
          label="캘린더"
          items={sources}
          value={cid}
          onChange={choose}
          empty="찾는 캘린더가 없습니다."
          disabled={updating || locked || upload.files.length > 0}
        />
        {upload.files.length > 0 && (
          <small>첨부를 모두 제거하면 캘린더를 변경할 수 있습니다.</small>
        )}
        {copy ? (
          <strong>{title}</strong>
        ) : (
          <label>
            제목
            <input
              data-focus
              name="title"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="일정 제목"
            />
          </label>
        )}
        <label className="remember">
          <input
            type="checkbox"
            disabled={copy}
            checked={allDay}
            onChange={(e) => all(e.target.checked)}
          />
          종일
        </label>
        <div className="calTimes">
          <label>
            시작
            <input
              type={allDay ? "date" : "datetime-local"}
              name="start_at"
              value={allDay ? begin.slice(0, 10) : begin}
              onChange={(e) => {
                const v = e.target.value + (allDay ? "T00:00" : "");
                if (
                  Number.isFinite(parse(v)) &&
                  Number.isFinite(parse(begin)) &&
                  Number.isFinite(parse(finish))
                )
                  setFinish(
                    iso(parse(v) + parse(finish) - parse(begin)).slice(0, 16),
                  );
                setBegin(v);
              }}
            />
          </label>
          <label>
            종료
            <input
              type={allDay ? "date" : "datetime-local"}
              name="end_at"
              value={allDay ? finish.slice(0, 10) : finish}
              onChange={(e) =>
                setFinish(e.target.value + (allDay ? "T00:00" : ""))
              }
            />
          </label>
        </div>
        {!copy ? (
          <>
            <label>
              메모
              <textarea
                rows={3}
                maxLength={3000}
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder="장소 또는 준비할 내용을 입력하세요."
              />
            </label>
            <Segments
              label="반복"
              choices={rules}
              value={rule}
              onChange={repeat}
            />
            {rule && (
              <label>
                반복 종료일 (선택)
                <input
                  type="date"
                  value={until}
                  onChange={(e) => limit(e.target.value)}
                />
              </label>
            )}
            <Segments
              label="알림"
              choices={{
                0: "없음",
                10: "10분 전",
                30: "30분 전",
                60: "60분 전",
              }}
              value={reminder}
              onChange={remind}
            />
            <div
              ref={upload.box}
              className={"calUploads" + (upload.drag ? " dropping" : "")}
            >
              <div>
                {upload.picker} 첨부파일{" "}
                <small>이미지는 Ctrl+V로 붙여넣기</small>
              </div>
              {item?.files
                .filter((f) => !f.deleted)
                .map((f) => (
                  <label className="remember" key={f.id}>
                    <input
                      type="checkbox"
                      checked={removed.includes(f.id)}
                      onChange={(e) =>
                        remove(
                          e.target.checked
                            ? [...removed, f.id]
                            : removed.filter((v) => v !== f.id),
                        )
                      }
                    />
                    {f.name} 삭제
                  </label>
                ))}
              {upload.chips}
            </div>
            {cid && !updating && (
              <label className="remember">
                <input
                  type="checkbox"
                  checked={share}
                  onChange={(e) => announce(e.target.checked)}
                />
                채널 채팅창에 일정 안내 공유
              </label>
            )}
            {canLock && (
              <label className="remember">
                <input
                  type="checkbox"
                  checked={fixed}
                  onChange={(e) => fix(e.target.checked)}
                />
                다른 참여자가 수정할 수 없도록 잠금
              </label>
            )}
          </>
        ) : (
          <>
            <p>메모 · 반복 · 알림 설정도 함께 복사됩니다.</p>
            {hasFiles && (
              <label className="remember">
                <input
                  type="checkbox"
                  checked={withFiles}
                  onChange={(e) => include(e.target.checked)}
                />
                첨부파일도 복사
              </label>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="warning">
            {error}
          </p>
        )}
        <div className="calSubmit">
          <button type="button" className="outline" data-dismiss>
            {saving ? "닫기" : "취소"}
          </button>
          <button className="solid" disabled={locked}>
            {saving ? "처리 중…" : copy ? "복사하기" : "저장"}
          </button>
        </div>
      </form>
      {dialog}
    </Modal>
  );
}
