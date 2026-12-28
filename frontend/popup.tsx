import React, { useEffect, useRef, useState } from "react";
import { Failure, generation, reconnect } from "./transport";

// Browser counterpart of the desktop window lock: one named window per tool.
// An open window keeps its state and only comes forward.
export function openPopup(
  mode: "wiki" | "calendar",
  width: number,
  height: number,
  blocked: () => void,
) {
  const url = "/?popout=" + mode;
  const win = window.open(
    "",
    "lantalk-" + mode,
    "popup,width=" + width + ",height=" + height,
  );
  if (!win) {
    blocked();
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.click();
    return;
  }
  if (!win.location.search.includes("popout=" + mode)) win.location.href = url;
  win.focus();
}

// One light loop per tool window. Chat history is never requested here.
// changed() runs after reconnecting and when channel data may have moved.
export function useSync(exit: () => void, changed: () => void) {
  const [offline, down] = useState(false);
  const notify = useRef(changed);
  notify.current = changed;
  useEffect(() => {
    let ended = false,
      timer = 0,
      retries = 0,
      running = false,
      version: number | undefined;
    async function tick() {
      running = true;
      let delay = 400;
      try {
        let current = await generation();
        if (current < 0) {
          if (ended) return;
          down(true);
          await reconnect();
          if (ended) return;
          current = await generation();
          version = undefined;
          notify.current();
        }
        if (ended) return;
        if (version !== undefined && current !== version) notify.current();
        version = current;
        down(false);
        retries = 0;
      } catch (e) {
        if (ended) return;
        if (e instanceof Failure && e.status === 401) {
          ended = true;
          exit();
          return;
        }
        down(true);
        delay =
          Math.min(15000, 500 * 2 ** Math.min(retries++, 5)) +
          Math.random() * 400;
      } finally {
        running = false;
        if (!ended) timer = window.setTimeout(tick, delay);
      }
    }
    function wake() {
      if (running || ended) return;
      clearTimeout(timer);
      retries = 0;
      void tick();
    }
    window.addEventListener("online", wake);
    window.addEventListener("lm-retry", wake);
    void tick();
    return () => {
      ended = true;
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      window.removeEventListener("lm-retry", wake);
    };
  }, []);
  return offline;
}
export function SyncState({ offline }: { offline: boolean }) {
  return (
    <span className="connection" role="status">
      <i className={offline ? "off" : ""} />
      <span>{offline ? "다시 연결하는 중" : "동기화됨"}</span>
    </span>
  );
}
export function OfflineBar({ offline }: { offline: boolean }) {
  return offline ? (
    <div className="warning">
      연결이 끊겼습니다. 자동으로 다시 연결합니다.
      <button onClick={() => window.dispatchEvent(new Event("lm-retry"))}>
        지금 다시 연결
      </button>
    </div>
  ) : null;
}
