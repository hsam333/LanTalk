// Saving bytes made in this window: a dialog and chunks on the desktop, an
// ordinary download in a browser. Nothing goes through the server.
import { desktop } from "./transport";

const kinds = {
  png: ["PNG 이미지 (*.png)", "image/png"],
  zip: ["ZIP 압축 파일 (*.zip)", "application/zip"],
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
