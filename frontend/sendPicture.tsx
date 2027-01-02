import React, { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { message } from "./hubParts";
import { RoomTargets } from "./popup";
import { request, upload, type Channel, type FileMeta } from "./transport";
import { Modal } from "./ui";

// The way from the whiteboard and the diagram window into a conversation.

// Sends the picture as an ordinary message with one attachment.
export function SendPicture({
  noun,
  object,
  title,
  rooms,
  start,
  picture,
  close,
  done,
}: {
  // What it is, for the file name and the message, and with its object marker.
  noun: string;
  object: string;
  title: string;
  rooms: Channel[];
  start: string;
  picture: () => Promise<Blob>;
  close: () => void;
  done: () => void;
}) {
  const [chosen, pick] = useState(start);
  const [busy, setBusy] = useState(false);
  const [pct, show] = useState(0);
  const [err, fail] = useState("");
  const target = rooms.find((c) => c.id === chosen);
  const stop = useRef(new AbortController());
  // A second try at the same room repeats the same message with the same file,
  // so one that got through without its answer is not posted twice.
  const held = useRef<{ cid: string; key: string; file?: FileMeta } | null>(null);
  function discard() {
    const file = held.current?.file;
    held.current = null;
    // Refused by the server once the file belongs to a message.
    if (file) void request("files/" + file.id, "DELETE").catch(() => {});
  }
  useEffect(
    () => () => {
      stop.current.abort();
      discard();
    },
    [],
  );
  async function send() {
    if (!target || busy) return;
    setBusy(true);
    show(0);
    fail("");
    try {
      if (held.current?.cid !== target.id) {
        discard();
        held.current = { cid: target.id, key: crypto.randomUUID() };
      }
      const job = held.current!;
      job.file ??= await upload(
        target.id,
        new File([await picture()], noun + "-" + Date.now() + ".png", { type: "image/png" }),
        stop.current.signal,
        show,
      );
      await request("channels/" + target.id + "/posts", "POST", {
        message: noun + ": " + title,
        client_request_id: job.key,
        file_ids: [job.file.id],
      });
      held.current = null;
      done();
    } catch (e) {
      if (stop.current.signal.aborted) return;
      fail(message(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      label="채팅에 보내기"
      title="채팅에 보내기"
      className="panel chatExtra"
      close={close}
      guard={() => !busy}
      foot={
        <>
          {err ? (
            <small role="alert" className="footNote refused">{err}</small>
          ) : (
            busy && <small role="status" className="footNote">보내는 중 {pct}%</small>
          )}
          <button type="button" data-dismiss disabled={busy}>취소</button>
          <button type="button" className="solid" disabled={!target || busy} onClick={() => void send()}>
            <Send /> 보내기
          </button>
        </>
      }
    >
      <p>‘{title}’ {object} PNG 이미지로 보냅니다.</p>
      <RoomTargets rooms={rooms} chosen={chosen} pick={(id) => !busy && pick(id)} />
    </Modal>
  );
}
