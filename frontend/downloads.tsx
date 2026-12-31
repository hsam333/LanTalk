// Batch downloads of the file explorer. The queue lives outside React, so
// closing the explorer neither stops a transfer nor forgets the list.
import React, { useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronUp, FolderOpen, X } from "lucide-react";
import { desktop } from "./transport";
import { Meter } from "./motion";
import "./downloads.css";

export type DownloadSource = { id: string; name: string; size: number };
type State = "queued" | "downloading" | "done" | "canceled" | "failed";
type Job = {
  key: string;
  fileId: string;
  name: string;
  size: number;
  percent: number;
  state: State;
  error: string;
  // Desktop only: the chosen folder, known to the page as an opaque key.
  dirKey: string;
  // Web only.
  abort?: AbortController;
  // Desktop only: one file with its own save dialog, outside the queue.
  single?: boolean;
};

// Two at a time, like attachment uploads.
const LIMIT = 2;
// The desktop side reserves at most this many names per call.
const BATCH = 100;
let jobs: Job[] = [];
let running = 0;
let generation = 0;
const listeners = new Set<() => void>();
function emit() {
  jobs = [...jobs];
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const active = (j: Job) => j.state === "queued" || j.state === "downloading";
const text = (j: Job) =>
  j.state === "queued"
    ? "대기 중"
    : j.state === "downloading"
      ? j.percent + "%"
      : j.state === "done"
        ? "완료"
        : j.state === "canceled"
          ? "취소됨"
          : "실패";

function change(job: Job, next: Partial<Job>) {
  Object.assign(job, next);
  emit();
}

async function fetchWeb(job: Job) {
  const signal = job.abort!.signal;
  const response = await fetch("/api/v1/files/" + job.fileId, { signal });
  if (!response.ok || !response.body) throw Error("파일을 열 수 없습니다.");
  const reader = response.body.getReader();
  const parts: BlobPart[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    parts.push(value);
    const percent = Math.min(99, Math.floor((n * 100) / Math.max(1, job.size)));
    if (percent !== job.percent) change(job, { percent });
  }
  signal.throwIfAborted();
  if (n !== job.size) throw Error("파일 크기가 일치하지 않습니다.");
  const url = URL.createObjectURL(new Blob(parts));
  const a = document.createElement("a");
  a.href = url;
  a.download = job.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function run(job: Job) {
  let timer = 0;
  try {
    if (desktop) {
      timer = window.setInterval(async () => {
        try {
          const percent = await desktop!.Progress(job.key);
          if (job.state === "downloading" && percent > job.percent)
            change(job, { percent });
        } catch {}
      }, 180);
      await desktop.RunPreparedDownload(job.key);
    } else await fetchWeb(job);
    // Saved, even if a cancel arrived too late to stop it.
    change(job, { state: "done", percent: 100 });
  } catch (e) {
    if (job.state !== "canceled")
      change(job, { state: "failed", error: String(e) });
  } finally {
    clearInterval(timer);
  }
}

function pump() {
  while (running < LIMIT) {
    const job = jobs.find((j) => j.state === "queued");
    if (!job) return;
    running++;
    change(job, { state: "downloading" });
    void run(job).finally(() => {
      running--;
      pump();
    });
  }
}

function stop(job: Job) {
  if (!active(job)) return;
  job.state = "canceled";
  if (desktop)
    void (
      job.single
        ? desktop.CancelTransfer(job.key)
        : desktop.CancelPreparedDownload(job.key)
    ).catch(() => {});
  else job.abort?.abort();
}
export function cancelDownload(key: string) {
  const job = jobs.find((j) => j.key === key);
  if (job) {
    stop(job);
    emit();
  }
}
function cancelAll() {
  jobs.forEach(stop);
  emit();
}
function clearFinished() {
  jobs = jobs.filter(active);
  emit();
}
// Signing out ends every transfer; the next account starts with an empty list.
export function resetDownloads() {
  generation++;
  jobs.forEach(stop);
  jobs = [];
  emit();
}

// The web's own numbering, so that the list shows the name it asks to save.
function unique(name: string, taken: Set<string>) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name,
    ext = dot > 0 ? name.slice(dot) : "";
  let next = name;
  for (let n = 1; taken.has(next.toLowerCase()); n++)
    next = stem + " (" + n + ")" + ext;
  taken.add(next.toLowerCase());
  return next;
}

export async function startDownloads(files: DownloadSource[]) {
  if (!files.length) return;
  const mine = generation;
  if (desktop) {
    const dir = await desktop.PickDownloadDir();
    if (!dir.Key) return;
    for (let i = 0; i < files.length; i += BATCH) {
      const prepared = await desktop.PrepareBatchDownloads(
        dir.Key,
        files
          .slice(i, i + BATCH)
          .map((f) => ({ FileID: f.id, Name: f.name, Size: f.size })),
      );
      if (mine !== generation) return;
      for (const p of prepared)
        jobs.push({
          key: p.Key,
          fileId: p.FileID,
          name: p.SavedName,
          size: p.Size,
          percent: 0,
          state: "queued",
          error: "",
          dirKey: dir.Key,
        });
      emit();
      pump();
    }
    return;
  }
  const taken = new Set(
    jobs
      .filter((j) => active(j) || j.state === "done")
      .map((j) => j.name.toLowerCase()),
  );
  for (const f of files)
    jobs.push({
      key: crypto.randomUUID(),
      fileId: f.id,
      name: unique(f.name, taken),
      size: f.size,
      percent: 0,
      state: "queued",
      error: "",
      dirKey: "",
      abort: new AbortController(),
    });
  emit();
  pump();
}

// One file with the system's save dialog. It shows in the same list; closing
// the dialog takes the row away again. Desktop only.
export async function startDownload(file: DownloadSource) {
  const shell = desktop!;
  const job: Job = {
    key: crypto.randomUUID(),
    fileId: file.id,
    name: file.name,
    size: file.size,
    percent: 0,
    state: "downloading",
    error: "",
    dirKey: "",
    single: true,
  };
  const remove = () => {
    jobs = jobs.filter((j) => j !== job);
    emit();
  };
  jobs.push(job);
  emit();
  const timer = window.setInterval(async () => {
    try {
      // Canceled while the save dialog was still open.
      if (job.state === "canceled") await shell.CancelTransfer(job.key);
      const percent = await shell.Progress(job.key);
      if (job.state === "downloading" && percent > job.percent)
        change(job, { percent });
    } catch {}
  }, 180);
  try {
    if (!shell.DownloadFile) {
      // This one cannot tell a dismissed dialog from a saved file.
      await shell.Download(file.id, file.name, job.key, file.size);
      remove();
    } else if (await shell.DownloadFile(file.id, file.name, job.key, file.size))
      change(job, { state: "done", percent: 100 });
    else remove();
  } catch (e) {
    if ((job.state as State) === "canceled") return;
    change(job, { state: "failed", error: String(e) });
    throw e;
  } finally {
    clearInterval(timer);
  }
}

export function DownloadPanel() {
  const list = useSyncExternalStore(subscribe, () => jobs);
  const [folded, fold] = useState(false),
    [error, warn] = useState("");
  if (!list.length) return null;
  const busy = list.some(active);
  const done = list.filter((j) => j.state === "done").length;
  const dirKey = list[list.length - 1].dirKey;
  return (
    <section className="downloadPanel" aria-label="다운로드">
      <header>
        <strong>다운로드</strong>
        <small>
          {done} / {list.length}
        </small>
        {desktop && dirKey && (
          <button
            onClick={() => {
              warn("");
              desktop!.OpenDownloadDir(dirKey).catch((e) => warn(String(e)));
            }}
          >
            <FolderOpen /> 폴더 열기
          </button>
        )}
        {busy && <button onClick={cancelAll}>모두 취소</button>}
        {list.some((j) => !active(j)) && (
          <button onClick={clearFinished}>목록 비우기</button>
        )}
        <button
          aria-label={folded ? "다운로드 창 펼치기" : "다운로드 창 접기"}
          aria-expanded={!folded}
          onClick={() => fold(!folded)}
        >
          {folded ? <ChevronUp /> : <ChevronDown />}
        </button>
        {!busy && (
          <button aria-label="다운로드 창 닫기" onClick={clearFinished}>
            <X />
          </button>
        )}
      </header>
      {error && (
        <small role="alert" className="downloadError">
          {error}
        </small>
      )}
      {!folded && (
        <ul>
          {list.map((j) => (
            <li key={j.key} data-state={j.state}>
              <span className="downloadName" title={j.name}>
                {j.name}
              </span>
              <small className="downloadState" title={j.error}>
                {text(j)}
              </small>
              {j.state === "failed" && j.error && (
                <small className="downloadError downloadWhy">{j.error}</small>
              )}
              {active(j) && (
                <button
                  aria-label={j.name + " 취소"}
                  onClick={() => cancelDownload(j.key)}
                >
                  취소
                </button>
              )}
              <Meter
                value={j.state === "done" ? 100 : active(j) ? j.percent : 0}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
