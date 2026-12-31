import React, { useCallback, useEffect, useState } from "react";
import { Bot, KeyRound, Plus, Power, Trash2 } from "lucide-react";
import { useConfirm } from "./ui";
import { CopyButton } from "./phase4";
import { request, type Channel, type Webhook } from "./transport";

// Admin page for inbound webhooks: a script POSTs text to a private URL and the
// text appears in a channel under the bot's name. The URL holds the only copy
// of the token, so it is shown once, right after create or rotate.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = new Intl.DateTimeFormat("ko-KR", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// The origin works in a browser; desktop saves its connected server address.
const base = () => {
  if (/^https?:$/.test(location.protocol) && location.hostname !== "wails.localhost")
    return location.origin;
  const saved = localStorage.getItem("address")?.trim().replace(/\/+$/, "");
  return saved && /^https:\/\//.test(saved) ? saved : "https://<서버 주소>";
};

function Issued({ hook, close }: { hook: Webhook; close: () => void }) {
  const url = base() + (hook.url_path || "");
  const sample =
    "curl -k -X POST -H \"Content-Type: application/json\" -d '{\"text\":\"배포가 끝났습니다\"}' " +
    url;
  return (
    <section className="webhookIssued" role="status" aria-label="발급된 웹훅 주소">
      <strong>{hook.name} 웹훅 주소</strong>
      <small>이 주소는 지금 한 번만 표시됩니다. 복사해서 안전한 곳에 보관하세요.</small>
      <code data-testid="webhook-url">{url}</code>
      <div className="toolButtons">
        <CopyButton text={url} label="주소 복사" />
        <CopyButton text={sample} label="curl 예시 복사" />
        <button type="button" onClick={close}>
          닫기
        </button>
      </div>
      <pre className="webhookSample">{sample}</pre>
    </section>
  );
}

export function WebhooksAdmin() {
  const [hooks, set] = useState<Webhook[] | null>(null),
    [rooms, setRooms] = useState<Channel[]>([]),
    [channel, setChannel] = useState(""),
    [name, setName] = useState(""),
    [issued, setIssued] = useState<Webhook>(),
    [busy, wait] = useState(""),
    [err, fail] = useState("");
  const { ask, dialog } = useConfirm();
  const load = useCallback(async () => {
    try {
      set(await request("admin/webhooks"));
    } catch (e) {
      fail(message(e));
    }
  }, []);
  useEffect(() => {
    void load();
    request("channels")
      .then((all: Channel[]) =>
        setRooms(all.filter((c) => c.type !== "D" && c.joined_seq !== null)),
      )
      .catch(() => {});
  }, [load]);
  async function run(id: string, job: () => Promise<unknown>) {
    wait(id);
    fail("");
    try {
      await job();
      await load();
    } catch (e) {
      fail(message(e));
    } finally {
      wait("");
    }
  }
  return (
    <div className="webhooksAdmin">
      <h3>인바운드 웹훅</h3>
      <p>
        Jenkins, Git, 모니터링 스크립트 등이 채널로 메시지를 보낼 수 있게 합니다. 보낸 글에는
        봇 표시가 붙습니다.
      </p>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      {issued && <Issued hook={issued} close={() => setIssued(undefined)} />}
      <form
        className="webhookForm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!channel || !name.trim()) return fail("채널과 이름을 입력하세요.");
          void run("new", async () => {
            const made: Webhook = await request("admin/webhooks", "POST", {
              channel_id: channel,
              name: name.trim(),
            });
            setIssued(made);
            setName("");
          });
        }}
      >
        <div className="chipList" role="radiogroup" aria-label="웹훅 채널">
          {rooms.map((c) => (
            <button
              type="button"
              role="radio"
              aria-checked={channel === c.id}
              key={c.id}
              onClick={() => setChannel(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
        <label>
          웹훅 이름
          <input
            aria-label="웹훅 이름"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 빌드 알림"
          />
        </label>
        <button className="solid" disabled={busy === "new"}>
          <Plus />
          웹훅 만들기
        </button>
      </form>
      <ul className="extraList">
        {hooks?.map((h) => (
          <li key={h.id} data-failed={!h.is_active || undefined}>
            <b>
              <Bot />
              {h.name}
              {!h.is_active && " · 사용 중지"}
            </b>
            <small>
              # {h.channel_name} · 토큰 {h.token_prefix}… ·{" "}
              {h.last_used_at ? "최근 사용 " + when.format(h.last_used_at) : "사용 기록 없음"}
            </small>
            <div>
              <button
                type="button"
                disabled={busy === h.id}
                onClick={() =>
                  void run(h.id, () =>
                    request("admin/webhooks/" + h.id, "PATCH", {
                      is_active: !h.is_active,
                    }),
                  )
                }
              >
                <Power />
                {h.is_active ? "사용 중지" : "사용"}
              </button>
              <button
                type="button"
                disabled={busy === h.id}
                onClick={() =>
                  ask({
                    title: "토큰 재발급",
                    detail: "기존 주소는 즉시 사용할 수 없게 됩니다.",
                    action: () =>
                      run(h.id, async () => {
                        setIssued(
                          await request("admin/webhooks/" + h.id + "/rotate", "POST", {}),
                        );
                      }),
                  })
                }
              >
                <KeyRound />
                토큰 재발급
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy === h.id}
                onClick={() =>
                  ask({
                    title: "웹훅 삭제",
                    detail: "'" + h.name + "' 웹훅을 삭제할까요? 이미 올라온 글은 남습니다.",
                    action: () =>
                      run(h.id, () => request("admin/webhooks/" + h.id, "DELETE")),
                  })
                }
              >
                <Trash2 />
                삭제
              </button>
            </div>
          </li>
        ))}
      </ul>
      {hooks && !hooks.length && <p className="emptyState">만든 웹훅이 없습니다.</p>}
      {dialog}
    </div>
  );
}
