import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Camera,
  Check,
  ChevronLeft,
  ClipboardCheck,
  Download,
  Hash,
  LockKeyhole,
  Minus,
  Paperclip,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import {
  desktop,
  Failure,
  request,
  type Channel,
  type FileMeta,
  type Profile,
  type RunbookRun,
  type RunbookRunSummary,
  type RunbookStep,
  type RunbookTemplate,
  type RunbookTemplateSummary,
} from "./transport";
import { useServerList } from "./chatExtras";
import { Combo } from "./combo";
import { splitFences } from "./codeHighlight";
import { CodeBlock, NoteText } from "./codeView";
import { Attachment, Preview, previewUrl, useAttachments, Viewer } from "./extras";
import {
  message,
  NoteBar,
  ShareDialog,
  useWordFile,
  type Note,
} from "./hubParts";
import { askMain, type HubNav, type MainNav } from "./popup";
import {
  awaiting,
  blocked,
  changes,
  MAX_FILES,
  MAX_STEPS,
  move,
  problem,
  rebase,
  templateFields,
  tidy,
  type TemplateFields,
} from "./runbookLogic";
import { ScreenCapture } from "./screenCapture";
import { Modal, RadioChips, Segments, useConfirm } from "./ui";
import { Uploads } from "./uploads";
import { printable } from "./wikiPrint";
// The split, its list and the parts of a document look like the meeting page.
import "./meetings.css";
import "./runbooks.css";

// The third page of the work hub. A template is edited and saved like a
// document; a run is a frozen copy of its steps, where every press is stored
// at once because several people may be working through it together.

const runStates = { in_progress: "진행 중", completed: "완료", aborted: "중단" };
const stepStates = { pending: "대기", done: "완료", skipped: "건너뜀" };
const categories = ["배포", "월마감", "장애 대응", "점검"];
const stampFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const stamp = (ms: number) => stampFormat.format(ms);
const plain = (s: string) => s.trim().normalize().toLowerCase();
const gone = "삭제되었거나 볼 권한이 없습니다.";
const denied = (e: unknown) =>
  e instanceof Failure && (e.status === 403 || e.status === 404);
const SHOWN = 40;

type Mode = "runs" | "templates";
type Ask = ReturnType<typeof useConfirm>["ask"];
type Say = (note?: Note) => void;

// A template that was typed and not saved yet, kept in this browser profile
// like a wiki draft: one per account, gone with the next save.
const draftKey = (me: string) => "runbookDraft:" + me;
type Draft = {
  id: string;
  scope: "personal" | "channel";
  channel_id: string;
  base: TemplateFields;
  mine: TemplateFields;
};
function readDraft(me: string): Draft | undefined {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(me)) || "null");
    if (typeof d?.mine?.title === "string" && Array.isArray(d.mine.steps)) return d;
  } catch {}
}
function dropDraft(me: string) {
  try {
    localStorage.removeItem(draftKey(me));
  } catch {}
}

function RoomName({
  scope,
  name,
  type,
}: {
  scope: string;
  name: string;
  type?: string;
}) {
  return scope === "personal" ? (
    <>
      <UserRound aria-hidden="true" />
      개인
    </>
  ) : (
    <>
      {type === "P" ? <LockKeyhole aria-label="비공개" /> : <Hash aria-hidden="true" />}
      {name}
    </>
  );
}

// What is open on the right. The key stays when a new template gets its id, so
// that saving does not replace the page being typed into.
type Open = { kind: "template" | "run"; id: string; key: number; draft?: Draft };

