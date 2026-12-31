import { Failure } from "./transport";
import { Uploads } from "./uploads";

// Unsent messages, one per room and per thread. They live in this window's
// memory only and are never written to disk.
type Send = (
  body: string,
  request: string,
  file_ids: string[],
) => Promise<unknown>;
export type DraftState = "" | "draft" | "failed";

const all = new Map<string, Draft>();
const watchers = new Set<() => void>();
let shown = "";

export class Draft extends Uploads {
  text = "";
  busy = false;
  retry = false;
  private request = "";

  constructor(
    readonly key: string,
    cid: string,
  ) {
    super(cid);
  }
  protected touch() {
    this.request = "";
    this.retry = false;
  }
  protected emit() {
    super.emit();
    refresh();
  }
  seen() {
    this.broken = false;
    this.error = "";
    this.emit();
  }
  write(text: string) {
    this.touch();
    this.text = text;
    this.emit();
  }
  get empty() {
    return (
      !this.text &&
      !this.files.length &&
      !this.loading &&
      !this.busy &&
      !this.error
    );
  }
  get state(): DraftState {
    if (this.retry || this.broken) return "failed";
    if (this.busy) return "";
    return this.text.trim() || this.files.length || this.loading ? "draft" : "";
  }
  // Belongs to the draft, not to the input, so the answer lands here even when
  // another room is open by then. Input is locked meanwhile: nothing newer can
  // be lost to a late answer.
  async send(post: Send) {
    if (this.busy || this.loading) return false;
    this.request ||= crypto.randomUUID();
    this.busy = true;
    this.error = "";
    this.emit();
    try {
      await post(
        this.text,
        this.request,
        this.files.map((f) => f.id),
      );
      this.touch();
      this.text = "";
      this.files = [];
      this.broken = false;
      return true;
    } catch (e) {
      this.retry = true;
      if (
        this.files.length &&
        e instanceof Failure &&
        [400, 403, 404, 410].includes(e.status)
      )
        this.error =
          "보낼 수 없는 첨부가 있습니다. 올린 지 24시간이 지나면 만료되므로 첨부를 지우고 다시 선택하세요.";
      return false;
    } finally {
      this.busy = false;
      this.emit();
    }
  }
}

export const roomKey = (cid: string, joined: number | null) =>
  cid + ":" + joined + ":";
export function draftOf(key: string, cid: string) {
  let d = all.get(key);
  if (!d) all.set(key, (d = new Draft(key, cid)));
  return d;
}
export function releaseDraft(d: Draft) {
  // What went wrong was on screen until now; it need not follow the user. An
  // unsent message is different: that still waits for an answer.
  if (d.error && !d.retry && !d.loading) d.seen();
  if (d.empty && all.get(d.key) === d) all.delete(d.key);
}

// One string for every mark on screen. Typing changes it only at the moment a
// draft appears, fails or goes, so the lists do not redraw on each key.
function refresh() {
  const next = [...all.values()]
    .filter((d) => d.state)
    .map((d) => d.key + "=" + d.state)
    .sort()
    .join("|");
  if (next === shown) return;
  shown = next;
  watchers.forEach((fn) => fn());
}
// Anything a sign-out would throw away, a message on its way included.
export const hasUnsent = () =>
  [...all.values()].some((d) => d.busy || !!d.state);
export const watchDrafts = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};
export const draftMarks = () => shown;
// key → state, by thread key, and by channel id for the sidebar.
export function readMarks(marks: string) {
  const byKey = new Map<string, DraftState>(),
    byRoom = new Map<string, DraftState>();
  for (const item of marks ? marks.split("|") : []) {
    const [key, state] = item.split("=") as [string, DraftState];
    const cid = key.slice(0, key.indexOf(":"));
    byKey.set(key, state);
    if (byRoom.get(cid) !== "failed") byRoom.set(cid, state);
  }
  return { byKey, byRoom };
}

export function dropDrafts(gone: (key: string) => boolean) {
  const work: Promise<void>[] = [];
  for (const [key, d] of all)
    if (gone(key)) {
      all.delete(key);
      work.push(d.dispose());
    }
  refresh();
  return Promise.all(work);
}
// Rooms that were left, deleted, or joined anew.
export function keepRooms(rooms: { id: string; joined_seq: number | null }[]) {
  if (!all.size) return;
  const live = new Set(
    rooms
      .filter((c) => c.joined_seq !== null)
      .map((c) => roomKey(c.id, c.joined_seq)),
  );
  void dropDrafts((key) => !live.has(key.slice(0, key.lastIndexOf(":") + 1)));
}
export const threadDrafts = (room: string) =>
  [...all.keys()]
    .filter((key) => key.startsWith(room) && key !== room)
    .map((key) => key.slice(room.length));
