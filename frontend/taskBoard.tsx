import React, { useCallback, useEffect, useState } from "react";
import { CalendarDays, Link2, Pencil, Plus, Trash2, User } from "lucide-react";
import { Modal, Segments, useConfirm } from "./ui";
import {
  request,
  type Channel,
  type Profile,
  type Task,
} from "./transport";
import type { PostRef } from "./chatExtras";

// Personal and channel task board (3-column kanban). Calendar shows the due
// dates read-only; every change is made here.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const columns: [Task["status"], string][] = [
  ["todo", "대기"],
  ["doing", "진행"],
  ["done", "완료"],
];
const priorities: Record<string, string> = {
  low: "낮음",
  normal: "보통",
  high: "높음",
};
const statuses: Record<string, string> = {
  todo: "대기",
  doing: "진행",
  done: "완료",
};

export type TaskDraft = {
  title?: string;
  source_post_id?: string;
  channel_id?: string;
};

export function TaskEditor({
  task,
  draft,
  channels,
  me,
  scope: given,
  close,
  done,
}: {
  task?: Task;
  draft?: TaskDraft;
  channels: Channel[];
  me: string;
  // Board scope this was opened from: "personal", or a channel id.
  scope?: string;
  close: () => void;
  done: (t: Task) => void;
}) {
  const rooms = channels.filter((c) => c.joined_seq !== null && c.type !== "D");
  const wanted =
    task?.channel_id ||
    draft?.channel_id ||
    (given && given !== "personal" && given !== "mine" ? given : "");
  const start = rooms.some((c) => c.id === wanted) ? wanted : "";
  const [cid, setCid] = useState(start);
  const [title, setTitle] = useState(task?.title ?? draft?.title ?? ""),
    [description, setDescription] = useState(task?.description ?? ""),
    [status, setStatus] = useState<string>(task?.status ?? "todo"),
    [priority, setPriority] = useState<string>(task?.priority ?? "normal"),
    [due, setDue] = useState(task?.due_date ?? ""),
    [assignee, setAssignee] = useState(task?.assignee_id ?? ""),
    [members, setMembers] = useState<Profile[]>([]),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  useEffect(() => {
    setMembers([]);
    if (!cid) return setAssignee("");
    let stale = false;
    request("channels/" + cid + "/members")
      .then((m: Profile[]) => !stale && setMembers(m))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [cid]);
  async function save() {
    if (!title.trim()) return fail("제목을 입력하세요.");
    wait(true);
    fail("");
    try {
      const result: Task = task
        ? await request("tasks/" + task.id, "PATCH", {
            title: title.trim(),
            description,
            status,
            priority,
            due_date: due,
            ...(task.scope === "channel" ? { assignee_id: assignee } : {}),
          })
        : await request("tasks", "POST", {
            scope: cid ? "channel" : "personal",
            ...(cid ? { channel_id: cid } : {}),
            ...(draft?.source_post_id
              ? { source_post_id: draft.source_post_id }
              : {}),
            ...(cid && assignee ? { assignee_id: assignee } : {}),
            title: title.trim(),
            ...(description ? { description } : {}),
            status,
            priority,
            ...(due ? { due_date: due } : {}),
          });
      window.dispatchEvent(new Event("lm-tasks"));
      done(result);
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal
      label={task ? "할 일 수정" : "할 일 추가"}
      className="panel chatExtra"
      close={close}
    >
      <h3>{task ? "할 일 수정" : "할 일 추가"}</h3>
      {!task && (
        <div className="chipList" role="radiogroup" aria-label="등록할 곳">
          <button
            type="button"
            role="radio"
            aria-checked={cid === ""}
            onClick={() => setCid("")}
          >
            개인 할 일
          </button>
          {rooms.map((c) => (
            <button
              type="button"
              role="radio"
              aria-checked={cid === c.id}
              key={c.id}
              onClick={() => setCid(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
      <label>
        제목
        <input
          data-focus
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        설명
        <textarea
          rows={3}
          maxLength={4000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <Segments
        label="상태"
        choices={statuses}
        value={status}
        onChange={setStatus}
      />
      <Segments
        label="우선순위"
        choices={priorities}
        value={priority}
        onChange={setPriority}
      />
      <div className="whenFields">
        <label>
          마감일
          <input
            type="date"
            aria-label="마감일"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
        {(task ? task.scope === "channel" : !!cid) && (
          <div className="chipList" role="radiogroup" aria-label="담당자">
            <button
              type="button"
              role="radio"
              aria-checked={assignee === ""}
              onClick={() => setAssignee("")}
            >
              담당자 없음
            </button>
            {members.map((m) => (
              <button
                type="button"
                role="radio"
                aria-checked={assignee === m.id}
                key={m.id}
                onClick={() => setAssignee(m.id)}
              >
                {m.display_name}
                {m.id === me ? " (나)" : ""}
              </button>
            ))}
          </div>
        )}
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div>
        <button type="button" data-dismiss onClick={close}>
          취소
        </button>
        <button className="solid" disabled={busy} onClick={() => void save()}>
          {task ? "저장" : "추가"}
        </button>
      </div>
    </Modal>
  );
}

export function TaskBoard({
  me,
  admin,
  channels,
  active,
  close,
  goto,
}: {
  me: string;
  admin: boolean;
  channels: Channel[];
  // The room open behind the board, used as the first scope.
  active?: Channel;
  close: () => void;
  goto: (r: PostRef) => void;
}) {
  const rooms = channels.filter((c) => c.joined_seq !== null && c.type !== "D");
  const [scope, setScope] = useState("mine");
  const [tasks, set] = useState<Task[] | null>(null),
    [err, fail] = useState(""),
    [busy, wait] = useState(""),
    [editor, setEditor] = useState<{ task?: Task }>();
  const { ask, dialog } = useConfirm();
  const path =
    scope === "mine"
      ? "tasks?mine=1"
      : scope === "personal"
        ? "tasks?scope=personal"
        : "tasks?scope=channel&channel_id=" + scope;
  const load = useCallback(async () => {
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
    window.addEventListener("lm-tasks", load);
    return () => window.removeEventListener("lm-tasks", load);
  }, [load]);
  async function run(id: string, job: () => Promise<unknown>) {
    wait(id);
    fail("");
    try {
      await job();
    } catch (e) {
      fail(message(e));
    } finally {
      await load();
      window.dispatchEvent(new Event("lm-tasks"));
      wait("");
    }
  }
  const choices: [string, string][] = [
    ["mine", "내 할 일"],
    ["personal", "개인 할 일"],
    ...rooms.map((c): [string, string] => [c.id, c.name]),
  ];
  const can = (t: Task) =>
    t.scope === "personal" ? t.creator_id === me : true;
  const canDelete = (t: Task) =>
    t.scope === "personal" ? t.creator_id === me : t.creator_id === me || admin;
  return (
    <Modal label="업무 보드" className="panel chatExtra taskBoard" close={close}>
      <h3>업무 보드</h3>
      <div className="chipList" role="radiogroup" aria-label="보드 범위">
        {choices.map(([id, name]) => (
          <button
            type="button"
            role="radio"
            aria-checked={scope === id}
            key={id}
            onClick={() => setScope(id)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="noticeBar">
        <small>{tasks ? tasks.length + "건" : ""}</small>
        <button type="button" onClick={() => setEditor({})}>
          <Plus />할 일 추가
        </button>
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div className="kanban">
        {columns.map(([status, name]) => {
          const cards = (tasks || []).filter((t) => t.status === status);
          return (
            <section key={status} aria-label={name}>
              <h4>
                {name} <small>{cards.length}</small>
              </h4>
              {cards.map((t) => (
                <article
                  key={t.id}
                  className="taskCard"
                  data-priority={t.priority}
                >
                  <strong>{t.title}</strong>
                  {t.description && <p>{t.description}</p>}
                  <div className="taskMeta">
                    {t.priority !== "normal" && (
                      <em>{priorities[t.priority]}</em>
                    )}
                    {t.due_date && (
                      <span>
                        <CalendarDays aria-hidden="true" />
                        {t.due_date}
                      </span>
                    )}
                    {t.assignee_name && (
                      <span>
                        <User aria-hidden="true" />
                        {t.assignee_name}
                      </span>
                    )}
                    {t.scope === "channel" && scope === "mine" && (
                      <span># {t.channel_name}</span>
                    )}
                  </div>
                  <div className="taskMove" role="group" aria-label="상태 이동">
                    {columns.map(([v, label]) => (
                      <button
                        type="button"
                        key={v}
                        aria-pressed={t.status === v}
                        disabled={busy === t.id || !can(t)}
                        onClick={() =>
                          t.status !== v &&
                          void run(t.id, () =>
                            request("tasks/" + t.id, "PATCH", { status: v }),
                          )
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="taskActions">
                    {t.source_post_id && t.source_channel_id && (
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          goto({
                            channel_id: t.source_channel_id!,
                            post_id: t.source_post_id!,
                            root_id: t.source_root_id,
                          });
                        }}
                      >
                        <Link2 />
                        원본 메시지로 이동
                      </button>
                    )}
                    {can(t) && (
                      <button
                        type="button"
                        aria-label="할 일 수정"
                        onClick={() => setEditor({ task: t })}
                      >
                        <Pencil />
                      </button>
                    )}
                    {canDelete(t) && (
                      <button
                        type="button"
                        aria-label="할 일 삭제"
                        className="danger"
                        onClick={() =>
                          ask({
                            title: "할 일 삭제",
                            detail: "'" + t.title + "' 항목을 삭제할까요?",
                            action: () =>
                              run(t.id, () => request("tasks/" + t.id, "DELETE")),
                          })
                        }
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                </article>
              ))}
              {tasks && !cards.length && <p className="emptyState">비어 있음</p>}
            </section>
          );
        })}
      </div>
      <div>
        <button type="button" data-dismiss data-focus onClick={close}>
          닫기
        </button>
      </div>
      {editor && (
        <TaskEditor
          task={editor.task}
          channels={channels}
          me={me}
          scope={scope === "mine" ? active?.id : scope}
          close={() => setEditor(undefined)}
          done={() => {
            setEditor(undefined);
            void load();
          }}
        />
      )}
      {dialog}
    </Modal>
  );
}
