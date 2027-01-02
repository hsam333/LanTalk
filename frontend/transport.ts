export type FileMeta = {
  deleted?: boolean;
  id: string;
  name: string;
  size: number;
  preview: boolean | number;
  width?: number;
  height?: number;
};
export type Selection = { Key: string; Name: string };
export type NativePrefs = { Close: string; Startup: boolean; Warning: string };
// The one version of this build; versions.test.mjs holds the other three to it.
export const APP_VERSION = "0.45.0.0";
let serverVersion = "";
export const serverVersionSeen = () => serverVersion;
export function noteServerVersion(v: unknown) {
  if (typeof v !== "string" || !v || v === serverVersion) return;
  serverVersion = v;
  window.dispatchEvent(new Event("lm-version"));
}
// Positive when a is newer. Anything but four plain numbers counts as equal.
export function compareVersions(a: string, b: string) {
  const parse = (v: string) =>
    /^\d+\.\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : undefined;
  const x = parse(a),
    y = parse(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}
export type UpdateInfo = {
  Available: boolean;
  Needed: boolean;
  CanApply: boolean;
  BlockedReason: string;
  CurrentVersion: string;
  Version: string;
  Arch: string;
  Filename: string;
  Size: number;
  SHA256: string;
};
type Native = {
  CheckClientUpdate: () => Promise<UpdateInfo>;
  ApplyClientUpdate: (key: string) => Promise<void>;
  DownloadClientUpdateManual: (key: string) => Promise<string>;
  Avatar: (id: string, size: string, v: number) => Promise<string>;
  UploadAvatar: (data: string) => Promise<void>;
  OpenChannelWindow: (id: string, title: string) => Promise<void>;
  ConfirmQuit?: () => Promise<void>;
  ActiveTransfers?: () => Promise<number>;
  Preferences: () => Promise<NativePrefs>;
  SetPreferences: (mode: string, start: boolean) => Promise<void>;
  PopoutMode: () => Promise<string>;
  OpenWikiWindow: () => Promise<void>;
  OpenCalendarWindow: () => Promise<void>;
  OpenToolboxWindow?: () => Promise<void>;
  OpenWhiteboardWindow?: () => Promise<void>;
  OpenDiagramWindow?: () => Promise<void>;
  OpenWorkhubWindow?: () => Promise<void>;
  OpenReconcileWindow?: () => Promise<void>;
  UploadWikiFile: (key: string) => Promise<string>;
  UploadMemoFile: (key: string) => Promise<string>;
  UploadRunbookFile?: (key: string) => Promise<string>;
  CaptureScreen?: (
    hideWindow: boolean,
  ) => Promise<{ data_url: string; width: number; height: number }>;
  NotifySchedule: () => Promise<void>;
  UploadScheduleFile: (
    scope: string,
    cid: string,
    key: string,
  ) => Promise<string>;
  Notify: () => Promise<void>;
  NotifyChannel: (channelID: string) => Promise<void>;
  MinimizeToTray: () => Promise<boolean>;
  Activity: () => Promise<any[]>;
  PickFiles: () => Promise<Selection[]>;
  UploadFile: (cid: string, key: string) => Promise<string>;
  Progress: (id: string) => Promise<number>;
  CancelTransfer: (id: string) => Promise<void>;
  ExportWiki: (
    page: string,
    format: string,
    tree: boolean,
    name: string,
    key: string,
  ) => Promise<string>;
  ExportMeeting?: (id: string, name: string, key: string) => Promise<string>;
  ExportRunbook?: (id: string, name: string, key: string) => Promise<string>;
  ExportChat: (
    cid: string,
    format: string,
    fromMs: number,
    toMs: number,
    name: string,
    key: string,
  ) => Promise<string>;
  BeginLocalSave: (
    name: string,
    label: string,
    pattern: string,
  ) => Promise<string>;
  WriteLocalSaveChunk: (id: string, data: string) => Promise<void>;
  FinishLocalSave: (id: string) => Promise<string>;
  CancelLocalSave: (id: string) => Promise<void>;
  BeginFile: (channel: string, name: string) => Promise<string>;
  BeginScopedFile: (
    scope: string,
    channel: string,
    name: string,
  ) => Promise<string>;
  Chunk: (id: string, data: string) => Promise<void>;
  CancelFile: (id: string) => Promise<void>;
  FinishFile: (id: string) => Promise<string>;
  Preview: (id: string) => Promise<string>;
  // The bytes of a small text file as base64.
  PreviewText: (id: string) => Promise<string>;
  WikiOriginalImage: (page: string, id: string) => Promise<string>;
  CancelWikiOriginalImage: () => Promise<void>;
  Download: (
    id: string,
    name: string,
    key: string,
    size: number,
  ) => Promise<void>;
  // Resolves false when the save dialog was dismissed.
  DownloadFile?: (
    id: string,
    name: string,
    key: string,
    size: number,
  ) => Promise<boolean>;
  PickDownloadDir: () => Promise<{ Key: string; Name: string }>;
  PrepareBatchDownloads: (
    dirKey: string,
    items: { FileID: string; Name: string; Size: number }[],
  ) => Promise<
    { Key: string; FileID: string; SavedName: string; Size: number }[]
  >;
  RunPreparedDownload: (key: string) => Promise<void>;
  CancelPreparedDownload: (key: string) => Promise<void>;
  OpenDownloadDir: (dirKey: string) => Promise<void>;
  Chat: (method: string, path: string, body: string) => Promise<string>;
  Generation: () => Promise<number>;
  Watch: () => Promise<void>;
  Request: (path: string, body: string) => Promise<string>;
};
export const desktop = (window as any).go?.main?.Client as Native | undefined;
let token = () => "",
  socket: WebSocket | undefined,
  connection = "",
  sequence = 0,
  revision = 0,
  revoked = false;
export function configure(get: () => string) {
  token = get;
}
export class Failure extends Error {
  constructor(
    public status: number,
    message: string,
    public data: any = undefined,
  ) {
    super(message);
  }
}
export async function request(path: string, method = "GET", input?: unknown) {
  const data = input ? JSON.stringify(input) : "";
  let status: number, body: any;
  if (desktop) {
    const raw = await desktop.Chat(method, path, data);
    const sep = raw.indexOf(":");
    status = Number(raw.slice(0, sep));
    body = JSON.parse(raw.slice(sep + 1));
  } else {
    const res = await fetch("/api/v1/" + path, {
      method,
      headers: { "Content-Type": "application/json", "X-CSRF-Token": token() },
      body: data || undefined,
      // Cleanup of unsent attachments still leaves with a closing page.
      keepalive: method === "DELETE",
      signal: AbortSignal.timeout(
        path.endsWith("/copy")
          ? 7200000
          : path.endsWith("/subtree")
            ? 120000
            : 15000,
      ),
    });
    status = res.status;
    body = await res.json();
  }
  if (status >= 400) throw new Failure(status, body.error || "요청 실패", body);
  return body;
}
export function stopWeb() {
  const old = socket;
  socket = undefined;
  old?.close();
}
export function webConnect() {
  stopWeb();
  revoked = false;
  return new Promise<void>((resolve, reject) => {
    const ws = (socket = new WebSocket(
      "wss://" +
        location.host +
        "/api/v1/ws?connection_id=" +
        encodeURIComponent(connection) +
        "&sequence_number=" +
        sequence,
    ));
    const timeout = setTimeout(() => ws.close(), 8000);
    ws.onmessage = (ev) => {
      if (ws !== socket) return;
      const frame = JSON.parse(ev.data);
      if (frame.type === "session_revoked") {
        revoked = true;
        ws.close();
        return;
      }
      if (frame.type === "hello") {
        connection = frame.connection_id;
        clearTimeout(timeout);
        resolve();
      } else if (
        frame.seq !== sequence + 1 ||
        frame.connection_id !== connection
      ) {
        ws.close(4001);
        return;
      }
      sequence = frame.seq;
      event(frame);
      if (
        frame.type !== "typing" &&
        frame.type !== "status_change" &&
        frame.type !== "schedule_change" &&
        frame.type !== "wiki_change"
      )
        revision++;
    };
    ws.onclose = () => {
      clearTimeout(timeout);
      reject(Error("실시간 연결에 실패했습니다"));
    };
  });
}
// Notifications are high-water hints. Collapse bursts into one pending refresh;
// durable events, including changes while disconnected, are read from SQLite.
export async function generation() {
  if (desktop) {
    const current = await desktop.Generation();
    for (const f of (await desktop.Activity()) || []) event(f);
    if (current === -2) throw new Failure(401, "세션 종료");
    return current;
  }
  if (revoked) throw new Failure(401, "세션 종료");
  return socket?.readyState === WebSocket.OPEN ? revision : -1;
}
export async function reconnect() {
  if (desktop) {
    const me = JSON.parse(await desktop.Request("auth/me", ""));
    if (me.error) throw new Failure(401, me.error);
    await desktop.Watch();
  } else {
    await request("auth/me");
    await webConnect();
  }
}
export type NotifyLevel = "all" | "direct" | "off";
export const roomLevel = (c?: Channel): NotifyLevel =>
  c?.notify_level || (c?.is_muted ? "off" : "all");
export type Channel = {
  is_pinned: number;
  is_muted: number;
  notify_level?: NotifyLevel;
  last_post_at: number;
  id: string;
  name: string;
  description: string;
  type: "O" | "P" | "D";
  creator_id: string;
  joined_seq: number | null;
  latest_seq: number;
  last_read_root_seq: number;
  unread: number;
  mentions: number;
  peer_id: string | null;
  is_favorite?: number;
  favorite_order?: number;
};
export type Post = {
  channel_id: string;
  root_seq: number | null;
  reply_count: number;
  post_type: "" | "system";
  id: string;
  root_id: string | null;
  user_id: string;
  display_name: string;
  message: string;
  created_seq: number;
  created_at: number;
  edit_at: number;
  delete_at: number;
  files: FileMeta[];
  reactions: { emoji: string; user: string }[];
  is_pinned: number;
  mentioned: number;
  // Set for posts delivered by an inbound webhook (the bot's name).
  webhook_name?: string;
};
export type PollOption = {
  id: string;
  sort_order: number;
  label: string;
  count: number;
  // Never present for anonymous polls.
  voters?: { id: string; display_name: string }[];
};
export type Poll = {
  id: string;
  channel_id: string;
  post_id: string | null;
  creator_id: string;
  creator_name: string;
  question: string;
  is_anonymous: boolean;
  allow_multiple: boolean;
  closes_at: number;
  closed_at: number;
  is_closed: boolean;
  created_at: number;
  total_voters: number;
  my_votes: string[];
  options: PollOption[];
};
export type NoticeUser = {
  id: string;
  display_name: string;
  user_group?: string;
  acked_at?: number;
};
export type Notice = {
  id: string;
  scope: "global" | "channel";
  channel_id: string | null;
  channel_name: string;
  post_id: string | null;
  creator_id: string;
  creator_name: string;
  title: string;
  body: string;
  is_pinned: boolean;
  created_at: number;
  updated_at: number;
  acked_by_me: boolean;
  ack_count: number;
  total_count: number;
  acked_users?: NoticeUser[];
  unread_users?: NoticeUser[];
};
export type Task = {
  id: string;
  scope: "personal" | "channel";
  channel_id: string | null;
  channel_name: string;
  source_post_id: string | null;
  source_channel_id: string | null;
  source_root_id: string | null;
  creator_id: string;
  creator_name: string;
  assignee_id: string | null;
  assignee_name: string;
  title: string;
  description: string;
  status: "todo" | "doing" | "done";
  priority: "low" | "normal" | "high";
  due_date: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
};
export type MeetingSummary = {
  id: string;
  scope: "personal" | "channel";
  channel_id: string | null;
  channel_name: string;
  creator_id: string;
  creator_name: string;
  updated_by: string;
  updated_by_name: string;
  title: string;
  meeting_date: string;
  // "" or HH:MM
  start_time: string;
  end_time: string;
  status: "scheduled" | "in_progress" | "completed";
  attendee_count: number;
  agenda_count: number;
  decision_count: number;
  action_count: number;
  linked_action_count: number;
  created_at: number;
  updated_at: number;
};
export type MeetingAgenda = {
  id: string;
  title: string;
  done: boolean;
  notes: string;
};
export type MeetingDecision = { id: string; text: string; owner_id: string };
export type MeetingAction = {
  id: string;
  meeting_id: string;
  title: string;
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string;
  priority: Task["priority"];
  // The card on the task board made from it, while that card exists.
  task_id: string | null;
  task_status: Task["status"] | null;
  task_title: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
};
export type Meeting = MeetingSummary & {
  attendees: { id: string; display_name: string }[];
  agenda: MeetingAgenda[];
  decisions: MeetingDecision[];
  notes: string;
  actions: MeetingAction[];
};
// What the lists of templates and runs have in common.
type RunbookHead = {
  id: string;
  scope: "personal" | "channel";
  channel_id: string | null;
  channel_name: string;
  creator_id: string;
  creator_name: string;
  updated_by: string;
  updated_by_name: string;
  title: string;
  category: string;
  updated_at: number;
};
export type RunbookTemplateStep = {
  id: string;
  title: string;
  guide: string;
  require_evidence: boolean;
  require_signoff: boolean;
};
export type RunbookTemplateSummary = RunbookHead & {
  description: string;
  step_count: number;
  created_at: number;
};
export type RunbookTemplate = RunbookTemplateSummary & {
  steps: RunbookTemplateStep[];
};
export type RunbookRunSummary = RunbookHead & {
  // Null once the template is deleted; the run keeps its own steps.
  template_id: string | null;
  status: "in_progress" | "completed" | "aborted";
  summary_note: string;
  started_at: number;
  completed_at: number;
  total_steps: number;
  done_steps: number;
  skipped_steps: number;
  pending_signoff_count: number;
  my_pending_steps: number;
};
export type RunbookStep = {
  id: string;
  run_id: string;
  step_order: number;
  title: string;
  guide: string;
  require_evidence: boolean;
  require_signoff: boolean;
  assignee_id: string | null;
  assignee_name: string | null;
  status: "pending" | "done" | "skipped";
  result_note: string;
  done_by: string | null;
  done_by_name: string | null;
  done_at: number;
  signoff_by: string | null;
  signoff_by_name: string | null;
  signoff_at: number;
  updated_at: number;
  files: {
    id: string;
    name: string;
    size: number;
    mime: string;
    has_thumb: boolean;
  }[];
};
export type RunbookRun = RunbookRunSummary & { steps: RunbookStep[] };
export type MemoFile = {
  id: string;
  name: string;
  size: number;
  preview?: boolean;
  deleted?: boolean;
};
export type Memo = {
  id: string;
  kind: "note" | "checklist" | "vault";
  title: string;
  content: string;
  items: { text: string; done: boolean }[];
  is_pinned: boolean;
  files: MemoFile[];
  created_at: number;
  updated_at: number;
};
export type Bookmark = {
  id: string;
  target_type: "post" | "file" | "wiki";
  target_id: string;
  note: string;
  created_at: number;
  unavailable: boolean;
  channel_id?: string;
  channel_name?: string;
  root_id?: string | null;
  author_name?: string;
  snippet?: string;
  file_name?: string;
  file_size?: number;
  preview?: boolean;
  wiki_title?: string;
};
export type WhiteboardSummary = {
  id: string;
  scope: "personal" | "channel";
  channel_id: string | null;
  channel_name?: string;
  creator_id: string;
  creator_name?: string;
  updated_by: string;
  updated_by_name?: string;
  title: string;
  created_at: number;
  updated_at: number;
};
export type Whiteboard = WhiteboardSummary & { data_json: string };
export type DiagramSummary = WhiteboardSummary & {
  kind: "flowchart" | "mindmap" | "erd";
};
export type Diagram = DiagramSummary & { data_json: string };
export type Webhook = {
  id: string;
  channel_id: string;
  channel_name: string;
  name: string;
  token_prefix: string;
  is_active: boolean;
  last_used_at: number;
  created_at: number;
  updated_at: number;
  // Only in the answer to create and rotate.
  token?: string;
  url_path?: string;
};
export type Profile = {
  avatar_version?: number;
  role?: string;
  id: string;
  username: string;
  display_name: string;
  email?: string;
  birthday?: string;
  avatar_preset?: string;
  // "소속 그룹"; empty means 미소속.
  user_group?: string;
};
export type History = {
  live?: boolean;
  has_more: boolean;
  has_newer: boolean;
  id: string;
  joined: number | null;
  mentions: number;
  cursor: number;
  posts: Post[];
};
// How many messages a room that is only followed at its end keeps. Trimming
// starts a little above the target, so it is not done for every new message.
const KEEP = 200,
  SLACK = 40;
export async function history(
  ch: Channel,
  prev?: History,
  // Asked at the last moment: the user may have scrolled up meanwhile.
  trim: () => boolean = () => false,
): Promise<History> {
  const prefix = "channels/" + ch.id;
  const snapshot = async () => {
    const s = await request(prefix + "/snapshot?limit=50");
    return {
      id: ch.id,
      joined: s.joined_seq,
      mentions: ch.mentions,
      cursor: s.latest_seq,
      has_more: s.has_more,
      has_newer: s.has_newer,
      posts: s.posts,
    };
  };
  if (
    !prev ||
    prev.mentions !== ch.mentions ||
    prev.id !== ch.id ||
    prev.joined !== ch.joined_seq ||
    prev.cursor > ch.latest_seq
  )
    return snapshot();
  if (prev.cursor === ch.latest_seq) return prev;
  const all = new Map(prev.posts.map((p) => [p.id, p]));
  let cursor = prev.cursor;
  try {
    while (cursor < ch.latest_seq) {
      const page = await request(prefix + "/events?since_seq=" + cursor);
      if (page.next_seq <= cursor) return snapshot();
      for (const e of page.events) {
        const row = e.root || e.post;
        if (
          row &&
          (all.has(row.id) ||
            (!prev.has_newer && row.created_seq > prev.cursor))
        )
          all.set(row.id, row);
      }
      cursor = page.next_seq;
    }
  } catch (e) {
    if (e instanceof Failure && e.status === 410) return snapshot();
    throw e;
  }
  const posts = [...all.values()].sort((a, b) => a.created_seq - b.created_seq);
  const cut = !prev.has_newer && posts.length > KEEP + SLACK && trim();
  return {
    ...prev,
    live: true,
    cursor,
    posts: cut ? posts.slice(-KEEP) : posts,
    has_more: prev.has_more || cut,
  };
}

let online: Record<string, string> = {};
export const usersOnline = () => ({ ...online });
function event(f: any) {
  const kind = f.type || f.Type;
  if (kind === "hello") noteServerVersion(f.server_version);
  if (kind === "profile_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-profiles"));
  if (kind === "schedule_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-calendar"));
  if (kind === "wiki_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-wiki"));
  // Reminders and scheduled messages: only the owner is ever told.
  if (kind === "poll_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-polls"));
  if (kind === "notice_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-notices"));
  if (kind === "task_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-tasks"));
  if (kind === "meeting_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-meetings"));
  if (kind === "runbook_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-runbooks"));
  if (kind === "memo_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-memos"));
  if (kind === "whiteboard_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-whiteboards"));
  if (kind === "diagram_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-diagrams"));
  if (kind === "reminder_due")
    window.dispatchEvent(new CustomEvent("lm-reminders", { detail: f }));
  if (kind === "hello")
    window.dispatchEvent(new Event("lm-reminders"));
  if (kind === "scheduled_change" || kind === "hello")
    window.dispatchEvent(new Event("lm-scheduled"));
  if (kind === "typing") {
    window.dispatchEvent(new CustomEvent("lm-typing", { detail: f }));
    return;
  }
  if (f.statuses) online = f.statuses;
  else if (f.online)
    online = Object.fromEntries(
      Object.entries(f.online).map(([k, v]) => [k, v ? "online" : "offline"]),
    );
  else if (kind === "status_change")
    online[f.user_id] = f.status || (f.active ? "online" : "offline");
  else return;
  window.dispatchEvent(new Event("lm-status"));
}
export async function monitor<T>(
  id: string,
  signal: AbortSignal,
  show: (n: number) => void,
  action: () => Promise<T>,
) {
  const cancel = () => void desktop!.CancelTransfer(id);
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel);
  let ended = false;
  const timer = setInterval(async () => {
    if (signal.aborted) cancel();
    try {
      const n = await desktop!.Progress(id);
      if (!ended) show(n);
    } catch {}
  }, 250);
  try {
    return await action();
  } finally {
    ended = true;
    clearInterval(timer);
    signal.removeEventListener("abort", cancel);
  }
}
export async function upload(
  cid: string,
  file: File | Selection,
  signal: AbortSignal,
  show: (n: number) => void,
  scope?: string,
): Promise<FileMeta> {
  if ("Key" in file) {
    if (!file.Key) throw Error(file.Name);
    return JSON.parse(
      await monitor(file.Key, signal, show, () =>
        scope === "wiki"
          ? desktop!.UploadWikiFile(file.Key)
          : scope === "memo"
            ? desktop!.UploadMemoFile(file.Key)
            : scope === "runbook"
            ? desktop!.UploadRunbookFile!(file.Key)
            : scope
            ? desktop!.UploadScheduleFile(scope, cid, file.Key)
            : desktop!.UploadFile(cid, file.Key),
      ),
    );
  }
  if (file.size > 10737418240) throw Error("파일당 최대 10GiB입니다.");
  if (desktop) {
    if (!file.type.startsWith("image/") || file.size > 50000000)
      throw Error(
        "붙여넣기는 50MB 이하 이미지만 가능합니다. 다른 파일은 드롭하거나 선택하세요.",
      );
    // A pasted image stays in its own scope from the first byte.
    const id =
      scope === "wiki" || scope === "memo" || scope === "runbook"
        ? await desktop.BeginScopedFile(scope, "", file.name)
        : await desktop.BeginFile(cid, file.name);
    try {
      for (let offset = 0; offset < file.size; offset += 196608) {
        signal.throwIfAborted();
        const bytes = new Uint8Array(
          await file.slice(offset, offset + 196608).arrayBuffer(),
        );
        let raw = "";
        for (let at = 0; at < bytes.length; at += 8192)
          raw += String.fromCharCode(...bytes.subarray(at, at + 8192));
        await desktop.Chunk(id, btoa(raw));
        show(Math.floor(((offset + bytes.length) * 50) / file.size));
      }
      return JSON.parse(
        await monitor(
          id,
          signal,
          (n) => show(50 + Math.floor(n / 2)),
          () => desktop!.FinishFile(id),
        ),
      );
    } finally {
      await desktop.CancelFile(id);
    }
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      (scope === "wiki"
        ? "/api/v1/wiki/files?name="
        : scope === "memo"
          ? "/api/v1/memos/files?name="
          : scope === "runbook"
          ? "/api/v1/runbooks/files?name="
          : scope
          ? "/api/v1/schedules/files?scope=" +
            scope +
            "&channel_id=" +
            encodeURIComponent(cid) +
            "&name="
          : "/api/v1/channels/" + cid + "/files?name=") +
        encodeURIComponent(file.name),
    );
    xhr.setRequestHeader("X-CSRF-Token", token());
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total)
        show(Math.min(99, Math.floor((e.loaded * 100) / e.total)));
    };
    const cancel = () => xhr.abort();
    signal.addEventListener("abort", cancel);
    xhr.onloadend = () => signal.removeEventListener("abort", cancel);
    xhr.onerror = xhr.onabort = () =>
      reject(Error("파일 전송이 중단됐습니다."));
    xhr.onload = () =>
      xhr.status === 200
        ? resolve(xhr.response)
        : reject(Error(xhr.response?.error || "첨부 실패"));
    xhr.send(file);
  });
}

export async function uploadPhoto(body: Blob) {
  const res = await fetch("/api/v1/users/me/avatar", {
    method: "POST",
    body,
    headers: { "X-CSRF-Token": token() },
  });
  if (!res.ok) throw Error((await res.json()).error);
}
