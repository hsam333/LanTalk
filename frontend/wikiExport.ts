// Saving wiki pages as files. The server builds Word, Excel, text and Markdown;
// images are drawn here because only the browser can render a page.
import { buildZip, type ZipEntry } from "./wikiZip";
import { pagePng, type PngPage } from "./wikiPng";
import { saveTarget, serverFile, type ExportProgress } from "./localSave";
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
export type { ExportProgress };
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

function fromServer(job: ExportJob) {
  const { id, format, tree } = job;
  const fallback = safeName(job.title) + (tree ? ".zip" : "." + format);
  return serverFile({
    path:
      "wiki/pages/" + id + "/export?format=" + format + "&tree=" + (tree ? 1 : 0),
    native: (key) => desktop!.ExportWiki(id, format, tree, fallback, key),
    fallback,
    signal: job.signal,
    progress: job.progress,
  });
}

async function images(job: ExportJob) {
  let tree: Subtree | undefined;
  if (job.tree) tree = await request("wiki/pages/" + job.id + "/subtree");
  const zip = !!tree?.is_tree;
  const single = tree ? tree.pages[0].file_stem : safeName(job.title);
  // Asked before any drawing, so that cancelling there costs nothing.
  const out = await saveTarget(
    zip ? tree!.zip_name : single + ".png",
    zip ? "zip" : "png",
  );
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
