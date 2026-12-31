// Saving wiki pages as files. The server builds Word, Excel, text and Markdown;
// images are drawn here because only the browser can render a page.
import { buildZip, type ZipEntry } from "./wikiZip";
import { pagePng, type PngPage } from "./wikiPng";
import { desktop, request } from "./transport";

export type ExportFormat = "docx" | "xlsx" | "png" | "txt" | "md";
export const exportFormats: [ExportFormat, string][] = [
  ["docx", "Word (.docx)"],
  ["xlsx", "Excel (.xlsx)"],
  ["png", "이미지 (.png)"],
  ["txt", "텍스트 (.txt)"],
  ["md", "마크다운 (.md)"],
];
type Subtree = {
  zip_name: string;
  is_tree: boolean;
  pages: (PngPage & { rel_dir: string; file_stem: string })[];
};
// percent is left out while the total is unknown (an indeterminate bar).
export type ExportProgress = {
  text: string;
  percent?: number;
  current?: number;
  total?: number;
};
export type ExportJob = {
  id: string;
  title: string;
  format: ExportFormat;
  tree: boolean;
  titles: Set<string>;
  signal: AbortSignal;
  progress: (p: ExportProgress) => void;
};

// The server applies the full rules; this only names a lone page.
const safeName = (title: string) =>
  [...title.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_")]
    .slice(0, 80)
    .join("")
    .replace(/^ +|[ .]+$/g, "") || "문서";

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function fromServer(job: ExportJob) {
  const { id, format, tree, signal } = job;
  const fallback = safeName(job.title) + (tree ? ".zip" : "." + format);
  if (desktop) {
    const key = "export-" + crypto.randomUUID();
    const cancel = () => void desktop!.CancelTransfer(key);
    signal.addEventListener("abort", cancel);
    // The server builds first (nothing to count), then the bytes stream in.
    const poll = setInterval(async () => {
      try {
        const n = await desktop!.Progress(key);
        if (signal.aborted) return;
        job.progress(
          n > 0
            ? { text: "저장하는 중 · " + n + "%", percent: n }
            : { text: "문서를 만드는 중…" },
        );
      } catch {}
    }, 150);
    try {
      return await desktop.ExportWiki(id, format, tree, fallback, key);
    } finally {
      clearInterval(poll);
      signal.removeEventListener("abort", cancel);
    }
  }
  const res = await fetch(
    "/api/v1/wiki/pages/" +
      id +
      "/export?format=" +
      format +
      "&tree=" +
      (tree ? 1 : 0),
    { signal },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || "내보내지 못했습니다.");
  }
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(
    res.headers.get("Content-Disposition") ?? "",
  );
  const name = encoded ? decodeURIComponent(encoded[1]) : fallback;
  // Counted from Content-Length when the server says it, else just shimmering.
  const size = Number(res.headers.get("Content-Length")) || 0;
  const parts: BlobPart[] = [];
  if (res.body) {
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as BlobPart);
      got += value.length;
      const n = Math.min(99, Math.floor((got * 100) / size));
      job.progress(
        size
          ? { text: "내려받는 중 · " + n + "%", percent: n }
          : { text: "내려받는 중…" },
      );
    }
  } else parts.push(await res.blob());
  download(name, new Blob(parts, { type: res.headers.get("Content-Type") ?? "" }));
  return name;
}

// The desktop asks where to save before any drawing, so that cancelling there
// costs nothing. Returns undefined when the user closed that dialog.
async function target(name: string, zip: boolean) {
  if (!desktop)
    return {
      write: async (data: Uint8Array) => {
        download(
          name,
          new Blob([data as BlobPart], {
            type: zip ? "application/zip" : "image/png",
          }),
        );
        return name;
      },
      cancel: async () => {},
    };
  const handle = await desktop.BeginLocalSave(
    name,
    zip ? "ZIP 압축 파일 (*.zip)" : "PNG 이미지 (*.png)",
    zip ? "*.zip" : "*.png",
  );
  if (!handle) return;
  return {
    write: async (data: Uint8Array) => {
      // 196608 bytes become 262144 base64 characters, under the binding's cap.
      for (let at = 0; at < data.length; at += 196608) {
        const piece = data.subarray(at, at + 196608);
        let raw = "";
        for (let i = 0; i < piece.length; i += 8192)
          raw += String.fromCharCode(...piece.subarray(i, i + 8192));
        await desktop!.WriteLocalSaveChunk(handle, btoa(raw));
      }
      return desktop!.FinishLocalSave(handle);
    },
    // Safe after a finished save too.
    cancel: () => desktop!.CancelLocalSave(handle),
  };
}

async function images(job: ExportJob) {
  let tree: Subtree | undefined;
  if (job.tree) tree = await request("wiki/pages/" + job.id + "/subtree");
  const zip = !!tree?.is_tree;
  const single = tree ? tree.pages[0].file_stem : safeName(job.title);
  const out = await target(zip ? tree!.zip_name : single + ".png", zip);
  if (!out) return "";
  try {
    job.signal.throwIfAborted();
    const pages: (PngPage & { rel_dir?: string; file_stem?: string })[] =
      tree?.pages ?? [await request("wiki/pages/" + job.id)];
    const entries: ZipEntry[] = [];
    let total = 0;
    // Drawing is nine tenths of the work, the zip and the write the rest.
    for (const [i, page] of pages.entries()) {
      job.progress({
        text:
          pages.length > 1
            ? `이미지 변환 중 (${i + 1} / ${pages.length}) · ${page.title}`
            : "이미지 변환 중",
        percent: Math.round((i * 90) / pages.length),
        current: i + 1,
        total: pages.length,
      });
      const data = await pagePng(page, job.titles, job.signal);
      job.signal.throwIfAborted();
      total += data.length;
      if (total > 200 * 1024 * 1024)
        throw new Error("내보내기 용량 한도(200MB)를 초과했습니다.");
      if (!zip) {
        job.progress({ text: "저장하는 중…", percent: 95 });
        return await out.write(data);
      }
      entries.push({
        path: page.rel_dir + "/" + page.file_stem + ".png",
        data,
        mtime: new Date(page.updated_at),
      });
    }
    job.progress({
      text: "압축하여 저장하는 중…",
      percent: 95,
      current: pages.length,
      total: pages.length,
    });
    return await out.write(buildZip(entries));
  } finally {
    await out.cancel();
  }
}

// Resolves to the saved file's name, or "" when the user cancelled.
export async function exportWiki(job: ExportJob): Promise<string> {
  try {
    return await (job.format === "png" ? images(job) : fromServer(job));
  } catch (e) {
    if (job.signal.aborted) return "";
    throw e;
  }
}
