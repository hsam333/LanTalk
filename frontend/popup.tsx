import React, { useEffect, useRef, useState } from "react";
import { Hash, LockKeyhole, UserRound } from "lucide-react";
import { ThemeToggle } from "./settings";
import { Failure, generation, reconnect, type Channel } from "./transport";

// The tools with a window of their own. Titles and sizes match the desktop's.
export const toolWindows = {
  wiki: { title: "공용 위키", width: 1140, height: 760 },
  calendar: { title: "팀 일정", width: 980, height: 680 },
  toolbox: { title: "미니 툴박스", width: 880, height: 680 },
  whiteboard: { title: "화이트보드", width: 1140, height: 760 },
};
export type ToolWindow = keyof typeof toolWindows;
export const isToolWindow = (mode: unknown): mode is ToolWindow =>
  typeof mode === "string" && Object.hasOwn(toolWindows, mode);

// Browser counterpart of the desktop window lock: one named window per tool.
// An open window keeps its state and only comes forward.
export function openPopup(mode: ToolWindow, blocked: () => void) {
  const { width, height } = toolWindows[mode];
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

// The top bar of the smaller tool windows, as tall as the wiki's.
export function ToolWinBar({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="toolWinBar">
      <strong>
        {icon}
        {title}
      </strong>
      {children}
      <ThemeToggle />
    </div>
  );
}

// Finds one of the joined conversations to send something to.
export function RoomTargets({
  rooms,
  chosen,
  pick,
}: {
  rooms: Channel[];
  chosen: string;
  pick: (id: string) => void;
}) {
  const [query, search] = useState("");
  const list = useRef<HTMLDivElement>(null);
  // The one chosen beforehand may be far down the list.
  useEffect(() => {
    list.current
      ?.querySelector("[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, []);
  const key = query.trim().normalize().toLowerCase();
  const matching = rooms.filter((c) =>
    c.name.normalize().toLowerCase().includes(key),
  );
  return (
    <>
      <input
        aria-label="대화 찾기"
        placeholder="채널 · 사용자 이름으로 찾기"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="wikiTargets" ref={list}>
        {matching.map((c) => (
          <button
            type="button"
            key={c.id}
            className="choice"
            aria-pressed={chosen === c.id}
            onClick={() => pick(c.id)}
          >
            {c.type === "D" ? (
              <UserRound aria-hidden="true" />
            ) : c.type === "P" ? (
              <LockKeyhole aria-hidden="true" />
            ) : (
              <Hash aria-hidden="true" />
            )}
            {c.name}
          </button>
        ))}
        {!rooms.length ? (
          <p>참여 중인 대화가 없습니다.</p>
        ) : (
          !matching.length && <p>찾는 대화가 없습니다.</p>
        )}
      </div>
    </>
  );
}