export function Runbooks({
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
  const runs = useServerList<RunbookRunSummary>("runbook-runs", "lm-runbooks"),
    templates = useServerList<RunbookTemplateSummary>(
      "runbook-templates",
      "lm-runbooks",
    ),
    channels = useServerList<Channel>("channels", "lm-profiles");
  const joined = (channels.items || []).filter((c) => c.joined_seq !== null),
    rooms = joined.filter((c) => c.type !== "D");
  const [mode, turn] = useState<Mode>("runs"),
    // "" everything, "personal", or a channel id.
    [where, look] = useState(""),
    // A state of a run, or "signoff" for those waiting for an approval.
    [status, only] = useState(""),
    [query, search] = useState("");
  const [open, set] = useState<Open>(),
    [note, say] = useState<Note>(),
    [starting, ready] = useState(false);
  const word = useWordFile(say);
  const { ask, dialog } = useConfirm();
  const next = useRef(0);
  // Set by the template editor while it holds text that was not saved.
  const unsaved = useRef(false);

  function show(kind: Open["kind"], id: string, draft?: Draft) {
    unsaved.current = false;
    say(undefined);
    set({ kind, id, key: ++next.current, draft });
  }
  const shut = () => {
    unsaved.current = false;
    set(undefined);
  };
  // Runs at once, or after the unsaved edits were given up.
  function leave(go: () => void) {
    if (!unsaved.current) return go();
    ask({
      title: "저장하지 않은 템플릿",
      detail: "저장하지 않은 내용이 있습니다. 버리고 이동할까요?",
      accept: "버리고 이동",
      action: () => {
        dropDraft(me);
        go();
      },
    });
  }
  const pick = (kind: Open["kind"], id: string) => {
    if (open?.kind !== kind || open.id !== id) leave(() => show(kind, id));
  };
  const changed = () => window.dispatchEvent(new Event("lm-runbooks"));

  // Text left behind by a closed window comes back first.
  const [restored, restore] = useState(false);
  useEffect(() => {
    const draft = readDraft(me);
    if (draft) {
      turn("templates");
      show("template", draft.id, draft);
      say({
        text: "저장하지 않은 내용을 이어서 엽니다.",
        action: [
          "버리기",
          () => {
            dropDraft(me);
            if (draft.id) show("template", draft.id);
            else shut();
            say(undefined);
          },
        ],
      });
    }
    restore(true);
  }, []);
  useEffect(() => {
    if (!restored || !target) return;
    only("");
    search("");
    if (target.run_id) {
      const id = target.run_id;
      look("");
      pick("run", id);
      turn("runs");
    } else if (target.channel_id) {
      // From a room's menu: what can be started there.
      look(target.channel_id);
      turn("templates");
      if (!unsaved.current) shut();
    }
  }, [restored, target?.key]);

  const again = useRef(() => {});
  again.current = () => {
    void channels.load();
    changed();
  };
  useEffect(() => listen(() => again.current()), []);

  async function start(template: string, title?: string) {
    const run: RunbookRun = await request("runbook-runs", "POST", {
      template_id: template,
      ...(title ? { title } : {}),
    });
    changed();
    only("");
    search("");
    turn("runs");
    show("run", run.id);
    say({ text: "절차서를 시작했습니다. 템플릿을 고쳐도 이 실행은 바뀌지 않습니다." });
  }
  const toMain = (nav: MainNav) =>
    askMain(nav, () =>
      say({
        text: "기본 창을 찾을 수 없습니다. 기본 창을 연 뒤 다시 누르세요.",
        bad: true,
      }),
    );

  // ---- the list ------------------------------------------------------------
  const key = plain(query);
  const here = (x: { scope: string; channel_id: string | null }) =>
    !where || (where === "personal" ? x.scope === "personal" : x.channel_id === where);
  const hit = (...parts: string[]) => !key || plain(parts.join("\n")).includes(key);
  const foundRuns = (runs.items || []).filter(
    (r) =>
      here(r) &&
      (!status || (status === "signoff" ? r.pending_signoff_count > 0 : r.status === status)) &&
      hit(r.title, r.category, r.channel_name, r.creator_name),
  );
  const foundTemplates = (templates.items || []).filter(
    (t) => here(t) && hit(t.title, t.category, t.description, t.channel_name),
  );
  const source = mode === "runs" ? runs : templates;
  const count = mode === "runs" ? foundRuns.length : foundTemplates.length;
  const type = (id: string | null) => rooms.find((c) => c.id === id)?.type;
  const runRow = (r: RunbookRunSummary) => (
    <button
      type="button"
      key={r.id}
      className="meetRow"
      aria-current={(open?.kind === "run" && open.id === r.id) || undefined}
      onClick={() => pick("run", r.id)}
    >
      <b>{r.title}</b>
      <span>
        {r.pending_signoff_count > 0 && r.status === "in_progress" && <em>승인 대기</em>}
        {r.status === "aborted" && <em>중단</em>}
        완료 {r.done_steps} / {r.total_steps}단계
      </span>
      <small>
        <RoomName scope={r.scope} name={r.channel_name} type={type(r.channel_id)} />
        {" · " + stamp(r.started_at)}
      </small>
    </button>
  );
  const templateRow = (t: RunbookTemplateSummary) => (
    <button
      type="button"
      key={t.id}
      className="meetRow"
      aria-current={(open?.kind === "template" && open.id === t.id) || undefined}
      onClick={() => pick("template", t.id)}
    >
      <b>{t.title}</b>
      <span>
        {t.category && t.category + " · "}
        {t.step_count}단계
      </span>
      <small>
        <RoomName scope={t.scope} name={t.channel_name} type={type(t.channel_id)} />
      </small>
    </button>
  );

  return (
    <>
      <div className="meetSplit" data-open={!!open || undefined}>
        <aside className="meetRail" aria-label="절차서 목록">
          <div className="meetFind">
            <Segments
              label="목록"
              choices={{ runs: "실행 목록", templates: "절차 템플릿" }}
              value={mode}
              onChange={(v) => turn(v as Mode)}
            />
            {mode === "runs" ? (
              <button
                type="button"
                className="solid"
                disabled={offline}
                onClick={() => leave(() => ready(true))}
              >
                <Play /> 새 실행
              </button>
            ) : (
              <button
                type="button"
                className="solid"
                disabled={offline}
                onClick={() => leave(() => show("template", ""))}
              >
                <Plus /> 새 템플릿
              </button>
            )}
            <Combo
              label="범위"
              items={[
                { id: "", name: "전체 절차서" },
                { id: "personal", name: "개인 절차서" },
                ...rooms.map((c) => ({
                  id: c.id,
                  name: (c.type === "P" ? "비공개 · " : "# ") + c.name,
                })),
              ]}
              value={where}
              onChange={look}
            />
            {mode === "runs" && (
              <RadioChips
                label="상태"
                options={[
                  ["", "전체"],
                  ["in_progress", "진행 중"],
                  ["signoff", "승인 대기"],
                  ["completed", "완료"],
                  ["aborted", "중단"],
                ]}
                value={status}
                onChange={only}
              />
            )}
            <input
              type="search"
              aria-label="절차서 검색"
              placeholder="제목 · 분류 · 채널 검색"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <div className="meetList">
            {source.err && (
              <p role="alert" className="warning">
                {source.err}{" "}
                <button type="button" onClick={() => void source.load()}>
                  다시 시도
                </button>
              </p>
            )}
            {!source.items
              ? !source.err && <p className="hubNone">불러오는 중…</p>
              : !count && (
                  <p className="hubNone">
                    {key || (mode === "runs" && status)
                      ? "찾는 절차서가 없습니다."
                      : mode === "runs"
                        ? "실행한 절차서가 없습니다."
                        : where
                          ? "이곳에 등록한 템플릿이 없습니다."
                          : "등록한 템플릿이 없습니다."}
                  </p>
                )}
            {mode === "runs" ? (
              <>
                <Group
                  name="진행 중"
                  rows={foundRuns.filter((r) => r.status === "in_progress")}
                  row={runRow}
                />
                <Group
                  name="끝난 실행"
                  rows={foundRuns.filter((r) => r.status !== "in_progress")}
                  row={runRow}
                />
              </>
            ) : (
              <Group name="템플릿" rows={foundTemplates} row={templateRow} />
            )}
          </div>
        </aside>
        {open?.kind === "template" ? (
          <TemplateEditor
            key={open.key}
            open={open}
            me={me}
            admin={admin}
            offline={offline}
            shown={shown}
            rooms={rooms}
            channel={where !== "personal" ? where : ""}
            unsaved={unsaved}
            say={say}
            ask={ask}
            named={(id) => set((o) => o && { ...o, id })}
            back={() => leave(shut)}
            shut={shut}
            start={start}
          />
        ) : open ? (
          <RunView
            key={open.key}
            id={open.id}
            me={me}
            admin={admin}
            offline={offline}
            shown={shown}
            rooms={rooms}
            joined={joined}
            say={say}
            ask={ask}
            word={word}
            shut={shut}
            toMain={toMain}
          />
        ) : (
          <section className="meetDoc meetEmpty" aria-label="절차서">
            <div className="emptyState">
              <ClipboardCheck aria-hidden="true" />
              <p>
                배포, 월마감, 장애 대응처럼 되풀이하는 일을 템플릿으로 만들고
                <br />
                실행할 때마다 단계별 결과와 증빙을 남깁니다.
              </p>
              <button
                type="button"
                className="outline"
                disabled={offline}
                onClick={() => {
                  turn("templates");
                  show("template", "");
                }}
              >
                <Plus /> 새 템플릿
              </button>
            </div>
          </section>
        )}
      </div>
      <NoteBar
        note={note}
        progress={word.progress}
        cancel={word.cancel}
        clear={() => say(undefined)}
      />
      {starting && (
        <StartDialog
          templates={templates.items || []}
          close={() => ready(false)}
          start={start}
        />
      )}
      {dialog}
    </>
  );
}

function Group<T>({
  name,
  rows,
  row,
}: {
  name: string;
  rows: T[];
  row: (x: T) => React.ReactNode;
}) {
  const [all, showAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SHOWN);
  if (!rows.length) return null;
  return (
    <section aria-label={name}>
      <h4>
        {name} <span>{rows.length}</span>
      </h4>
      {shown.map(row)}
      {rows.length > shown.length && (
        <button type="button" className="outline" onClick={() => showAll(true)}>
          {rows.length - shown.length}개 더 보기
        </button>
      )}
    </section>
  );
}

function StartDialog({
  templates,
  close,
  start,
}: {
  templates: RunbookTemplateSummary[];
  close: () => void;
  start: (id: string, title?: string) => Promise<void>;
}) {
  const [id, pick] = useState(templates.length === 1 ? templates[0].id : ""),
    [title, name] = useState(""),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  const chosen = templates.find((t) => t.id === id);
  async function go() {
    wait(true);
    fail("");
    try {
      await start(id, title.trim());
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal
      label="새 실행"
      className="panel chatExtra"
      close={close}
      title="새 실행"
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
            disabled={!chosen || busy}
            onClick={() => void go()}
          >
            <Play /> 실행 시작
          </button>
        </>
      }
    >
      {templates.length ? (
        <>
          <Combo
            label="템플릿"
            items={templates.map((t) => ({
              id: t.id,
              name: t.title,
              hint:
                (t.scope === "personal" ? "개인" : "# " + t.channel_name) +
                " · " +
                t.step_count +
                "단계",
              find: t.category,
            }))}
            value={id}
            onChange={pick}
          />
          <label>
            실행 제목
            <input
              maxLength={200}
              placeholder={chosen?.title || "비워 두면 템플릿 제목을 씁니다."}
              value={title}
              onChange={(e) => name(e.target.value)}
            />
          </label>
        </>
      ) : (
        <p>실행할 템플릿이 없습니다. 먼저 ‘절차 템플릿’에서 만들어 주세요.</p>
      )}
    </Modal>
  );
}

// ---- templates -------------------------------------------------------------

const blankTemplate: TemplateFields = {
  title: "",
  category: "",
  description: "",
  steps: [],
};
function TemplateEditor({
  open,
  me,
  admin,
  offline,
  shown,
  rooms,
  channel,
  unsaved,
  say,
  ask,
  named,
  back,
  shut,
  start,
}: {
  open: Open;
  me: string;
  admin: boolean;
  offline: boolean;
  shown: boolean;
  rooms: Channel[];
  // The room chosen in the list, where a new template belongs by default.
  channel: string;
  unsaved: React.RefObject<boolean>;
  say: Say;
  ask: Ask;
  named: (id: string) => void;
  back: () => void;
  shut: () => void;
  start: (id: string) => Promise<void>;
}) {
  type State = {
    doc: RunbookTemplate | null;
    scope: "personal" | "channel";
    channel_id: string;
    base: TemplateFields;
    mine: TemplateFields;
  };
  const [at, set] = useState<State | undefined>(() => {
      if (open.id) return;
      if (open.draft) return { ...open.draft, doc: null };
      const room = rooms.some((c) => c.id === channel) ? channel : "";
      return {
        doc: null,
        scope: room ? "channel" : "personal",
        channel_id: room,
        base: blankTemplate,
        mine: blankTemplate,
      };
    }),
    [busy, wait] = useState(""),
    [clash, warn] = useState("");
  const now = useRef(at);
  now.current = at;
  const dirty = !!at && Object.keys(changes(at.base, at.mine)).length > 0;
  unsaved.current = dirty;
  const live = useRef(true);
  const dropping = useRef(false);
  useEffect(() => () => void (live.current = false), []);

  // Takes a newer version; unsaved edits stay on top of it.
  function accept(doc: RunbookTemplate, from?: Pick<State, "base" | "mine">) {
    const theirs = templateFields(doc);
    const old = from || now.current;
    const merged = old && rebase(old.base, old.mine, theirs);
    const next: State = {
      doc,
      scope: doc.scope,
      channel_id: doc.channel_id || "",
      base: theirs,
      mine: merged ? merged.fields : theirs,
    };
    now.current = next;
    set(next);
    if (merged?.clash.length) warn(doc.updated_by_name);
    return !!merged?.clash.length;
  }
  const load = useCallback(async () => {
    const id = now.current ? now.current.doc?.id : open.id;
    if (!id) return;
    try {
      const doc: RunbookTemplate = await request("runbook-templates/" + id);
      if (!live.current || dropping.current) return;
      accept(doc, now.current ? undefined : open.draft);
    } catch (e) {
      if (!live.current || dropping.current) return;
      const text = now.current;
      if (!denied(e)) {
        if (!text) say({ text: message(e), bad: true });
        return;
      }
      if (text && unsaved.current && (e as Failure).status === 404) {
        // Only the text typed here is left; it can still be saved as new.
        set({ ...text, doc: null, base: blankTemplate });
        named("");
        say({
          text: "템플릿이 삭제되었습니다. 저장하면 새 템플릿으로 만듭니다.",
          bad: true,
        });
      } else {
        dropDraft(me);
        shut();
        say({ text: "템플릿이 " + gone, bad: true });
      }
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener("lm-runbooks", load);
    return () => window.removeEventListener("lm-runbooks", load);
  }, []);

  const keepDraft = useRef(() => {});
  keepDraft.current = () => {
    const s = now.current;
    try {
      if (s && unsaved.current)
        localStorage.setItem(
          draftKey(me),
          JSON.stringify({
            id: s.doc?.id || "",
            scope: s.scope,
            channel_id: s.channel_id,
            base: s.base,
            mine: s.mine,
          }),
        );
      else if (s) dropDraft(me);
    } catch {}
  };
  useEffect(() => {
    const timer = setTimeout(() => keepDraft.current(), 500);
    return () => clearTimeout(timer);
  }, [at]);
  useEffect(() => {
    const flush = () => keepDraft.current();
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  const edit = (patch: Partial<TemplateFields>) =>
    set((s) => s && { ...s, mine: { ...s.mine, ...patch } });

  // Resolves to the saved template, or to nothing after telling why not.
  async function save(): Promise<RunbookTemplate | undefined> {
    const s = now.current;
    if (!s || busy) return;
    const mine = tidy(s.mine);
    const wrong =
      s.scope === "channel" && !s.channel_id ? "채널을 선택하세요." : problem(mine);
    if (wrong) return void say({ text: wrong, bad: true });
    wait("save");
    say(undefined);
    try {
      let doc: RunbookTemplate;
      if (!s.doc)
        doc = await request("runbook-templates", "POST", {
          scope: s.scope,
          ...(s.scope === "channel" ? { channel_id: s.channel_id } : {}),
          ...mine,
        });
      else {
        // Read once more, so that a save never runs over newer text unseen.
        const fresh: RunbookTemplate = await request("runbook-templates/" + s.doc.id);
        const merged = rebase(s.base, mine, templateFields(fresh));
        if (merged.clash.length && !clash) {
          accept(fresh);
          return;
        }
        const patch = changes(templateFields(fresh), merged.fields);
        doc = Object.keys(patch).length
          ? await request("runbook-templates/" + s.doc.id, "PATCH", patch)
          : fresh;
      }
      if (!live.current) return doc;
      const theirs = templateFields(doc);
      // What was typed while the answer was on its way stays unsaved.
      const typed = now.current!;
      const next: State = {
        doc,
        scope: doc.scope,
        channel_id: doc.channel_id || "",
        base: theirs,
        mine: typed.mine === s.mine ? theirs : rebase(s.mine, typed.mine, theirs).fields,
      };
      now.current = next;
      set(next);
      warn("");
      if (typed.mine === s.mine) dropDraft(me);
      named(doc.id);
      window.dispatchEvent(new Event("lm-runbooks"));
      say({ text: "저장했습니다." });
      return doc;
    } catch (e) {
      say({ text: message(e), bad: true });
    } finally {
      wait("");
    }
  }
  async function launch() {
    const doc = dirty || !at?.doc ? await save() : at.doc;
    if (!doc) return;
    wait("start");
    try {
      await start(doc.id);
    } catch (e) {
      say({ text: message(e), bad: true });
      wait("");
    }
  }
  function remove() {
    const doc = at!.doc!;
    ask({
      title: "템플릿 삭제",
      detail: `‘${doc.title}’ 템플릿을 삭제합니다. 이미 시작한 실행과 기록은 남습니다.`,
      accept: "삭제",
      action: () =>
        void (async () => {
          wait("remove");
          dropping.current = true;
          try {
            await request("runbook-templates/" + doc.id, "DELETE");
            dropDraft(me);
            shut();
            say({ text: "템플릿을 삭제했습니다." });
            window.dispatchEvent(new Event("lm-runbooks"));
          } catch (e) {
            dropping.current = false;
            say({ text: message(e), bad: true });
            wait("");
          }
        })(),
    });
  }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "s") return;
    if (!shown || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    if (!offline && (dirty || !at?.doc)) void save();
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  if (!at)
    return (
      <section className="meetDoc meetEmpty" aria-label="템플릿">
        <p className="hubNone">불러오는 중…</p>
      </section>
    );
  const { doc, mine } = at;
  const room = rooms.find((c) => c.id === at.channel_id);
  return (
    <section className="meetDoc" aria-label="템플릿">
      {clash && (
        <div className="warning" role="alert">
          {clash}님이 같은 내용을 함께 고쳤습니다. 저장하면 내가 쓴 내용으로 바뀝니다.{" "}
          <button
            type="button"
            onClick={() => {
              set({ ...at, mine: at.base });
              warn("");
            }}
          >
            상대방 내용으로 바꾸기
          </button>
        </div>
      )}
      <div className="modalBody">
        <div className="meetHead">
          <div className="meetTitle">
            <button
              type="button"
              className="meetBack"
              aria-label="목록으로"
              title="목록으로"
              onClick={back}
            >
              <ChevronLeft />
            </button>
            <input
              autoFocus={!doc && !mine.title}
              aria-label="템플릿 제목"
              placeholder="템플릿 제목"
              maxLength={200}
              value={mine.title}
              onChange={(e) => edit({ title: e.target.value })}
            />
          </div>
          <div className="meetWhen">
            {doc ? (
              <p className="meetRoom">
                <RoomName scope={doc.scope} name={doc.channel_name} type={room?.type} />
                {doc.scope === "personal" && " (나만 보기)"}
              </p>
            ) : (
              <>
                <Segments
                  label="공개 범위"
                  choices={{ personal: "개인", channel: "채널" }}
                  value={at.scope}
                  onChange={(v) =>
                    set({
                      ...at,
                      scope: v as State["scope"],
                      channel_id: v === "channel" ? at.channel_id || rooms[0]?.id || "" : "",
                    })
                  }
                />
                {at.scope === "channel" && (
                  <Combo
                    label="채널"
                    items={rooms.map((c) => ({
                      id: c.id,
                      name: (c.type === "P" ? "비공개 · " : "# ") + c.name,
                    }))}
                    value={at.channel_id}
                    onChange={(channel_id) => set({ ...at, channel_id })}
                    empty="참여 중인 채널이 없습니다."
                  />
                )}
              </>
            )}
            <label className="runCategory">
              분류
              <input
                maxLength={60}
                placeholder="직접 입력"
                value={mine.category}
                onChange={(e) => edit({ category: e.target.value })}
              />
            </label>
            <div className="chipList" role="group" aria-label="자주 쓰는 분류">
              {categories.map((c) => (
                <button
                  type="button"
                  key={c}
                  aria-pressed={mine.category === c}
                  onClick={() => edit({ category: mine.category === c ? "" : c })}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        </div>
        <section className="meetPart" aria-labelledby="run-about">
          <h3 id="run-about">설명</h3>
          <textarea
            className="runAbout"
            aria-labelledby="run-about"
            placeholder="언제, 누가 실행하는 절차인지 적으세요."
            maxLength={4000}
            value={mine.description}
            onChange={(e) => edit({ description: e.target.value })}
          />
        </section>
        <StepEditor steps={mine.steps} change={(steps) => edit({ steps })} />
      </div>
      <div className="modalFoot">
        {doc && (doc.creator_id === me || admin) && (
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
            : doc
              ? `${doc.updated_by_name} · ${stamp(doc.updated_at)} 저장`
              : "아직 저장하지 않은 템플릿입니다."}
        </small>
        <button
          type="button"
          title="저장 (Ctrl+S)"
          disabled={offline || !!busy || (!!doc && !dirty)}
          onClick={() => void save()}
        >
          {busy === "save" ? "저장하는 중…" : "저장"}
        </button>
        <button
          type="button"
          className="solid"
          title={dirty ? "저장한 뒤 시작합니다" : undefined}
          disabled={offline || !!busy}
          onClick={() => void launch()}
        >
          <Play /> 실행 시작
        </button>
      </div>
    </section>
  );
}

function StepEditor({
  steps,
  change,
}: {
  steps: TemplateFields["steps"];
  change: (steps: TemplateFields["steps"]) => void;
}) {
  const [text, type] = useState("");
  const list = useRef<HTMLOListElement>(null);
  // The button that moved a step keeps the focus, wherever the step went.
  const held = useRef("");
  useLayoutEffect(() => {
    if (!held.current) return;
    const [id, way] = held.current.split("|");
    held.current = "";
    const row = [...list.current!.children].find(
      (li) => (li as HTMLElement).dataset.step === id,
    );
    const button = row?.querySelector<HTMLButtonElement>(`[data-way="${way}"]`);
    (button?.disabled
      ? row?.querySelector<HTMLButtonElement>("[data-way]:not(:disabled)")
      : button
    )?.focus();
  }, [steps]);
  const put = (id: string, patch: Partial<TemplateFields["steps"][number]>) =>
    change(steps.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const shift = (i: number, by: -1 | 1) => {
    held.current = steps[i].id + "|" + by;
    change(move(steps, i, by));
  };
  const full = steps.length >= MAX_STEPS;
  function add() {
    if (!text.trim() || full) return;
    change([
      ...steps,
      {
        id: crypto.randomUUID(),
        title: text.trim(),
        guide: "",
        require_evidence: false,
        require_signoff: false,
      },
    ]);
    type("");
  }
  return (
    <section className="meetPart" aria-labelledby="run-steps">
      <h3 id="run-steps">
        단계 <span>{steps.length > 0 && steps.length}</span>
      </h3>
      <ol className="runSteps" ref={list}>
        {steps.map((s, i) => (
          <li key={s.id} data-step={s.id} className="runCard">
            <header>
              <b className="runNumber">{i + 1}</b>
              <input
                aria-label={`단계 ${i + 1} 제목`}
                placeholder="단계 제목"
                maxLength={200}
                value={s.title}
                onChange={(e) => put(s.id, { title: e.target.value })}
              />
              <button
                type="button"
                className="hubIcon"
                data-way="-1"
                aria-label={`단계 ${i + 1} 위로`}
                title="위로"
                disabled={!i}
                onClick={() => shift(i, -1)}
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                className="hubIcon"
                data-way="1"
                aria-label={`단계 ${i + 1} 아래로`}
                title="아래로"
                disabled={i === steps.length - 1}
                onClick={() => shift(i, 1)}
              >
                <ArrowDown />
              </button>
              <button
                type="button"
                className="hubIcon"
                aria-label={`단계 ${i + 1} 삭제`}
                title="삭제"
                onClick={() => change(steps.filter((x) => x.id !== s.id))}
              >
                <Trash2 />
              </button>
            </header>
            <textarea
              rows={2}
              aria-label={`단계 ${i + 1} 안내`}
              placeholder="무엇을 어떻게 확인하는지 적으세요."
              maxLength={4000}
              value={s.guide}
              onChange={(e) => put(s.id, { guide: e.target.value })}
            />
            <div className="runRules">
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.require_evidence}
                  onChange={(e) => put(s.id, { require_evidence: e.target.checked })}
                />
                증빙 필수
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.require_signoff}
                  onChange={(e) => put(s.id, { require_signoff: e.target.checked })}
                />
                승인 필수
              </label>
            </div>
          </li>
        ))}
      </ol>
      <div className="meetAdd">
        <input
          aria-label="단계 추가"
          placeholder={full ? `단계는 ${MAX_STEPS}개까지 추가할 수 있습니다.` : "단계 추가"}
          maxLength={200}
          disabled={full}
          value={text}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className="outline" disabled={full || !text.trim()} onClick={add}>
          <Plus /> 추가
        </button>
      </div>
    </section>
  );
}

// ---- a run -----------------------------------------------------------------

// A field that stores itself: a moment after typing stops, and when it is left.
function AutoText({
  value,
  save,
  locked,
  label,
  max,
  placeholder,
  line,
}: {
  value: string;
  // Resolves to false when the text was refused.
  save: (text: string) => Promise<boolean>;
  locked: boolean;
  label: string;
  max: number;
  placeholder?: string;
  // One line that must not be empty, such as a title.
  line?: boolean;
}) {
  const [text, type] = useState(value),
    [base, settle] = useState(value),
    [failed, fail] = useState(false);
  const now = useRef({ text, base, value, save, locked });
  now.current = { text, base, value, save, locked };
  const sending = useRef(false);
  // Someone else wrote here after this text was begun.
  const clash = text !== base && value !== base && value !== text;
  useEffect(() => {
    if (sending.current) return;
    const { text, base } = now.current;
    if (text === base) type(value);
    if (text === base || value === text) settle(value);
  }, [value]);
  async function commit(force = false) {
    const { text, base, value, save, locked } = now.current;
    if (text === base || sending.current || locked || (line && !text.trim())) return;
    if (!force && value !== base && value !== text) return;
    sending.current = true;
    const ok = await save(text);
    sending.current = false;
    fail(!ok);
    if (ok) settle(text);
  }
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => {
    if (text === base || failed) return;
    const timer = setTimeout(() => void latest.current(), 1000);
    return () => clearTimeout(timer);
  }, [text, base]);
  // The page is left for another run: what was typed is still sent.
  useEffect(() => () => void latest.current(), []);
  const props = {
    "aria-label": label,
    placeholder,
    maxLength: max,
    readOnly: locked,
    value: text,
    onChange: (
      e: React.ChangeEvent<HTMLInputElement> | React.ChangeEvent<HTMLTextAreaElement>,
    ) => {
      fail(false);
      type(e.target.value);
    },
    onBlur: () => {
      if (line && !text.trim()) type(base);
      else void commit();
    },
  };
  return (
    <>
      {line ? <input {...props} /> : <textarea rows={2} {...props} />}
      {clash && (
        <p className="runClash" role="alert">
          다른 사람이 먼저 고쳤습니다: “{value || "(비움)"}”
          <button
            type="button"
            onClick={() => {
              type(value);
              settle(value);
            }}
          >
            상대방 내용으로 바꾸기
          </button>
          <button type="button" onClick={() => void commit(true)}>
            내 내용으로 저장
          </button>
        </p>
      )}
    </>
  );
}

type Word = ReturnType<typeof useWordFile>;
function RunView({
  id,
  me,
  admin,
  offline,
  shown,
  rooms,
  joined,
  say,
  ask,
  word,
  shut,
  toMain,
}: {
  id: string;
  me: string;
  admin: boolean;
  offline: boolean;
  shown: boolean;
  rooms: Channel[];
  joined: Channel[];
  say: Say;
  ask: Ask;
  word: Word;
  shut: () => void;
  toMain: (nav: MainNav) => void;
}) {
  const path = "runbook-runs/" + id;
  const [run, set] = useState<RunbookRun>(),
    [busy, wait] = useState(""),
    [sharing, share] = useState(false),
    [shots, develop] = useState<Record<string, string>>({});
  const live = useRef(true),
    dropping = useRef(false),
    // The window's own bar tells of a lost connection once a run is shown.
    shownRun = useRef(false);
  shownRun.current = !!run;
  useEffect(() => () => void (live.current = false), []);

  // Answers are taken in the order they were asked for, and a list read before
  // a change was stored never undoes it on screen.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const writes = useRef(0);
  const load = useCallback(async () => {
    for (;;) {
      const before = writes.current;
      try {
        const doc: RunbookRun = await request(path);
        if (!live.current || dropping.current) return;
        if (before !== writes.current) {
          await chain.current;
          continue;
        }
        set(doc);
      } catch (e) {
        if (!live.current || dropping.current) return;
        if (denied(e)) {
          shut();
          say({ text: "절차서가 " + gone, bad: true });
        } else if (!shownRun.current) say({ text: message(e), bad: true });
      }
      return;
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener("lm-runbooks", load);
    return () => window.removeEventListener("lm-runbooks", load);
  }, []);
  const write = <T,>(job: () => Promise<T>): Promise<T> => {
    writes.current++;
    const turn = chain.current.then(job, job);
    chain.current = turn.catch(() => {}).then(() => void writes.current++);
    return turn;
  };
  const refresh = () => window.dispatchEvent(new Event("lm-runbooks"));
  async function patchRun(body: object) {
    const doc: RunbookRun = await write(() => request(path, "PATCH", body));
    if (live.current) set(doc);
    refresh();
  }
  // Rejects with the server's reason, which the step shows beside itself.
  async function patchStep(step: string, body: object, signoff = false) {
    const done: RunbookStep = await write(() =>
      signoff
        ? request(path + "/steps/" + step + "/signoff", "POST", body)
        : request(path + "/steps/" + step, "PATCH", body),
    );
    if (live.current)
      set((r) => r && { ...r, steps: r.steps.map((s) => (s.id === step ? done : s)) });
    refresh();
  }

  const cid = run?.channel_id || "";
  const [people, know] = useState<Profile[]>([]);
  useEffect(() => {
    if (!cid) return;
    let stale = false;
    request("channels/" + cid + "/members")
      .then((list: Profile[]) => !stale && know(list))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [cid, rooms.length]);

  const body = useRef<HTMLDivElement>(null);
  async function act(id: string, job: () => Promise<Note | void>) {
    wait(id);
    say(undefined);
    try {
      const note = await job();
      if (note) say(note);
    } catch (e) {
      say({ text: message(e), bad: true });
    } finally {
      if (live.current) wait("");
    }
  }
  function complete() {
    const held = blocked(run!);
    if (held) {
      say({ text: held.text, bad: true });
      body.current
        ?.querySelector(`[data-step="${held.step}"]`)
        ?.scrollIntoView({ block: "nearest" });
      return;
    }
    void act("state", async () => {
      await patchRun({ status: "completed" });
      return { text: "절차서를 완료했습니다." };
    });
  }
  const abort = () =>
    ask({
      title: "절차서 중단",
      detail: "진행을 멈추고 중단으로 표시합니다. 나중에 다시 진행할 수 있습니다.",
      accept: "중단",
      action: () =>
        void act("state", async () => {
          await patchRun({ status: "aborted" });
          return { text: "절차서를 중단했습니다." };
        }),
    });
  const remove = () =>
    ask({
      title: "실행 기록 삭제",
      detail: `‘${run!.title}’ 실행 기록과 첨부한 증빙을 모두 삭제합니다.`,
      accept: "삭제",
      action: () =>
        void (async () => {
          wait("remove");
          dropping.current = true;
          try {
            await request(path, "DELETE");
            shut();
            say({ text: "실행 기록을 삭제했습니다." });
            refresh();
          } catch (e) {
            dropping.current = false;
            say({ text: message(e), bad: true });
            wait("");
          }
        })(),
    });
  async function send(to: string, request_id: string) {
    const r: { post_id: string; channel_id: string } = await request(
      path + "/share",
      "POST",
      { channel_id: to, client_request_id: request_id },
    );
    say({
      text: "채팅에 진행 요약을 공유했습니다.",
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
  function toChat() {
    if (run!.scope === "personal") return share(true);
    const request_id = crypto.randomUUID();
    ask({
      title: "채팅 공유",
      detail: `‘${run!.channel_name}’ 채널에 제목, 상태, 완료 단계와 승인 수를 메시지로 올립니다.`,
      accept: "공유",
      safe: true,
      action: () => void act("share", () => send(cid, request_id)),
    });
  }

  // ---- paper ---------------------------------------------------------------
  const sheet = useRef<HTMLDivElement>(null);
  const paper = useRef({ title: "", meta: "", shown });
  const room = rooms.find((c) => c.id === cid);
  const done = run?.steps.filter((s) => s.status === "done").length || 0,
    skipped = run?.steps.filter((s) => s.status === "skipped").length || 0;
  paper.current = {
    title: run?.title || "절차서",
    meta: run
      ? [
          run.scope === "channel" ? "채널 " + run.channel_name : "개인",
          run.category,
          runStates[run.status],
          `완료 ${done} / ${run.steps.length}단계`,
          `${run.creator_name} · ${stamp(run.started_at)} 시작`,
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
  // The pictures are fetched first: a page that is being printed waits for none.
  async function print() {
    wait("print");
    const files = run!.steps.flatMap((s) => s.files).filter((f) => f.has_thumb);
    const found: Record<string, string> = {};
    await Promise.all(
      files.map(async (f) => {
        try {
          const img = new Image();
          img.src = desktop ? await previewUrl(f.id) : "/api/v1/files/" + f.id + "/preview";
          await img.decode();
          found[f.id] = img.src;
        } catch {}
      }),
    );
    if (!live.current) return;
    develop(found);
    wait("");
    setTimeout(() => window.print(), 50);
  }

  if (!run)
    return (
      <section className="meetDoc meetEmpty" aria-label="절차서">
        <p className="hubNone">불러오는 중…</p>
      </section>
    );
  const running = run.status === "in_progress";
  return (
    <section className="meetDoc" aria-label="절차서">
      <div className="modalBody" ref={body}>
        <div className="meetHead">
          <div className="meetTitle">
            <button
              type="button"
              className="meetBack"
              aria-label="목록으로"
              title="목록으로"
              onClick={shut}
            >
              <ChevronLeft />
            </button>
            <AutoText
              line
              label="실행 제목"
              max={200}
              value={run.title}
              locked={offline || !running}
              save={(title) =>
                patchRun({ title }).then(
                  () => true,
                  (e) => {
                    say({ text: message(e), bad: true });
                    return false;
                  },
                )
              }
            />
            <span className="runState" data-state={run.status}>
              {runStates[run.status]}
            </span>
          </div>
          <p className="meetRoom runFacts">
            <span>
              <RoomName scope={run.scope} name={run.channel_name} type={room?.type} />
            </span>
            {run.category && <em>{run.category}</em>}
            <span>
              {run.creator_name} · {stamp(run.started_at)} 시작
              {run.completed_at > 0 && ` · ${stamp(run.completed_at)} 완료`}
            </span>
          </p>
          <div className="runProgress">
            <span>
              완료 <b>{done}</b> / {run.steps.length}단계
              {skipped > 0 && ` · 건너뜀 ${skipped}`}
              {run.steps.some(awaiting) && ` · 승인 대기 ${run.steps.filter(awaiting).length}`}
            </span>
            <i aria-hidden="true">
              <i style={{ width: ((done + skipped) * 100) / run.steps.length + "%" }} />
            </i>
          </div>
        </div>
        <section className="meetPart" aria-labelledby="run-summary">
          <h3 id="run-summary">실행 메모</h3>
          <AutoText
            label="실행 메모"
            max={4000}
            placeholder="이번 실행의 대상, 버전, 특이 사항을 적으세요."
            value={run.summary_note}
            locked={offline || !running}
            save={(summary_note) =>
              patchRun({ summary_note }).then(
                () => true,
                (e) => {
                  say({ text: message(e), bad: true });
                  return false;
                },
              )
            }
          />
        </section>
        <ol className="runSteps" aria-label="단계">
          {run.steps.map((s, i) => (
            <StepCard
              key={s.id}
              step={s}
              number={i + 1}
              me={me}
              people={run.scope === "channel" ? people : undefined}
              offline={offline}
              running={running}
              shown={shown}
              patch={(b, signoff) => patchStep(s.id, b, signoff)}
              ask={ask}
            />
          ))}
        </ol>
      </div>
      <div className="modalFoot">
        {(run.creator_id === me || admin) && (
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
          {run.updated_by_name} · {stamp(run.updated_at)} 변경
        </small>
        <button type="button" disabled={offline || !!busy} onClick={toChat}>
          <Send /> 채팅 공유
        </button>
        <button type="button" disabled={!!busy} onClick={() => void print()}>
          <Printer /> 인쇄 / PDF
        </button>
        <button
          type="button"
          disabled={offline || !!busy || !!word.progress}
          onClick={() =>
            void word.save({
              path: path + "/export?format=docx",
              prefix: "절차서_",
              title: run.title,
              native:
                desktop?.ExportRunbook &&
                ((name, key) => desktop!.ExportRunbook!(id, name, key)),
            })
          }
        >
          <Download /> DOCX 저장
        </button>
        {running ? (
          <>
            <button type="button" disabled={offline || !!busy} onClick={abort}>
              <Ban /> 중단
            </button>
            <button
              type="button"
              className="solid"
              disabled={offline || !!busy}
              onClick={complete}
            >
              <Check /> 완료 처리
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={offline || !!busy}
            onClick={() =>
              void act("state", async () => {
                await patchRun({ status: "in_progress" });
                return { text: "다시 진행합니다." };
              })
            }
          >
            <RotateCcw /> 다시 진행
          </button>
        )}
      </div>
      <div hidden>
        <Sheet ref={sheet} run={run} shots={shots} />
      </div>
      {sharing && (
        <ShareDialog rooms={joined} close={() => share(false)} send={send}>
          ‘{run.title}’ 절차서의 제목, 상태, 완료 단계와 승인 수를 보냅니다. 단계
          내용과 증빙은 나만 볼 수 있습니다.
        </ShareDialog>
      )}
    </section>
  );
}

function StepCard({
  step: s,
  number,
  me,
  people,
  offline,
  running,
  shown,
  patch,
  ask,
}: {
  step: RunbookStep;
  number: number;
  me: string;
  // Who can be given the step; nobody is asked in a personal run.
  people?: Profile[];
  offline: boolean;
  running: boolean;
  shown: boolean;
  patch: (body: object, signoff?: boolean) => Promise<void>;
  ask: Ask;
}) {
  const [err, fail] = useState(""),
    [busy, wait] = useState(false),
    [capturing, capture] = useState(false);
  // An approval is for what was seen: first it is taken back, then edited.
  const sealed = !!s.signoff_by;
  const fixed = offline || !running || sealed;
  async function act(job: () => Promise<void>) {
    wait(true);
    fail("");
    try {
      await job();
      return true;
    } catch (e) {
      fail(message(e));
      return false;
    } finally {
      wait(false);
    }
  }

  // ---- evidence ------------------------------------------------------------
  const card = useRef<HTMLLIElement>(null),
    input = useRef<HTMLInputElement>(null);
  const [up] = useState(() => new Uploads("", "runbook"));
  useEffect(() => () => void up.dispose(), []);
  const full = s.files.length >= MAX_FILES;
  const att = useAttachments("", fixed || full, "runbook", card, up);
  // However files arrived here (picked, dropped, pasted, captured), they are
  // tied to the step as soon as they are stored.
  const tying = useRef(false);
  useEffect(() => {
    if (att.loading || !att.files.length || tying.current) return;
    tying.current = true;
    const files = att.files;
    void act(() => patch({ add_file_ids: files.map((f) => f.id) })).then((ok) => {
      if (ok) up.clear();
      else for (const f of files) up.remove(f);
      tying.current = false;
    });
  }, [att.loading, att.files]);
  async function captured(files: File[]) {
    const got = await att.add(files);
    if (!got.length) throw Error(up.error.replace(/^Error: /, "") || "첨부하지 못했습니다.");
  }
  const discard = (f: RunbookStep["files"][number]) =>
    ask({
      title: "증빙 삭제",
      detail: `‘${f.name}’ 파일을 이 단계에서 삭제합니다.`,
      accept: "삭제",
      action: () => void act(() => patch({ remove_file_ids: [f.id] })),
    });

  // Code in the result, as it will read once the step is closed.
  const codes = useMemo(
    () => splitFences(s.result_note).filter((p) => p.code),
    [s.result_note],
  );
  return (
    <li
      ref={card}
      className="runCard"
      data-step={s.id}
      data-status={s.status}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (!files.length || fixed || full) return;
        e.preventDefault();
        void att.add(files);
      }}
    >
      <header>
        <b className="runNumber" aria-hidden="true">
          {s.status === "done" ? <Check /> : s.status === "skipped" && <Minus />}
        </b>
        <h4>
          {number}. {s.title}
        </h4>
        {s.require_evidence && <em>증빙 필수</em>}
        {s.require_signoff && <em>승인 필수</em>}
      </header>
      {s.guide && <NoteText className="runGuide" text={s.guide} />}
      <div className="runBar">
        <Segments
          label={`단계 ${number} 상태`}
          choices={stepStates}
          value={s.status}
          disabled={fixed || busy}
          onChange={(status) =>
            status !== s.status && void act(() => patch({ status }))
          }
        />
        {people && (
          <Combo
            label={`단계 ${number} 담당자`}
            items={[
              { id: "", name: "담당자 없음" },
              ...(s.assignee_id && !people.some((p) => p.id === s.assignee_id)
                ? [{ id: s.assignee_id, name: s.assignee_name || "알 수 없는 사용자" }]
                : []),
              ...people.map((p) => ({
                id: p.id,
                name: p.display_name + (p.id === me ? " (나)" : ""),
              })),
            ]}
            value={s.assignee_id || ""}
            disabled={fixed || busy}
            onChange={(assignee_id) =>
              assignee_id !== (s.assignee_id || "") &&
              void act(() => patch({ assignee_id }))
            }
          />
        )}
        {s.status === "done" && (
          <small>
            {s.done_by_name} · {stamp(s.done_at)} 완료
          </small>
        )}
      </div>
      {fixed && codes.length > 0 ? (
        <div role="group" aria-label={`단계 ${number} 결과`}>
          <NoteText className="runGuide" text={s.result_note} />
        </div>
      ) : (!fixed || s.result_note) && (
        <AutoText
          label={`단계 ${number} 결과`}
          max={4000}
          placeholder="결과와 확인한 내용을 적으세요."
          value={s.result_note}
          locked={fixed}
          save={(result_note) =>
            patch({ result_note }).then(
              () => (fail(""), true),
              (e) => {
                fail(message(e));
                return false;
              },
            )
          }
        />
      )}
      {!fixed && codes.map((c, i) => <CodeBlock key={i} text={c.text} tag={c.lang} />)}
      <Evidence files={s.files} remove={fixed || busy ? undefined : discard} />
      {att.progress}
      {!fixed && (
        <div className="runTools">
          <button
            type="button"
            className="outline"
            disabled={full || att.loading}
            title={full ? `증빙은 단계당 ${MAX_FILES}개까지 첨부할 수 있습니다.` : undefined}
            onClick={() => (desktop ? void att.add() : input.current?.click())}
          >
            <Paperclip /> 파일 첨부
          </button>
          <input
            ref={input}
            hidden
            type="file"
            multiple
            aria-label={`단계 ${number} 증빙 파일`}
            onChange={(e) => {
              void att.add(Array.from(e.target.files || []));
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="outline"
            disabled={full || att.loading}
            onClick={() => capture(true)}
          >
            <Camera /> 화면 캡처 증빙
          </button>
          {s.files.length > 0 && (
            <small>
              증빙 {s.files.length} / {MAX_FILES}
            </small>
          )}
        </div>
      )}
      {s.require_signoff && s.status === "done" && (
        <div className="runSign" data-signed={sealed || undefined}>
          <ShieldCheck aria-hidden="true" />
          {sealed ? (
            <>
              <span>
                승인됨 · {s.signoff_by_name} · {stamp(s.signoff_at)}
              </span>
              {running && (
                <button
                  key="undo"
                  type="button"
                  disabled={offline || busy}
                  title="결과나 증빙을 고치려면 승인을 먼저 취소하세요"
                  onClick={() => void act(() => patch({ approve: false }, true))}
                >
                  승인 취소
                </button>
              )}
            </>
          ) : (
            <>
              <span>결과와 증빙을 확인한 뒤 승인하세요.</span>
              {running && (
                <button
                  key="sign"
                  type="button"
                  className="solid"
                  disabled={offline || busy || att.loading}
                  onClick={() => void act(() => patch({ approve: true }, true))}
                >
                  승인하기
                </button>
              )}
            </>
          )}
        </div>
      )}
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      {capturing && shown && (
        <ScreenCapture
          action="증빙으로 첨부"
          close={() => capture(false)}
          add={captured}
        />
      )}
    </li>
  );
}

function Evidence({
  files,
  remove,
}: {
  files: RunbookStep["files"];
  remove?: (f: RunbookStep["files"][number]) => void;
}) {
  const [at, view] = useState(-1);
  const meta = (f: RunbookStep["files"][number]): FileMeta => ({
    id: f.id,
    name: f.name,
    size: f.size,
    preview: f.has_thumb,
  });
  const images = files.filter((f) => f.has_thumb),
    others = files.filter((f) => !f.has_thumb);
  const cross = (f: RunbookStep["files"][number]) =>
    remove && (
      <button
        type="button"
        className="runDrop"
        aria-label={f.name + " 삭제"}
        title="증빙 삭제"
        onClick={() => remove(f)}
      >
        <X />
      </button>
    );
  if (!files.length) return null;
  return (
    <div className="runEvidence">
      {images.map((f, i) => (
        <div key={f.id} className="runShot">
          <button
            type="button"
            className="thumb"
            aria-label={f.name + " 크게 보기"}
            title={f.name}
            onClick={() => view(i)}
          >
            <Preview file={meta(f)} />
          </button>
          {cross(f)}
        </div>
      ))}
      {others.map((f) => (
        <div key={f.id} className="runFile">
          <Attachment file={meta(f)} />
          {cross(f)}
        </div>
      ))}
      {images[at] && (
        <Viewer
          key={images.map((f) => f.id).join()}
          files={images.map(meta)}
          start={at}
          close={() => view(-1)}
        />
      )}
    </div>
  );
}

// What is printed: the same order as the Word file, without the controls.
const Sheet = ({
  ref,
  run,
  shots,
}: {
  ref: React.Ref<HTMLDivElement>;
  run: RunbookRun;
  // Previews that were fetched for this printing, by file.
  shots: Record<string, string>;
}) => (
  <div ref={ref} className="wikiText meetSheet runSheet">
    {run.summary_note && <p>{run.summary_note}</p>}
    {run.steps.map((s, i) => (
      <section key={s.id}>
        <h3>
          {i + 1}. {s.title} · {stepStates[s.status]}
        </h3>
        {s.guide && <NoteText className="runGuide" text={s.guide} />}
        <p>
          담당: {s.assignee_name || "미지정"}
          {s.status === "done" && ` · 완료: ${s.done_by_name} (${stamp(s.done_at)})`}
          {s.require_signoff &&
            ` · 승인: ${s.signoff_by ? `${s.signoff_by_name} (${stamp(s.signoff_at)})` : "미승인"}`}
        </p>
        {s.result_note && <NoteText className="runGuide" lead="결과: " text={s.result_note} />}
        {s.files.map((f) =>
          shots[f.id] ? (
            <figure key={f.id}>
              <img src={shots[f.id]} alt={f.name} />
              <figcaption>{f.name}</figcaption>
            </figure>
          ) : (
            <p key={f.id}>첨부: {f.name}</p>
          ),
        )}
      </section>
    ))}
  </div>
);
