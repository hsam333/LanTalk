import { useEffect, useState } from "react";
import { desktop } from "./transport";

// Copies, and says so for two seconds.
export function useCopy(done: string) {
  const [note, set] = useState<{ time: number; text: string; ok: boolean }>();
  useEffect(() => {
    if (!note) return;
    const clear = () => {
      clearTimeout(timer);
      set(undefined);
    };
    const timer = setTimeout(clear, 2000);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [note]);
  async function copy(text: string) {
    try {
      if (desktop) {
        if (!(await (window as any).runtime.ClipboardSetText(text)))
          throw Error();
      } else await navigator.clipboard.writeText(text);
      set({ time: Date.now(), text: done, ok: true });
    } catch {
      set({
        time: Date.now(),
        text: "클립보드 권한을 확인하세요.",
        ok: false,
      });
    }
  }
  return { note, copy };
}
