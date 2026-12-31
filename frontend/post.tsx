import React, { memo, useEffect, useRef } from "react";
import {
  Bell,
  Bookmark,
  Bot,
  ListTodo,
  MessageCircle,
  Pencil,
  Pin,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { Attachments } from "./extras";
import { CopyButton, MessageText } from "./phase4";
import { Person, Photo } from "./profiles";
import { PollSlot, PollText } from "./pollsNotices";
import type { DraftState } from "./drafts";
import type { Post } from "./transport";

const clock12 = new Intl.DateTimeFormat("ko-KR", {
    hour12: true,
    hour: "numeric",
    minute: "2-digit",
  }),
  clock24 = new Intl.DateTimeFormat("ko-KR", {
    hour12: false,
    hour: "numeric",
    minute: "2-digit",
  });

// The emoji row of one post. It takes the focus when it opens and closes on a
// press anywhere else (the post's own reaction button toggles it itself).
function ReactionChips({
  close,
  react,
}: {
  close: () => void;
  react: (value: string) => void;
}) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.querySelector("button")?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      const t = e.target;
      if (
        !(t instanceof Element) ||
        box.current?.contains(t) ||
        t.closest('button[aria-label="반응"]')
      )
        return;
      close();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, []);
  return (
    <section className="chips" ref={box}>
      {["👍", "❤️", "✅", "👏", "😂", "👀"].map((v) => (
        <button key={v} onClick={() => react(v)}>
          {v}
        </button>
      ))}
    </section>
  );
}

// The edit box shows the whole message, up to the height its style allows.
const fit = (el: HTMLTextAreaElement | null) => {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = el.scrollHeight + 2 + "px";
};
const isPoll = (p: Post) =>
  p.post_type === "" && p.message.startsWith("[투표] ");

export type PostActions = {
  write: (value: string) => void;
  cancel: () => void;
  save: (p: Post) => void;
  remove: (p: Post) => void;
  edit: (p: Post, inThread: boolean) => void;
  decorate: (p: Post, emoji?: string) => void;
  pick: (key: string) => void;
  openThread: (id: string) => void;
  readMention: (p: Post) => void;
  remind: (p: Post) => void;
  todo: (p: Post) => void;
  bookmark: (p: Post) => void;
};

