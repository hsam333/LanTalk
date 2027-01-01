import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  CircleCheck,
  Download,
  Hash,
  ListTodo,
  LockKeyhole,
  NotebookPen,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Send,
  StickyNote,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import {
  desktop,
  Failure,
  request,
  type Channel,
  type Meeting,
  type MeetingAction,
  type MeetingSummary,
  type Profile,
} from "./transport";
import { useServerList } from "./chatExtras";
import { Combo } from "./combo";
import { serverFile, type ExportProgress } from "./localSave";
import {
  changes,
  fieldNames,
  fieldsOf,
  problem,
  rebase,
  stopwatch,
  tidy,
  type FieldName,
  type Fields,
} from "./meetingLogic";
import { Meter } from "./motion";
import { askMain, RoomTargets, type HubNav, type MainNav } from "./popup";
import { Modal, RadioChips, Segments, useConfirm } from "./ui";
import { printable } from "./wikiPrint";
import "./meetings.css";

// The second page of the work hub: minutes with an agenda, decisions and
// follow-up work that goes to the task board. Everything but the follow-up
// work is edited here and sent by one save; follow-up work is stored at once.

const message = (e: unknown) =>
  e instanceof TypeError && /fetch/i.test(e.message)
    ? "서버에 연결할 수 없습니다. 연결된 뒤 다시 시도하세요."
    : e instanceof Error
      ? e.message
      : String(e);
const statuses = { scheduled: "예정", in_progress: "진행 중", completed: "완료" };
const priorities = { low: "낮음", normal: "보통", high: "높음" };
const taskStates = { todo: "대기", doing: "진행", done: "완료" };
// Calendar days are Korean days, as in the calendar window.
const todayText = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
// "1월 3일 (일)", with the year when it is not this one.
const dayText = (date: string) => {
  const at = Date.parse(date + "T00:00Z");
  if (Number.isNaN(at)) return "날짜 없음";
  const d = new Date(at);
  return (
    (date.slice(0, 4) === todayText().slice(0, 4) ? "" : d.getUTCFullYear() + "년 ") +
    `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${"일월화수목금토"[d.getUTCDay()]})`
  );
};
const timeText = (m: { start_time: string; end_time: string }) =>
  m.start_time || m.end_time
    ? m.start_time + (m.end_time ? " ~ " + m.end_time : "")
    : "";
const plain = (s: string) => s.trim().normalize().toLowerCase();
const SHOWN = 40;

type Person = { id: string; display_name: string };
// The meeting on the right. Without a doc it has not been saved yet.
type Open = {
  doc: Meeting | null;
  scope: "personal" | "channel";
  channel_id: string;
  base: Fields;
  mine: Fields;
};
type Note = {
  text: string;
  bad?: boolean;
  action?: [string, () => void];
};

// What was typed and not saved yet, kept in this browser profile like a wiki
// draft: one per account, gone with the next save.
const draftKey = (me: string) => "meetingDraft:" + me;
type Draft = Pick<Open, "scope" | "channel_id" | "base" | "mine"> & { id: string };
function readDraft(me: string): Draft | undefined {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(me)) || "null");
    if (typeof d?.mine?.title === "string" && Array.isArray(d.mine.agenda)) return d;
  } catch {}
}
function dropDraft(me: string) {
  try {
    localStorage.removeItem(draftKey(me));
  } catch {}
}

