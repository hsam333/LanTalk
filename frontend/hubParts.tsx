import React, { useRef, useState } from "react";
import { Send } from "lucide-react";
import type { Channel } from "./transport";
import { serverFile, type ExportProgress } from "./localSave";
import { Meter } from "./motion";
import { RoomTargets } from "./popup";
import { Modal } from "./ui";

// What the editors of the work hub share: the line of news at the bottom, the
// Word download behind it and the question of where to share something.

export const message = (e: unknown) =>
  e instanceof TypeError && /fetch/i.test(e.message)
    ? "서버에 연결할 수 없습니다. 연결된 뒤 다시 시도하세요."
    : e instanceof Error
      ? e.message
      : String(e);

// Calendar days are Korean days, as in the calendar window.
export const todayText = () =>
  new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);

export type Note = {
  text: string;
  bad?: boolean;
  action?: [string, () => void];
};
export function NoteBar({
  note,
  progress,
  cancel,
  clear,
}: {
  note?: Note;
  // A download that is running; it takes the place of the note.
  progress?: ExportProgress;
  cancel: () => void;
  clear: () => void;
}) {
  if (progress)
    return (
      <div className="hubNote" role="status">
        <span>{progress.text}</span>
        {progress.percent !== undefined && <Meter value={progress.percent} />}
        <button type="button" onClick={cancel}>
          취소
        </button>
      </div>
    );
  return (
    note && (
      <div
        className="hubNote"
        role={note.bad ? "alert" : "status"}
        data-bad={note.bad || undefined}
      >
        <span>{note.text}</span>
        {note.action && (
          <button type="button" onClick={note.action[1]}>
            {note.action[0]}
          </button>
        )}
        <button type="button" onClick={clear}>
          닫기
        </button>
      </div>
    )
  );
}

// A Word file built by the server, with its progress in the note bar.
export function useWordFile(say: (note?: Note) => void) {
  const [progress, step] = useState<ExportProgress>();
  const stop = useRef<AbortController>(undefined);
  async function save({
    path,
    prefix,
    title,
    native,
  }: {
    path: string;
    prefix: string;
    title: string;
    // Undefined in an app that is older than the feature.
    native: ((name: string, key: string) => Promise<string>) | undefined;
  }) {
    const ctl = new AbortController();
    stop.current = ctl;
    say(undefined);
    step({ text: "문서를 만드는 중…" });
    const fallback =
      prefix +
      (title.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").slice(0, 80) || "문서") +
      ".docx";
    try {
      const name = await serverFile({
        path,
        native: async (key) => {
          if (!native) throw Error("앱을 업데이트한 뒤 사용할 수 있습니다.");
          return native(fallback, key);
        },
        fallback,
        signal: ctl.signal,
        progress: step,
      });
      if (name) say({ text: `‘${name}’ 파일로 저장했습니다.` });
    } catch (e) {
      say(
        ctl.signal.aborted
          ? { text: "저장을 취소했습니다." }
          : { text: message(e), bad: true },
      );
    } finally {
      step(undefined);
    }
  }
  return { progress, save, cancel: () => stop.current?.abort() };
}

// Something personal goes to a conversation that the user picks.
export function ShareDialog({
  children,
  rooms,
  close,
  send,
}: {
  // What will be posted, and what stays private.
  children: React.ReactNode;
  rooms: Channel[];
  close: () => void;
  send: (to: string, id: string) => Promise<void>;
}) {
  const [to, pick] = useState(""),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  // The same id for a repeated press, so that one message is posted at most.
  const id = useRef(crypto.randomUUID());
  async function go() {
    wait(true);
    fail("");
    try {
      await send(to, id.current);
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal
      label="채팅 공유"
      className="panel chatExtra"
      close={close}
      title="채팅 공유"
      foot={
        <>
          {err && (
            <small role="alert" className="footNote refused">
              {err}
            </small>
          )}
          <button type="button" data-dismiss disabled={busy}>
            취소
          </button>
          <button
            type="button"
            className="solid"
            disabled={!to || busy}
            onClick={() => void go()}
          >
            <Send /> 공유
          </button>
        </>
      }
    >
      <p>{children}</p>
      <RoomTargets
        rooms={rooms}
        chosen={to}
        pick={(room) => {
          if (busy) return;
          pick(room);
          id.current = crypto.randomUUID();
        }}
      />
    </Modal>
  );
}