// Everything a row shows comes in as a plain value, and everything it does goes
// through one stable reference, so a new message redraws only itself.
export const PostRow = memo(function PostRow({
  p,
  me,
  inThread,
  half,
  highlighted,
  draft,
  busy,
  picking,
  reacting,
  unsent,
  admin = false,
  act,
}: {
  p: Post;
  me: string;
  inThread: boolean;
  // The 12-hour clock setting.
  half: boolean;
  highlighted: boolean;
  // The edited text, only while this row is being edited.
  draft?: string;
  busy: boolean;
  picking: boolean;
  // What is on its way to the server: an emoji, or "pin".
  reacting: string;
  unsent: DraftState;
  // An admin may delete a webhook's post.
  admin?: boolean;
  act: React.RefObject<PostActions>;
}) {
  if (p.post_type === "system")
    return (
      <div className="systemPost">
        <span>{p.message}</span>
      </div>
    );
  const count = inThread ? 0 : p.reply_count;
  const bot = !!p.webhook_name;
  const mine = p.user_id === me && !bot;
  const key = p.id + inThread;
  const words = (
    <MessageText
      text={
        p.message || (!p.files.length ? "첨부파일이 삭제되었습니다." : "")
      }
    />
  );
  // Only a poll's row listens to the polls.
  const text = isPoll(p) ? <PollText postId={p.id}>{words}</PollText> : words;
  const react = (value: string) => {
    act.current.pick("");
    act.current.decorate(p, value);
  };
  return (
    <div
      tabIndex={-1}
      data-post={p.id}
      className={"post" + (highlighted ? " highlighted" : "")}
    >
      {bot ? (
        <span className="botAvatar" aria-hidden="true">
          <Bot />
        </span>
      ) : (
        <Person id={p.user_id}>
          <Photo id={p.user_id} name={p.display_name} />
        </Person>
      )}
      <div className="body">
        {bot ? (
          <>
            <b>{p.webhook_name}</b> <em className="botBadge">봇</em>
          </>
        ) : (
          <Person id={p.user_id}>
            <b>{p.display_name}</b>
          </Person>
        )}{" "}
        <time>
          {(half ? clock12 : clock24).format(p.created_at)}
          {p.edit_at && !p.delete_at ? " · 수정됨" : ""}
        </time>
        {!p.delete_at && mine && draft !== undefined ? (
          <div className="inlineEdit">
            <textarea
              aria-label="메시지 수정"
              autoFocus
              ref={fit}
              value={draft}
              onInput={(e) => fit(e.currentTarget)}
              onChange={(e) => act.current.write(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  act.current.cancel();
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  act.current.save(p);
                }
              }}
            />
            <button className="outline" onClick={() => act.current.cancel()}>
              취소
            </button>
            <button
              disabled={busy || !draft.trim()}
              className="solid"
              onClick={() => act.current.save(p)}
            >
              저장
            </button>
          </div>
        ) : (
          <div className={p.delete_at ? "deleted" : "text"}>
            {p.delete_at ? (
              "삭제된 메시지입니다."
            ) : (
              text
            )}
          </div>
        )}
        {!p.delete_at && (
          <>
            {isPoll(p) && <PollSlot postId={p.id} />}
            <Attachments files={p.files} />{" "}
            <section className="chips">
              {!!p.is_pinned && (
                <small>
                  <Pin /> 고정됨
                </small>
              )}
              {!!p.mentioned && (
                <button onClick={() => act.current.readMention(p)}>
                  @ 멘션 읽음 처리
                </button>
              )}
              {[...new Set(p.reactions.map((r) => r.emoji))].map((value) => (
                <button
                  key={value}
                  data-reacting={reacting === value ? "yes" : undefined}
                  aria-pressed={p.reactions.some(
                    (r) => r.user === me && r.emoji === value,
                  )}
                  onClick={() => react(value)}
                >
                  {value} {p.reactions.filter((r) => r.emoji === value).length}
                </button>
              ))}
            </section>
            {picking && (
              <ReactionChips close={() => act.current.pick("")} react={react} />
            )}
          </>
        )}
        {(count > 0 || (!!unsent && !p.delete_at)) && (
          <button
            onClick={() => act.current.openThread(p.id)}
            className={"replies" + (unsent === "failed" ? " unsent" : "")}
          >
            <MessageCircle />
            {count > 0 && "답글 " + count + "개"}
            {unsent &&
              (count > 0 ? " · " : "") +
                (unsent === "failed" ? "답글 전송 실패" : "답글 작성 중")}
          </button>
        )}
      </div>
      {!p.delete_at && (
        <div className="tools">
          {p.message && <CopyButton text={p.message} />}
          <button
            aria-label="반응"
            onClick={() => act.current.pick(picking ? "" : key)}
          >
            <SmilePlus />
          </button>
          <button
            aria-label={p.is_pinned ? "고정 해제" : "고정"}
            data-reacting={reacting === "pin" ? "yes" : undefined}
            aria-pressed={!!p.is_pinned}
            disabled={!!reacting}
            onClick={() => act.current.decorate(p)}
          >
            <Pin />
          </button>
          <button aria-label="리마인더" onClick={() => act.current.remind(p)}>
            <Bell />
          </button>
          <button aria-label="북마크" onClick={() => act.current.bookmark(p)}>
            <Bookmark />
          </button>
          <button
            aria-label="할 일로 등록"
            onClick={() => act.current.todo(p)}
          >
            <ListTodo />
          </button>
          {!inThread && (
            <button
              aria-label="답글 달기"
              onClick={() => act.current.openThread(p.id)}
            >
              <MessageCircle />
            </button>
          )}
          {bot && admin && (
            <button aria-label="삭제" onClick={() => act.current.remove(p)}>
              <Trash2 />
            </button>
          )}
          {mine && (
            <>
              <button
                aria-label="수정"
                onClick={() => act.current.edit(p, inThread)}
              >
                <Pencil />
              </button>
              <button aria-label="삭제" onClick={() => act.current.remove(p)}>
                <Trash2 />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
});