export function Meetings({
  me,
  admin,
  offline,
  shown,
  listen,
  target,
}: {
  me: string;
  admin: boolean;
  offline: boolean;
  // False while another page of the hub is in front.
  shown: boolean;
  listen: (fn: () => void) => () => void;
  target?: HubNav & { key: number };
}) {
  const list = useServerList<MeetingSummary>("meetings", "lm-meetings"),
    channels = useServerList<Channel>("channels", "lm-profiles");
  const joined = (channels.items || []).filter((c) => c.joined_seq !== null),
    rooms = joined.filter((c) => c.type !== "D");
  // "" everything, "personal", or a channel id.
  const [where, look] = useState(""),
    [status, only] = useState(""),
    [query, search] = useState("");
  const [open, set] = useState<Open>(),
    [clash, warn] = useState<{ names: FieldName[]; who: string; theirs: Meeting }>(),
    [note, say] = useState<Note>(),
    [busy, wait] = useState(""),
    [progress, step] = useState<ExportProgress>(),
    [sharing, share] = useState(false),
    [ready, start] = useState(false);
  const stop = useRef<AbortController>(undefined);
  const { ask, dialog } = useConfirm();
  const now = useRef(open);
  now.current = open;
  const dirty = !!open && Object.keys(changes(open.base, open.mine)).length > 0;
  const unsaved = useRef(dirty);
  unsaved.current = dirty;

  // ---- opening, leaving ----------------------------------------------------
  const turn = useRef(0);
  async function show(id: string, keep?: Draft) {
    const mine = ++turn.current;
    say(undefined);
    warn(undefined);
    try {
      const doc: Meeting = await request("meetings/" + id);
      if (mine !== turn.current) return;
      const theirs = fieldsOf(doc);
      const merged = keep && rebase(keep.base, keep.mine, theirs);
      set({
        doc,
        scope: doc.scope,
        channel_id: doc.channel_id || "",
        base: theirs,
        mine: merged ? merged.fields : theirs,
      });
      if (merged?.clash.length)
        warn({ names: merged.clash, who: doc.updated_by_name, theirs: doc });
    } catch (e) {
      if (mine !== turn.current) return;
      if (keep && !(e instanceof Failure)) throw e;
      if (keep) dropDraft(me);
      set(undefined);
      say({
        text:
          e instanceof Failure && (e.status === 404 || e.status === 403)
            ? "회의록이 삭제되었거나 볼 권한이 없습니다."
            : message(e),
        bad: true,
      });
    }
  }
  function blank(channel = where === "personal" ? "" : where) {
    turn.current++;
    say(undefined);
    warn(undefined);
    const scope = rooms.some((c) => c.id === channel) ? "channel" : "personal";
    const mine: Fields = {
      title: "",
      meeting_date: todayText(),
      start_time: "",
      end_time: "",
      status: "scheduled",
      attendees: [me],
      agenda: [],
      decisions: [],
      notes: "",
    };
    set({
      doc: null,
      scope,
      channel_id: scope === "channel" ? channel : "",
      base: mine,
      mine,
    });
  }
  // Runs at once, or after the unsaved edits were given up.
  function leave(next: () => void) {
    if (!unsaved.current) return next();
    ask({
      title: "저장하지 않은 회의록",
      detail: "저장하지 않은 내용이 있습니다. 버리고 이동할까요?",
      accept: "버리고 이동",
      action: () => {
        dropDraft(me);
        next();
      },
    });
  }
  const pick = (id: string) => {
    if (id !== now.current?.doc?.id) leave(() => void show(id));
  };

  // Text left behind by a closed window comes back first, then the jump that
  // opened this page.
  useEffect(() => {
    const kept = readDraft(me);
    void (async () => {
      if (kept) {
        try {
          if (kept.id) await show(kept.id, kept);
          else set({ ...kept, doc: null });
          if (readDraft(me))
            say({
              text: "저장하지 않은 내용을 이어서 엽니다.",
              action: [
                "버리기",
                () => {
                  dropDraft(me);
                  if (kept.id) void show(kept.id);
                  else set(undefined);
                  say(undefined);
                },
              ],
            });
        } catch {}
      }
      start(true);
    })();
  }, []);
  useEffect(() => {
    if (!ready || !target) return;
    if (target.channel_id) {
      look(target.channel_id);
      only("");
      search("");
      // A meeting of another room would stand beside the wrong list.
      const at = now.current;
      if (at && at.channel_id !== target.channel_id && !unsaved.current) {
        turn.current++;
        set(undefined);
        say(undefined);
      }
    }
    if (target.meeting_id) {
      look("");
      only("");
      search("");
      pick(target.meeting_id);
    }
  }, [ready, target?.key]);
  const keepDraft = useRef(() => {});
  keepDraft.current = () => {
    const at = now.current;
    try {
      if (at && unsaved.current)
        localStorage.setItem(
          draftKey(me),
          JSON.stringify({
            id: at.doc?.id || "",
            scope: at.scope,
            channel_id: at.channel_id,
            base: at.base,
            mine: at.mine,
          }),
        );
      else if (ready) dropDraft(me);
    } catch {}
  };
  useEffect(() => {
    const timer = setTimeout(() => keepDraft.current(), 500);
    return () => clearTimeout(timer);
  }, [open, ready]);
  useEffect(() => {
    const flush = () => keepDraft.current();
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  // ---- what others do meanwhile --------------------------------------------
  // Takes a newer version; unsaved edits stay on top of it.
  function accept(doc: Meeting) {
    const at = now.current;
    if (!at?.doc || at.doc.id !== doc.id) return [];
    const theirs = fieldsOf(doc);
    const merged = rebase(at.base, at.mine, theirs);
    const next = { ...at, doc, base: theirs, mine: merged.fields };
    now.current = next;
    set(next);
    if (merged.clash.length)
      warn((old) => ({
        names: [...new Set([...(old?.names || []), ...merged.clash])],
        who: doc.updated_by_name,
        theirs: doc,
      }));
    return merged.clash;
  }
  // Being deleted here, so the news of it is no surprise.
  const dropping = useRef("");
  const reload = useCallback(async () => {
    const at = now.current;
    if (!at?.doc || at.doc.id === dropping.current) return;
    const id = at.doc.id,
      mine = turn.current;
    try {
      const doc: Meeting = await request("meetings/" + id);
      if (mine === turn.current) accept(doc);
    } catch (e) {
      if (mine !== turn.current || !(e instanceof Failure)) return;
      if (e.status === 403 || (e.status === 404 && !unsaved.current)) {
        turn.current++;
        dropDraft(me);
        set(undefined);
        say({ text: "회의록이 삭제되었거나 볼 권한이 없습니다.", bad: true });
      } else if (e.status === 404) {
        // Only the text typed here is left; it can still be saved as new.
        const text = now.current!;
        set({ ...text, doc: null });
        say({
          text: "회의록이 삭제되었습니다. 저장하면 새 회의록으로 만듭니다.",
          bad: true,
        });
      }
    }
  }, []);
  useEffect(() => {
    // Linked cards change on the task board too.
    window.addEventListener("lm-meetings", reload);
    window.addEventListener("lm-tasks", reload);
    return () => {
      window.removeEventListener("lm-meetings", reload);
      window.removeEventListener("lm-tasks", reload);
    };
  }, [reload]);
  const again = useRef(() => {});
  again.current = () => {
    void list.load();
    void channels.load();
    void reload();
  };
  useEffect(() => listen(() => again.current()), []);

  // ---- people --------------------------------------------------------------
  const cid = open?.scope === "channel" ? open.channel_id : "";
  const [members, know] = useState<{ cid: string; people: Person[] }>();
  useEffect(() => {
    if (!cid) return;
    let stale = false;
    request("channels/" + cid + "/members")
      .then((people: Profile[]) => !stale && know({ cid, people }))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [cid, channels.items]);
  const mySelf = open?.doc?.attendees.find((u) => u.id === me)?.display_name || "나";
  const people: Person[] = cid
    ? members?.cid === cid
      ? members.people
      : []
    : [{ id: me, display_name: mySelf }];
  // Someone who left the room is still named in what was written before.
  const nameOf = (id: string) =>
    (people.find((p) => p.id === id) || open?.doc?.attendees.find((p) => p.id === id))
      ?.display_name || "알 수 없는 사용자";

  // ---- storing -------------------------------------------------------------
  const edit = (patch: Partial<Fields>) =>
    set((o) => o && { ...o, mine: { ...o.mine, ...patch } });

  // Resolves to the saved meeting, or to nothing after telling why not.
  async function save(): Promise<Meeting | undefined> {
    const at = now.current;
    if (!at || busy) return;
    let mine = tidy(at.mine);
    const wrong =
      at.scope === "channel" && !at.channel_id ? "채널을 선택하세요." : problem(mine);
    if (wrong) return void say({ text: wrong, bad: true });
    wait("save");
    say(undefined);
    try {
      let gone = 0;
      if (people.length) {
        // The server takes current members only.
        const here = (id: string) => people.some((p) => p.id === id);
        const left = new Set(
          [...mine.attendees, ...mine.decisions.map((d) => d.owner_id)].filter(
            (id) => id && !here(id),
          ),
        );
        gone = left.size;
        if (gone)
          mine = {
            ...mine,
            attendees: mine.attendees.filter(here),
            decisions: mine.decisions.map((d) =>
              d.owner_id && !here(d.owner_id) ? { ...d, owner_id: "" } : d,
            ),
          };
      }
      let doc: Meeting;
      if (!at.doc)
        doc = await request("meetings", "POST", {
          scope: at.scope,
          ...(at.scope === "channel" ? { channel_id: at.channel_id } : {}),
          ...mine,
        });
      else {
        // Read once more, so that a save never runs over newer text unseen.
        const fresh: Meeting = await request("meetings/" + at.doc.id);
        const merged = rebase(at.base, mine, fieldsOf(fresh));
        if (merged.clash.length && !clash) {
          accept(fresh);
          return;
        }
        const patch = changes(fieldsOf(fresh), merged.fields);
        doc = Object.keys(patch).length
          ? await request("meetings/" + at.doc.id, "PATCH", patch)
          : fresh;
      }
      turn.current++;
      const saved = fieldsOf(doc);
      // What was typed while the answer was on its way stays unsaved.
      const typed = now.current!;
      const next: Open = {
        doc,
        scope: doc.scope,
        channel_id: doc.channel_id || "",
        base: saved,
        mine:
          typed.mine === at.mine ? saved : rebase(at.mine, typed.mine, saved).fields,
      };
      now.current = next;
      set(next);
      warn(undefined);
      dropDraft(me);
      window.dispatchEvent(new Event("lm-meetings"));
      say({
        text: gone
          ? `저장했습니다. 채널에 없는 ${gone}명은 참석자와 담당자에서 뺐습니다.`
          : "저장했습니다.",
      });
      return doc;
    } catch (e) {
      say({ text: message(e), bad: true });
    } finally {
      wait("");
    }
  }
  const saved = async () =>
    unsaved.current || !now.current?.doc ? save() : now.current.doc;
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "s") return;
    if (!shown || !open || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    if (!offline && (dirty || !open.doc)) void save();
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  const lost = () =>
    say({
      text: "기본 창을 찾을 수 없습니다. 기본 창을 연 뒤 다시 누르세요.",
      bad: true,
    });
  const toMain = (nav: MainNav) => askMain(nav, lost);

  // ---- follow-up work ------------------------------------------------------
  // True when it worked.
  async function act(id: string, run: () => Promise<Note | void>) {
    wait(id);
    say(undefined);
    try {
      const done = await run();
      if (done) say(done);
      await reload();
      void list.load();
      return true;
    } catch (e) {
      say({ text: message(e), bad: true });
      return false;
    } finally {
      wait("");
    }
  }
  const board: [string, () => void] = [
    "업무 보드 열기",
    () => toMain({ kind: "tasks" }),
  ];
  const register = (a: MeetingAction) =>
    act(a.id, async () => {
      const r: { created: boolean } = await request(
        "meetings/" + a.meeting_id + "/actions/" + a.id + "/push-task",
        "POST",
        {},
      );
      window.dispatchEvent(new Event("lm-tasks"));
      return {
        text: r.created
          ? `‘${a.title}’ 업무를 업무 보드에 등록했습니다.`
          : `‘${a.title}’ 업무는 이미 등록되어 있습니다.`,
        action: board,
      };
    });

  // ---- out of here ---------------------------------------------------------
  async function exportWord() {
    const doc = await saved();
    if (!doc) return;
    const ctl = new AbortController();
    stop.current = ctl;
    wait("export");
    say(undefined);
    step({ text: "문서를 만드는 중…" });
    const fallback =
      "회의록_" +
      (doc.title.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").slice(0, 80) || "회의") +
      ".docx";
    try {
      const name = await serverFile({
        path: "meetings/" + doc.id + "/export?format=docx",
        native: async (key) => {
          if (!desktop!.ExportMeeting)
            throw Error("앱을 업데이트한 뒤 사용할 수 있습니다.");
          return desktop!.ExportMeeting(doc.id, fallback, key);
        },
        fallback,
        signal: ctl.signal,
        progress: step,
      });
      if (name) say({ text: `‘${name}’ 파일로 저장했습니다.` });
    } catch (e) {
      say(
        ctl.signal.aborted
          ? { text: "저장을 취소했습니다." }
          : { text: message(e), bad: true },
      );
    } finally {
      step(undefined);
      wait("");
    }
  }
  async function send(doc: Meeting, to: string, id: string) {
    const r: { post_id: string; channel_id: string } = await request(
      "meetings/" + doc.id + "/share",
      "POST",
      { channel_id: to, client_request_id: id },
    );
    say({
      text: "채팅에 회의 요약을 공유했습니다.",
      action: [
        "메시지 보기",
        () =>
          toMain({
            kind: "post",
            ref: { channel_id: r.channel_id, post_id: r.post_id, root_id: null },
          }),
      ],
    });
  }
  async function toChat() {
    const doc = await saved();
    if (!doc) return;
    if (doc.scope === "personal") return share(true);
    const id = crypto.randomUUID();
    ask({
      title: "채팅 공유",
      detail: `‘${doc.channel_name}’ 채널에 제목, 날짜, 상태와 후속 업무 수를 메시지로 올립니다.`,
      accept: "공유",
      safe: true,
      action: () => void act("share", () => send(doc, doc.channel_id!, id)),
    });
  }
  function remove() {
    const doc = open!.doc!;
    ask({
      title: "회의록 삭제",
      detail: `‘${doc.title}’ 회의록과 후속 업무 목록을 삭제합니다. 업무 보드에 등록한 할 일은 남습니다.`,
      accept: "삭제",
      action: () =>
        void (async () => {
          wait("remove");
          dropping.current = doc.id;
          try {
            await request("meetings/" + doc.id, "DELETE");
            turn.current++;
            dropDraft(me);
            set(undefined);
            warn(undefined);
            say({ text: "회의록을 삭제했습니다." });
            window.dispatchEvent(new Event("lm-meetings"));
          } catch (e) {
            dropping.current = "";
            say({ text: message(e), bad: true });
          } finally {
            wait("");
          }
        })(),
    });
  }

  const sheet = useRef<HTMLDivElement>(null);
  const paper = useRef({ title: "", meta: "", shown });
  paper.current = {
    title: open?.mine.title || "회의록",
    meta: open
      ? [
          open.mine.meeting_date,
          timeText(open.mine),
          open.scope === "channel"
            ? "채널 " + (rooms.find((c) => c.id === cid)?.name || open.doc?.channel_name || "")
            : "개인",
          statuses[open.mine.status],
        ]
          .filter(Boolean)
          .join("  |  ")
      : "",
    shown,
  };
  useEffect(
    () =>
      printable(() => ({
        ...paper.current,
        body: paper.current.shown ? sheet.current : null,
      })),
    [],
  );

  // ---- the list ------------------------------------------------------------
  const key = plain(query);
  const today = todayText();
  const found = (list.items || []).filter(
    (m) =>
      (!where || (where === "personal" ? m.scope === "personal" : m.channel_id === where)) &&
      (!status || m.status === status) &&
      (!key || plain([m.title, m.channel_name, m.creator_name].join("\n")).includes(key)),
  );
  const early = (a: MeetingSummary, b: MeetingSummary) =>
    (a.meeting_date + a.start_time).localeCompare(b.meeting_date + b.start_time);
  const coming = (m: MeetingSummary) =>
    m.status === "scheduled" && m.meeting_date >= today;
  const groups: [string, MeetingSummary[]][] = [
    ["진행 중", found.filter((m) => m.status === "in_progress").sort(early)],
    ["예정", found.filter(coming).sort(early)],
    [
      "지난 회의",
      found
        .filter((m) => m.status !== "in_progress" && !coming(m))
        .sort((a, b) => early(b, a)),
    ],
  ];

  return (
    <>
      <div className="meetSplit" data-open={!!open || undefined}>
        <aside className="meetRail" aria-label="회의 목록">
          <div className="meetFind">
            <button
              type="button"
              className="solid"
              disabled={offline}
              onClick={() => leave(() => blank())}
            >
              <Plus /> 새 회의
            </button>
            <Combo
              label="범위"
              items={[
                { id: "", name: "전체 회의" },
                { id: "personal", name: "개인 회의" },
                ...rooms.map((c) => ({
                  id: c.id,
                  name: (c.type === "P" ? "비공개 · " : "# ") + c.name,
                })),
              ]}
              value={where}
              onChange={look}
            />
            <RadioChips
              label="상태"
              options={[["", "전체"], ...Object.entries(statuses)]}
              value={status}
              onChange={only}
            />
            <input
              type="search"
              aria-label="회의 검색"
              placeholder="제목 · 채널 · 작성자 검색"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <div className="meetList">
            {list.err && (
              <p role="alert" className="warning">
                {list.err}{" "}
                <button type="button" onClick={() => void list.load()}>
                  다시 시도
                </button>
              </p>
            )}
            {!list.items
              ? !list.err && <p className="hubNone">불러오는 중…</p>
              : !found.length && (
                  <p className="hubNone">
                    {key || status
                      ? "찾는 회의가 없습니다."
                      : where
                        ? "이곳에 등록한 회의가 없습니다."
                        : "등록한 회의가 없습니다."}
                  </p>
                )}
            {groups.map(
              ([name, rows]) =>
                rows.length > 0 && (
                  <Group
                    key={name}
                    name={name}
                    rows={rows}
                    chosen={open?.doc?.id}
                    today={today}
                    rooms={rooms}
                    pick={pick}
                  />
                ),
            )}
          </div>
        </aside>
        {open ? (
          <section className="meetDoc" aria-label="회의록">
            {clash && (
              <div className="warning" role="alert">
                {clash.who}님이 {clash.names.map((n) => fieldNames[n]).join(", ")} 항목을
                함께 고쳤습니다. 저장하면 내가 쓴 내용으로 바뀝니다.{" "}
                <button
                  type="button"
                  onClick={() => {
                    const theirs = fieldsOf(clash.theirs);
                    edit(
                      Object.fromEntries(clash.names.map((n) => [n, theirs[n]])),
                    );
                    warn(undefined);
                  }}
                >
                  상대방 내용으로 바꾸기
                </button>
              </div>
            )}
            <div className="modalBody">
              <Head
                open={open}
                rooms={rooms}
                back={() =>
                  leave(() => {
                    turn.current++;
                    set(undefined);
                    warn(undefined);
                    say(undefined);
                  })
                }
                edit={edit}
                move={(scope, channel_id) =>
                  set({
                    ...open,
                    scope,
                    channel_id,
                    // People of one room mean nothing in another.
                    mine: {
                      ...open.mine,
                      attendees: [me],
                      decisions: open.mine.decisions.map((d) => ({ ...d, owner_id: "" })),
                    },
                  })
                }
              />
              <Attendees
                me={me}
                chosen={open.mine.attendees}
                people={people}
                room={!!cid}
                nameOf={nameOf}
                change={(attendees) => edit({ attendees })}
                owner={(id) => open.mine.decisions.some((d) => d.owner_id === id)}
                refuse={(id) =>
                  say({
                    text: `${nameOf(id)}님은 결정 사항 담당자입니다. 담당자를 먼저 바꾼 뒤 빼 주세요.`,
                    bad: true,
                  })
                }
              />
              <Agenda
                key={"a" + (open.doc?.id || "")}
                items={open.mine.agenda}
                change={(agenda) => edit({ agenda })}
              />
              <Decisions
                items={open.mine.decisions}
                people={people}
                nameOf={nameOf}
                change={(decisions) => edit({ decisions })}
                // The Word file names an owner only from the people present.
                own={(id, owner_id) =>
                  edit({
                    decisions: open.mine.decisions.map((d) =>
                      d.id === id ? { ...d, owner_id } : d,
                    ),
                    ...(owner_id && !open.mine.attendees.includes(owner_id)
                      ? { attendees: [...open.mine.attendees, owner_id] }
                      : {}),
                  })
                }
              />
              <section className="meetPart" aria-labelledby="meet-notes">
                <h3 id="meet-notes">회의 메모</h3>
                <textarea
                  className="meetNotes"
                  aria-labelledby="meet-notes"
                  placeholder="논의 내용을 적으세요."
                  maxLength={32000}
                  value={open.mine.notes}
                  onChange={(e) => edit({ notes: e.target.value })}
                />
              </section>
              <Actions
                key={open.doc?.id || "new"}
                doc={open.doc}
                people={people}
                room={!!cid}
                busy={busy}
                offline={offline}
                act={act}
                register={register}
                openBoard={board[1]}
                ask={ask}
              />
            </div>
            <div className="modalFoot">
              {open.doc && (open.doc.creator_id === me || admin) && (
                <button
                  type="button"
                  className="danger"
                  disabled={offline || !!busy}
                  onClick={remove}
                >
                  <Trash2 /> 삭제
                </button>
              )}
              <small className="footNote">
                {dirty
                  ? "저장하지 않은 변경이 있습니다."
                  : open.doc
                    ? `${open.doc.updated_by_name} · ${new Intl.DateTimeFormat("ko-KR", {
                        month: "long",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      }).format(open.doc.updated_at)} 저장`
                    : "아직 저장하지 않은 회의록입니다."}
              </small>
              <button
                type="button"
                disabled={offline || !!busy}
                onClick={() => void toChat()}
              >
                <Send /> 채팅 공유
              </button>
              <button type="button" disabled={!!busy} onClick={() => window.print()}>
                <Printer /> 인쇄 / PDF
              </button>
              <button
                type="button"
                disabled={offline || !!busy}
                onClick={() => void exportWord()}
              >
                <Download /> DOCX 저장
              </button>
              <button
                type="button"
                className="solid"
                title="저장 (Ctrl+S)"
                disabled={offline || !!busy || (!!open.doc && !dirty)}
                onClick={() => void save()}
              >
                {busy === "save" ? "저장하는 중…" : "저장"}
              </button>
            </div>
            <div hidden>
              <Sheet ref={sheet} open={open} nameOf={nameOf} />
            </div>
          </section>
        ) : (
          <section className="meetDoc meetEmpty" aria-label="회의록">
            <div className="emptyState">
              <NotebookPen aria-hidden="true" />
              <p>
                왼쪽에서 회의를 선택하거나 새 회의를 만드세요.
                <br />
                안건, 결정 사항, 후속 업무를 한곳에 남깁니다.
              </p>
              <button
                type="button"
                className="outline"
                disabled={offline}
                onClick={() => blank()}
              >
                <Plus /> 새 회의
              </button>
            </div>
          </section>
        )}
      </div>
      {progress ? (
        <div className="hubNote" role="status">
          <span>{progress.text}</span>
          {progress.percent !== undefined && <Meter value={progress.percent} />}
          <button type="button" onClick={() => stop.current?.abort()}>
            취소
          </button>
        </div>
      ) : (
        note && (
          <div
            className="hubNote"
            role={note.bad ? "alert" : "status"}
            data-bad={note.bad || undefined}
          >
            <span>{note.text}</span>
            {note.action && (
              <button type="button" onClick={note.action[1]}>
                {note.action[0]}
              </button>
            )}
            <button type="button" onClick={() => say(undefined)}>
              닫기
            </button>
          </div>
        )
      )}
      {sharing && open?.doc && (
        <ShareDialog
          title={open.doc.title}
          rooms={joined}
          close={() => share(false)}
          send={(to, id) => send(open.doc!, to, id)}
        />
      )}
      {dialog}
    </>
  );
}

// ---- the list --------------------------------------------------------------

function Group({
  name,
  rows,
  chosen,
  today,
  rooms,
  pick,
}: {
  name: string;
  rows: MeetingSummary[];
  chosen?: string;
  today: string;
  rooms: Channel[];
  pick: (id: string) => void;
}) {
  const [all, showAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <section aria-label={name}>
      <h4>
        {name} <span>{rows.length}</span>
      </h4>
      {shown.map((m) => (
        <button
          type="button"
          key={m.id}
          className="meetRow"
          aria-current={chosen === m.id || undefined}
          onClick={() => pick(m.id)}
        >
          <b>{m.title}</b>
          <span>
            {m.meeting_date === today && <em>오늘</em>}
            {m.meeting_date === today ? "" : dayText(m.meeting_date) + " "}
            {timeText(m)}
          </span>
          <small>
            {m.scope === "channel" ? (
              rooms.find((c) => c.id === m.channel_id)?.type === "P" ? (
                <LockKeyhole aria-label="비공개" />
              ) : (
                <Hash aria-hidden="true" />
              )
            ) : (
              <UserRound aria-hidden="true" />
            )}
            {m.scope === "channel" ? m.channel_name : "개인"}
            {m.agenda_count > 0 && " · 안건 " + m.agenda_count}
            {m.decision_count > 0 && " · 결정 " + m.decision_count}
            {m.action_count > 0 && " · 업무 " + m.action_count}
          </small>
        </button>
      ))}
      {rows.length > shown.length && (
        <button type="button" className="outline" onClick={() => showAll(true)}>
          {rows.length - shown.length}개 더 보기
        </button>
      )}
    </section>
  );
}

// ---- the parts of one meeting ----------------------------------------------

function Head({
  open,
  rooms,
  back,
  edit,
  move,
}: {
  open: Open;
  rooms: Channel[];
  back: () => void;
  edit: (patch: Partial<Fields>) => void;
  move: (scope: Open["scope"], channel: string) => void;
}) {
  const { doc, mine } = open;
  const room = rooms.find((c) => c.id === open.channel_id);
  return (
    <div className="meetHead">
      <div className="meetTitle">
        <button type="button" className="meetBack" aria-label="목록으로" title="목록으로" onClick={back}>
          <ChevronLeft />
        </button>
        <input
          key={doc?.id || "new"}
          autoFocus={!doc && !mine.title}
          aria-label="회의 제목"
          placeholder="회의 제목"
          maxLength={200}
          value={mine.title}
          onChange={(e) => edit({ title: e.target.value })}
        />
        <Stopwatch />
      </div>
      <div className="meetWhen">
        {doc ? (
          <p className="meetRoom">
            {doc.scope === "personal" ? (
              <UserRound aria-hidden="true" />
            ) : room?.type === "P" ? (
              <LockKeyhole aria-label="비공개" />
            ) : (
              <Hash aria-hidden="true" />
            )}
            {doc.scope === "personal" ? "개인 회의 (나만 보기)" : doc.channel_name}
          </p>
        ) : (
          <>
            <Segments
              label="공개 범위"
              choices={{ personal: "개인", channel: "채널" }}
              value={open.scope}
              onChange={(v) =>
                v !== open.scope &&
                move(v as Open["scope"], v === "channel" ? rooms[0]?.id || "" : "")
              }
            />
            {open.scope === "channel" && (
              <Combo
                label="채널"
                items={rooms.map((c) => ({
                  id: c.id,
                  name: (c.type === "P" ? "비공개 · " : "# ") + c.name,
                }))}
                value={open.channel_id}
                onChange={(id) => id !== open.channel_id && move("channel", id)}
                empty="참여 중인 채널이 없습니다."
              />
            )}
          </>
        )}
        <label>
          날짜
          <input
            type="date"
            min="1970-01-01"
            max="2100-12-31"
            value={mine.meeting_date}
            onChange={(e) => edit({ meeting_date: e.target.value })}
          />
        </label>
        <label>
          시작
          <input
            type="time"
            value={mine.start_time}
            onChange={(e) => edit({ start_time: e.target.value })}
          />
        </label>
        <label>
          종료
          <input
            type="time"
            value={mine.end_time}
            onChange={(e) => edit({ end_time: e.target.value })}
          />
        </label>
        <Segments
          label="상태"
          choices={statuses}
          value={mine.status}
          onChange={(v) => edit({ status: v as Fields["status"] })}
        />
      </div>
    </div>
  );
}

// A watch for the room, kept in this window only.
function Stopwatch() {
  const [from, run] = useState(0),
    [kept, keep] = useState(0),
    [, tick] = useState(0);
  useEffect(() => {
    if (!from) return;
    // Wakes right after the next full second, so that none is skipped.
    let timer = 0;
    const next = () => {
      tick((n) => n + 1);
      timer = window.setTimeout(next, 1005 - ((kept + Date.now() - from) % 1000));
    };
    next();
    return () => clearTimeout(timer);
  }, [from]);
  const spent = kept + (from ? Date.now() - from : 0);
  return (
    <div className="meetWatch" role="group" aria-label="회의 타이머">
      <span role="timer">{stopwatch(spent)}</span>
      {from ? (
        <button
          type="button"
          onClick={() => {
            keep(spent);
            run(0);
          }}
        >
          <Pause /> 일시정지
        </button>
      ) : (
        <button type="button" onClick={() => run(Date.now())}>
          <Play /> 시작
        </button>
      )}
      <button
        type="button"
        aria-label="초기화"
        title="초기화"
        disabled={!spent}
        onClick={() => {
          run(0);
          keep(0);
        }}
      >
        <RotateCcw />
      </button>
    </div>
  );
}

function Attendees({
  me,
  chosen,
  people,
  room,
  nameOf,
  change,
  owner,
  refuse,
}: {
  me: string;
  chosen: string[];
  people: Person[];
  room: boolean;
  nameOf: (id: string) => string;
  change: (ids: string[]) => void;
  owner: (id: string) => boolean;
  refuse: (id: string) => void;
}) {
  const others = people.filter((p) => !chosen.includes(p.id));
  return (
    <section className="meetPart" aria-labelledby="meet-people">
      <h3 id="meet-people">
        참석자 <span>{chosen.length}</span>
      </h3>
      <div className="meetPeople">
        {chosen.map((id) => (
          <span className="meetPerson" key={id}>
            {nameOf(id)}
            {id === me && nameOf(id) !== "나" && " (나)"}
            <button
              type="button"
              aria-label={nameOf(id) + " 빼기"}
              title="빼기"
              onClick={() =>
                owner(id) ? refuse(id) : change(chosen.filter((x) => x !== id))
              }
            >
              <X />
            </button>
          </span>
        ))}
        {!chosen.length && <small>참석자가 없습니다.</small>}
        {others.length > 0 &&
          (room ? (
            <>
              <Combo
                label="참석자 추가"
                items={[
                  { id: "", name: "참석자 추가" },
                  ...others.map((p) => ({ id: p.id, name: p.display_name })),
                ]}
                value=""
                onChange={(id) => id && change([...chosen, id])}
              />
              {others.length > 1 && chosen.length + others.length <= 100 && (
                <button
                  type="button"
                  className="outline"
                  onClick={() => change([...chosen, ...others.map((p) => p.id)])}
                >
                  모두 추가
                </button>
              )}
            </>
          ) : (
            <button type="button" className="outline" onClick={() => change([me])}>
              <Plus /> 나 추가
            </button>
          ))}
      </div>
    </section>
  );
}

// One line that adds an item on Enter and is ready for the next one.
function Adder({
  label,
  max,
  add,
  full,
}: {
  label: string;
  max: number;
  add: (text: string) => void;
  full: boolean;
}) {
  const [text, type] = useState("");
  function put() {
    if (!text.trim()) return;
    add(text.trim());
    type("");
  }
  return (
    <div className="meetAdd">
      <input
        aria-label={label}
        placeholder={full ? "100개까지 등록할 수 있습니다." : label}
        maxLength={max}
        disabled={full}
        value={text}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          put();
        }}
      />
      <button type="button" className="outline" disabled={full || !text.trim()} onClick={put}>
        <Plus /> 추가
      </button>
    </div>
  );
}

function Agenda({
  items,
  change,
}: {
  items: Fields["agenda"];
  change: (items: Fields["agenda"]) => void;
}) {
  // Notes that are empty stay folded until asked for.
  const [noting, unfold] = useState<string[]>([]);
  const put = (id: string, patch: Partial<Fields["agenda"][number]>) =>
    change(items.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  return (
    <section className="meetPart" aria-labelledby="meet-agenda">
      <h3 id="meet-agenda">
        안건{" "}
        <span>
          {items.length > 0 && items.filter((a) => a.done).length + " / " + items.length}
        </span>
      </h3>
      <ol className="meetItems">
        {items.map((a, i) => (
          <li key={a.id} data-done={a.done || undefined}>
            <input
              type="checkbox"
              aria-label={`안건 ${i + 1} 완료`}
              checked={a.done}
              onChange={(e) => put(a.id, { done: e.target.checked })}
            />
            <div>
              <input
                aria-label={`안건 ${i + 1}`}
                maxLength={200}
                value={a.title}
                onChange={(e) => put(a.id, { title: e.target.value })}
              />
              {(a.notes || noting.includes(a.id)) && (
                <textarea
                  rows={2}
                  aria-label={`안건 ${i + 1} 메모`}
                  placeholder="안건 메모"
                  maxLength={2000}
                  autoFocus={noting.includes(a.id)}
                  value={a.notes}
                  onChange={(e) => {
                    // Kept unfolded while it is being emptied.
                    if (!noting.includes(a.id)) unfold([...noting, a.id]);
                    put(a.id, { notes: e.target.value });
                  }}
                />
              )}
            </div>
            <button
              type="button"
              className="hubIcon"
              aria-label={`안건 ${i + 1} 메모 쓰기`}
              title="메모"
              aria-expanded={!!a.notes || noting.includes(a.id)}
              disabled={!!a.notes}
              onClick={() =>
                unfold(
                  noting.includes(a.id)
                    ? noting.filter((x) => x !== a.id)
                    : [...noting, a.id],
                )
              }
            >
              <StickyNote />
            </button>
            <button
              type="button"
              className="hubIcon"
              aria-label={`안건 ${i + 1} 삭제`}
              title="삭제"
              onClick={() => change(items.filter((x) => x.id !== a.id))}
            >
              <Trash2 />
            </button>
          </li>
        ))}
      </ol>
      <Adder
        label="안건 추가"
        max={200}
        full={items.length >= 100}
        add={(title) =>
          change([...items, { id: crypto.randomUUID(), title, done: false, notes: "" }])
        }
      />
    </section>
  );
}

function Decisions({
  items,
  people,
  nameOf,
  change,
  own,
}: {
  items: Fields["decisions"];
  people: Person[];
  nameOf: (id: string) => string;
  change: (items: Fields["decisions"]) => void;
  own: (id: string, owner: string) => void;
}) {
  return (
    <section className="meetPart" aria-labelledby="meet-decisions">
      <h3 id="meet-decisions">
        결정 사항 <span>{items.length > 0 && items.length}</span>
      </h3>
      <ol className="meetItems">
        {items.map((d, i) => (
          <li key={d.id}>
            <CircleCheck aria-hidden="true" />
            <div>
              <textarea
                rows={1}
                aria-label={`결정 사항 ${i + 1}`}
                maxLength={500}
                value={d.text}
                onChange={(e) =>
                  change(items.map((x) => (x.id === d.id ? { ...x, text: e.target.value } : x)))
                }
              />
            </div>
            <Combo
              label={`결정 사항 ${i + 1} 담당자`}
              items={[
                { id: "", name: "담당자 없음" },
                ...(d.owner_id && !people.some((p) => p.id === d.owner_id)
                  ? [{ id: d.owner_id, name: nameOf(d.owner_id) }]
                  : []),
                ...people.map((p) => ({ id: p.id, name: p.display_name })),
              ]}
              value={d.owner_id}
              onChange={(owner) => own(d.id, owner)}
            />
            <button
              type="button"
              className="hubIcon"
              aria-label={`결정 사항 ${i + 1} 삭제`}
              title="삭제"
              onClick={() => change(items.filter((x) => x.id !== d.id))}
            >
              <Trash2 />
            </button>
          </li>
        ))}
      </ol>
      <Adder
        label="결정 사항 추가"
        max={500}
        full={items.length >= 100}
        add={(text) =>
          change([...items, { id: crypto.randomUUID(), text, owner_id: "" }])
        }
      />
    </section>
  );
}

// ---- follow-up work --------------------------------------------------------

type ActionFields = Pick<MeetingAction, "title" | "due_date" | "priority"> & {
  assignee_id: string;
};
function ActionForm({
  action,
  people,
  room,
  disabled,
  submit,
  cancel,
}: {
  action?: MeetingAction;
  people: Person[];
  room: boolean;
  disabled: boolean;
  submit: (f: ActionFields) => Promise<boolean>;
  cancel?: () => void;
}) {
  const empty = { title: "", assignee_id: "", due_date: "", priority: "normal" } as const;
  const [f, put] = useState<ActionFields>(
    action
      ? {
          title: action.title,
          assignee_id: action.assignee_id || "",
          due_date: action.due_date,
          priority: action.priority,
        }
      : empty,
  );
  const title = useRef<HTMLInputElement>(null),
    box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (action) box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  async function go() {
    const text = f.title.trim();
    if (!text || disabled) return;
    if ((await submit({ ...f, title: text })) && !action) {
      // The next one is often for the same day, but for someone else.
      put({ ...empty, due_date: f.due_date });
      title.current?.focus();
    }
  }
  return (
    <div
      ref={box}
      className="meetAction"
      role="group"
      aria-label={action ? "후속 업무 수정" : "후속 업무 추가"}
      onKeyDown={(e) => {
        if (e.key === "Escape" && cancel && !e.defaultPrevented) cancel();
      }}
    >
      <input
        ref={title}
        autoFocus={!!action}
        aria-label="후속 업무 제목"
        placeholder="후속 업무 추가"
        maxLength={200}
        value={f.title}
        onChange={(e) => put({ ...f, title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          void go();
        }}
      />
      {room && (
        <Combo
          label="담당자"
          items={[
            { id: "", name: "담당자 없음" },
            ...(action?.assignee_id && !people.some((p) => p.id === action.assignee_id)
              ? [{ id: action.assignee_id, name: action.assignee_name || "알 수 없는 사용자" }]
              : []),
            ...people.map((p) => ({ id: p.id, name: p.display_name })),
          ]}
          value={f.assignee_id}
          onChange={(assignee_id) => put({ ...f, assignee_id })}
        />
      )}
      <input
        type="date"
        aria-label="기한"
        title="기한"
        min="1970-01-01"
        max="2100-12-31"
        value={f.due_date}
        onChange={(e) => put({ ...f, due_date: e.target.value })}
      />
      <Segments
        label="우선순위"
        choices={priorities}
        value={f.priority}
        onChange={(v) => put({ ...f, priority: v as ActionFields["priority"] })}
      />
      <span>
        {cancel && (
          <button type="button" onClick={cancel}>
            취소
          </button>
        )}
        <button
          type="button"
          className="outline"
          disabled={disabled || !f.title.trim()}
          onClick={() => void go()}
        >
          {action ? (
            <>
              <Check /> 수정
            </>
          ) : (
            <>
              <Plus /> 추가
            </>
          )}
        </button>
      </span>
      {action?.task_id && (
        <small>이미 등록한 업무 보드의 할 일은 바뀌지 않습니다.</small>
      )}
    </div>
  );
}

function Actions({
  doc,
  people,
  room,
  busy,
  offline,
  act,
  register,
  openBoard,
  ask,
}: {
  doc: Meeting | null;
  people: Person[];
  room: boolean;
  busy: string;
  offline: boolean;
  act: (id: string, run: () => Promise<Note | void>) => Promise<boolean>;
  register: (a: MeetingAction) => Promise<boolean>;
  openBoard: () => void;
  ask: ReturnType<typeof useConfirm>["ask"];
}) {
  const [editing, edit] = useState("");
  const path = "meetings/" + doc?.id + "/actions";
  const body = (f: ActionFields) => {
    const { assignee_id, ...rest } = f;
    return room ? f : rest;
  };
  return (
    <section className="meetPart" aria-labelledby="meet-actions">
      <h3 id="meet-actions">
        후속 업무 <span>{!!doc?.actions.length && doc.actions.length}</span>
      </h3>
      {!doc ? (
        <p className="hubNone">회의록을 저장하면 후속 업무를 추가할 수 있습니다.</p>
      ) : (
        <>
          <ul className="meetItems">
            {doc.actions.map((a) =>
              editing === a.id ? (
                <li key={a.id}>
                  <ActionForm
                    action={a}
                    people={people}
                    room={room}
                    disabled={offline || !!busy}
                    cancel={() => edit("")}
                    submit={async (f) => {
                      // An assignee who left is only sent when changed.
                      const { assignee_id, ...rest } = f;
                      const ok = await act(a.id, () =>
                        request(
                          path + "/" + a.id,
                          "PATCH",
                          assignee_id === (a.assignee_id || "") ? rest : body(f),
                        ).then(() => {}),
                      );
                      if (ok) edit("");
                      return ok;
                    }}
                  />
                </li>
              ) : (
                <li key={a.id} className="meetTask">
                  <div>
                    <b>{a.title}</b>
                    <small>
                      {room && (a.assignee_name || "담당자 없음") + " · "}
                      {a.due_date ? dayText(a.due_date) + "까지" : "기한 없음"}
                      {a.priority !== "normal" && " · 우선순위 " + priorities[a.priority]}
                    </small>
                  </div>
                  {a.task_id ? (
                    <button
                      type="button"
                      className="meetLinked"
                      title={`업무 보드 열기${a.task_title && a.task_title !== a.title ? " · " + a.task_title : ""}`}
                      onClick={openBoard}
                    >
                      <Check /> 등록됨 · {taskStates[a.task_status || "todo"]}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="outline"
                      disabled={offline || !!busy}
                      onClick={() => void register(a)}
                    >
                      <ListTodo /> 업무 보드 등록
                    </button>
                  )}
                  <button
                    type="button"
                    className="hubIcon"
                    aria-label={a.title + " 수정"}
                    title="수정"
                    disabled={offline || !!busy}
                    onClick={() => edit(a.id)}
                  >
                    <Pencil />
                  </button>
                  <button
                    type="button"
                    className="hubIcon"
                    aria-label={a.title + " 삭제"}
                    title="삭제"
                    disabled={offline || !!busy}
                    onClick={() =>
                      ask({
                        title: "후속 업무 삭제",
                        detail: a.task_id
                          ? `‘${a.title}’ 항목을 회의록에서 삭제합니다. 업무 보드에 등록한 할 일은 남습니다.`
                          : `‘${a.title}’ 항목을 삭제합니다.`,
                        accept: "삭제",
                        action: () =>
                          void act(a.id, () =>
                            request(path + "/" + a.id, "DELETE").then(() => {}),
                          ),
                      })
                    }
                  >
                    <Trash2 />
                  </button>
                </li>
              ),
            )}
          </ul>
          {doc.actions.length < 100 && (
            <ActionForm
              people={people}
              room={room}
              disabled={offline || !!busy}
              submit={(f) =>
                act("add", () => request(path, "POST", body(f)).then(() => {}))
              }
            />
          )}
        </>
      )}
    </section>
  );
}

// ---- sharing and paper -----------------------------------------------------

function ShareDialog({
  title,
  rooms,
  close,
  send,
}: {
  title: string;
  rooms: Channel[];
  close: () => void;
  send: (to: string, id: string) => Promise<void>;
}) {
  const [to, pick] = useState(""),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  // The same id for a repeated press, so that one message is posted at most.
  const id = useRef(crypto.randomUUID());
  async function go() {
    wait(true);
    fail("");
    try {
      await send(to, id.current);
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal
      label="채팅 공유"
      className="panel chatExtra"
      close={close}
      title="채팅 공유"
      foot={
        <>
          {err && (
            <small role="alert" className="footNote refused">
              {err}
            </small>
          )}
          <button type="button" data-dismiss disabled={busy}>
            취소
          </button>
          <button
            type="button"
            className="solid"
            disabled={!to || busy}
            onClick={() => void go()}
          >
            <Send /> 공유
          </button>
        </>
      }
    >
      <p>
        ‘{title}’ 회의의 제목, 날짜, 상태와 후속 업무 수를 보냅니다. 회의록 내용은
        나만 볼 수 있습니다.
      </p>
      <RoomTargets
        rooms={rooms}
        chosen={to}
        pick={(room) => {
          if (busy) return;
          pick(room);
          id.current = crypto.randomUUID();
        }}
      />
    </Modal>
  );
}

// What is printed: the same order as the Word file, without the controls.
const Sheet = ({
  ref,
  open,
  nameOf,
}: {
  ref: React.Ref<HTMLDivElement>;
  open: Open;
  nameOf: (id: string) => string;
}) => {
  const { mine, doc } = open;
  return (
    <div ref={ref} className="wikiText meetSheet">
      {mine.attendees.length > 0 && (
        <>
          <h3>참석자</h3>
          <p>{mine.attendees.map(nameOf).join(", ")}</p>
        </>
      )}
      {mine.agenda.length > 0 && (
        <>
          <h3>안건</h3>
          <ol>
            {mine.agenda.map((a) => (
              <li key={a.id}>
                {a.title}
                {a.done && " (완료)"}
                {a.notes && <p>{a.notes}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
      {mine.decisions.length > 0 && (
        <>
          <h3>결정 사항</h3>
          <ol>
            {mine.decisions.map((d) => (
              <li key={d.id}>
                {d.text}
                {d.owner_id && " (담당: " + nameOf(d.owner_id) + ")"}
              </li>
            ))}
          </ol>
        </>
      )}
      {mine.notes.trim() && (
        <>
          <h3>회의 메모</h3>
          <p>{mine.notes}</p>
        </>
      )}
      {!!doc?.actions.length && (
        <>
          <h3>후속 업무</h3>
          <table>
            <thead>
              <tr>
                {["업무", "담당자", "기한", "우선순위", "등록 상태"].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {doc.actions.map((a) => (
                <tr key={a.id}>
                  <td>{a.title}</td>
                  <td>{a.assignee_name}</td>
                  <td>{a.due_date}</td>
                  <td>{priorities[a.priority]}</td>
                  <td>{a.task_status ? taskStates[a.task_status] : "미등록"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
};
