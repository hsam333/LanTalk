import {
  desktop,
  Failure,
  request,
  upload,
  type FileMeta,
  type Selection,
} from "./transport";

// Two transfers at a time for the whole window. The desktop side accepts four
// open pasted files at most, and more than two only slow each other down.
const LIMIT = 2;
let running = 0;
const waiting: (() => void)[] = [];

function enter(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (running < LIMIT) {
    running++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    // The leaving transfer hands its place over, so `running` stays as it is.
    const go = () => {
      signal.removeEventListener("abort", quit);
      resolve();
    };
    const quit = () => {
      waiting.splice(waiting.indexOf(go), 1);
      reject(signal.reason);
    };
    waiting.push(go);
    signal.addEventListener("abort", quit, { once: true });
  });
}
function leave() {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

// The attachments of one input. It outlives the component that shows it, so
// closing a thread or opening another room neither stops nor deletes anything.
export class Uploads {
  files: FileMeta[] = [];
  loading = false;
  error = "";
  // A plain note (not a failure), e.g. folders left out of a mixed drop.
  notice = "";
  // The last transfer ended by itself, not by the user.
  broken = false;
  status = "";
  percent = 0;
  protected closed = false;
  private active?: AbortController;
  private version = 0;
  private listeners = new Set<() => void>();

  constructor(
    public cid: string,
    public scope?: string,
  ) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.version;
  // Anything that makes this a different message than the one last sent.
  protected touch() {}
  protected emit() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }
  fail(message: string) {
    this.notice = "";
    this.error = message;
    this.emit();
  }
  clear() {
    this.files = [];
    this.error = "";
    this.notice = "";
    this.broken = false;
    this.emit();
  }
  cancel = () => this.active?.abort();
  // Expired and already removed files are gone, which is all this wants.
  private async discard(f: FileMeta) {
    try {
      await request("files/" + f.id, "DELETE");
    } catch (e) {
      if (!this.closed && !(e instanceof Failure && e.status < 500))
        this.fail("미연결 첨부 정리 지연 · " + String(e));
    }
  }
  remove(f: FileMeta) {
    this.touch();
    this.files = this.files.filter((v) => v !== f);
    this.error = "";
    this.notice = "";
    this.broken = false;
    this.emit();
    void this.discard(f);
  }
  async removeAll() {
    const list = this.files;
    this.touch();
    this.files = [];
    this.error = "";
    this.notice = "";
    this.broken = false;
    this.loading = true;
    this.status = "첨부 정리 중";
    this.emit();
    for (const f of list) await this.discard(f);
    this.loading = false;
    this.emit();
  }
  // Resolves to the files that arrived in this call.
  async add(
    items?: (File | Selection)[],
    skippedFolders = 0,
  ): Promise<FileMeta[]> {
    if (this.loading || this.closed) return [];
    const added: FileMeta[] = [];
    const controller = (this.active = new AbortController());
    this.loading = true;
    this.error = "";
    this.notice = "";
    this.broken = false;
    this.percent = 0;
    this.status = "파일 선택 중";
    this.emit();
    let list = items || [];
    try {
      if (!items) list = (await desktop!.PickFiles()) || [];
      if (list.length + this.files.length > 100)
        throw Error(
          this.scope === "wiki"
            ? "한 번에 최대 100개까지 첨부할 수 있습니다."
            : this.scope
              ? "일정당 최대 100개입니다."
              : "메시지당 최대 100개입니다.",
        );
      for (const [i, item] of list.entries()) {
        const name =
          i +
          1 +
          "/" +
          list.length +
          " · " +
          ("Key" in item ? item.Name : item.name) +
          " · ";
        this.percent = 0;
        this.status = name + "순서 대기 중";
        this.emit();
        await enter(controller.signal);
        let f: FileMeta;
        try {
          const show = (n: number) => {
            this.percent = n;
            this.status = name + n + "%";
            this.emit();
          };
          show(0);
          f = await upload(this.cid, item, controller.signal, show, this.scope);
        } finally {
          leave();
        }
        // Finished just after it was cancelled, or after the room was left.
        if (controller.signal.aborted) {
          await this.discard(f);
          break;
        }
        this.touch();
        this.files = [...this.files, f];
        added.push(f);
        this.emit();
      }
      if (controller.signal.aborted) this.error = "첨부를 취소했습니다.";
      else if (added.length > 0 && !this.error && skippedFolders > 0)
        this.notice = `폴더 ${skippedFolders}개는 제외하고 파일만 첨부했습니다.`;
    } catch (e) {
      this.broken = !controller.signal.aborted;
      this.error = controller.signal.aborted
        ? "첨부를 취소했습니다."
        : String(e);
    } finally {
      for (const f of list)
        if ("Key" in f && f.Key) void desktop!.CancelTransfer(f.Key);
      this.active = undefined;
      this.loading = false;
      this.emit();
    }
    return added;
  }
  // The input itself is gone: stop, and give back what no message holds. The
  // server refuses to delete a file that a message already took.
  async dispose() {
    this.closed = true;
    this.active?.abort();
    const list = this.files;
    this.files = [];
    await Promise.all(list.map((f) => this.discard(f)));
  }
}
