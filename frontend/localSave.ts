// Saving bytes made in this window: a dialog and chunks on the desktop, an
// ordinary download in a browser. Nothing goes through the server.
import { desktop } from "./transport";

const kinds = {
  png: ["PNG 이미지 (*.png)", "image/png"],
  zip: ["ZIP 압축 파일 (*.zip)", "application/zip"],
  json: ["JSON 파일 (*.json)", "application/json;charset=utf-8"],
  csv: ["CSV 파일 (*.csv)", "text/csv;charset=utf-8"],
} as const;

export function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Returns undefined when the user closed the desktop's dialog.
export async function saveTarget(name: string, kind: keyof typeof kinds) {
  const [label, type] = kinds[kind];
  if (!desktop)
    return {
      write: async (data: Uint8Array) => {
        download(name, new Blob([data as BlobPart], { type }));
        return name;
      },
      cancel: async () => {},
    };
  const handle = await desktop.BeginLocalSave(name, label, "*." + kind);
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

// percent is left out while the total is unknown (an indeterminate bar).
export type ExportProgress = {
  text: string;
  percent?: number;
  current?: number;
  total?: number;
};
// A document the server builds: the desktop streams it to the chosen file, a
// browser downloads it. Returns its name, or "" when the dialog was closed.
export async function serverFile({
  path,
  native,
  fallback,
  signal,
  progress,
}: {
  path: string;
  native: (key: string) => Promise<string>;
  fallback: string;
  signal: AbortSignal;
  progress: (p: ExportProgress) => void;
}) {
  if (desktop) {
    const key = "export-" + crypto.randomUUID();
    const cancel = () => void desktop!.CancelTransfer(key);
    signal.addEventListener("abort", cancel);
    // The server builds first (nothing to count), then the bytes stream in.
    const poll = setInterval(async () => {
      try {
        const n = await desktop!.Progress(key);
        if (signal.aborted) return;
        progress(
          n > 0
            ? { text: "저장하는 중 · " + n + "%", percent: n }
            : { text: "문서를 만드는 중…" },
        );
      } catch {}
    }, 150);
    try {
      return await native(key);
    } finally {
      clearInterval(poll);
      signal.removeEventListener("abort", cancel);
    }
  }
  const res = await fetch("/api/v1/" + path, { signal });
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
      progress(
        size
          ? { text: "내려받는 중 · " + n + "%", percent: n }
          : { text: "내려받는 중…" },
      );
    }
  } else parts.push(await res.blob());
  download(name, new Blob(parts, { type: res.headers.get("Content-Type") ?? "" }));
  return name;
}
