import { Copy, Check, X } from "lucide-react";
import { Photo, ProfileFields } from "./profiles";
import { Form, Modal, Segments, useConfirm, Toast } from "./ui";
import React, { memo, useEffect, useState } from "react";
import Markdown from "react-markdown";
import { useCopy } from "./copy";
import { ChatLink, plainLinks, splitLinks } from "./links";
import { pref, alertSound } from "./settings";
import { NewPassword, fields } from "./password";
import {
  desktop,
  request,
  roomLevel,
  type Channel,
  type NotifyLevel,
  type Profile,
} from "./transport";

const plugins = [plainLinks];
// "_" or "#" inside an address is not formatting.
const withoutLinks = (text: string) =>
  splitLinks(text)
    .map((p) => (p.href ? "" : p.text))
    .join("");

// Keep remote resources and HTML inert, including in the privileged WebView.
export const MessageText = memo(function MessageText({
  text,
}: {
  text: string;
}) {
  if (!/[#*_~\x60<>\[\]\\]|^(?:>|[-+] |\d+\. )/m.test(withoutLinks(text)))
    return (
      <>
        {splitLinks(text).map((p, i) =>
          p.href ? (
            <ChatLink key={i} href={p.href}>
              {p.text}
            </ChatLink>
          ) : (
            p.text
          ),
        )}
      </>
    );
  return (
    <div className="chatMarkdown">
      <Markdown
        remarkPlugins={plugins}
        components={{
          pre: ({ children }) => (
            <div className="codeBlock">
              <CopyButton
                text={String(
                  (children as React.ReactElement<{ children: string }>).props
                    .children,
                )}
                code
              />
              <pre>{children}</pre>
            </div>
          ),
          img: ({ alt }) => <span>[이미지 · {alt || "자동 표시 안 함"}]</span>,
          // The real address stays in sight when the label says otherwise.
          a: ({ children, href }) => {
            const body = (
              <>
                {children}
                {href && href !== children && " (" + href + ")"}
              </>
            );
            return href && /^(?:https?|ftp|mailto):/i.test(href) ? (
              <ChatLink href={href}>{body}</ChatLink>
            ) : (
              <span>{body}</span>
            );
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});

const rank = { off: 0, direct: 1, all: 2 } as const;
// The global setting is the ceiling: whichever is stricter applies.
export function effectiveNotify(
  globalScope: NotifyLevel,
  level: NotifyLevel,
): NotifyLevel {
  return rank[globalScope] <= rank[level] ? globalScope : level;
}
export function notify(previous: Channel[], next: Channel[], selected: string) {
  const scope = pref("scope") as NotifyLevel;
  if (scope === "off") return;
  const before = new Map(previous.map((c) => [c.id, c]));
  const changed = next.filter((c) => {
    const old = before.get(c.id);
    const level = effectiveNotify(scope, roomLevel(c));
    if (
      level === "off" ||
      c.joined_seq === null ||
      (c.id === selected && document.hasFocus() && !document.hidden)
    )
      return false;
    return (
      c.mentions > (old?.mentions || 0) ||
      ((level === "all" || c.type === "D") && c.unread > (old?.unread || 0))
    );
  });
  if (!changed.length) return;
  // One alert: a mention first, then whichever room spoke last.
  const called = (c: Channel) =>
    Number(c.mentions > (before.get(c.id)?.mentions || 0));
  const room = changed.sort(
    (a, b) => called(b) - called(a) || b.last_post_at - a.last_post_at,
  )[0].id;
  alertSound();
  if (desktop) {
    void desktop.NotifyChannel(room).catch(() => {});
    return;
  }
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      const n = new Notification("랜톡", {
        body: "새 메시지가 있습니다.",
        tag: "local-messenger",
        icon: "/favicon.ico",
        silent: true,
      });
      n.onclick = () => {
        window.focus();
        window.dispatchEvent(
          new CustomEvent("lm-open-channel", { detail: room }),
        );
        n.close();
      };
    } catch {
      /* unread badge remains available */
    }
  }
}
type Member = Profile & {
  role: string;
  is_active: boolean;
  is_root: boolean;
  created_at: number;
};
export function Accounts({ me }: { me: string }) {
  const { ask, dialog } = useConfirm();
  const [list, set] = useState<Member[]>([]),
    [form, pick] = useState<{
      kind: "create" | "rename" | "reset";
      member?: Member;
    }>(),
    [query, search] = useState(""),
    [filter, limit] = useState("all"),
    [order, sort] = useState("name"),
    [err, fail] = useState(""),
    [busy, wait] = useState(false),
    [info, notice] = useState("");
  async function refresh() {
    set(await request("admin/users"));
  }
  useEffect(() => {
    void refresh().catch((e) => notice(String(e)));
  }, []);
  async function update(m: Member, password?: string, role?: string) {
    ask({
      title: "계정 관리",
      detail:
        m.display_name +
        " 계정의 " +
        (role
          ? role === "admin"
            ? "관리자 권한을 부여"
            : "관리자 권한을 해제"
          : password
            ? "임시 비밀번호를 설정"
            : m.is_active
              ? "사용을 중지"
              : "사용을 허용") +
        "할까요?",
      action: async () => {
        wait(true);
        notice("");
        try {
          await request(
            "admin/users/" +
              m.id +
              (role ? "/role" : password ? "/reset-password" : "/status"),
            password ? "POST" : "PATCH",
            role
              ? { role }
              : password
                ? { Password: password }
                : { Active: !m.is_active },
          );
          pick(undefined);
          await refresh();
          notice("변경했습니다.");
        } catch (e) {
          if (form) fail(String(e));
          else notice(String(e));
        } finally {
          wait(false);
        }
      },
    });
  }

  function open(kind: "create" | "rename" | "reset", member?: Member) {
    fail("");
    notice("");
    pick({ kind, member });
  }
  async function submit(data: FormData) {
    if (!form || busy) return;
    const { kind, member } = form;
    fail("");
    try {
      const values = fields(data);
      if (kind === "reset")
        return await update(member!, String(values.Password));
      wait(true);
      if (kind === "create") await request("admin/users", "POST", values);
      else
        await request(
          "admin/users/" + member!.id + "/profile",
          "PATCH",
          values,
        );
      pick(undefined);
      await refresh();
      notice(
        kind === "create"
          ? "계정을 만들었습니다."
          : "계정 정보를 저장했습니다.",
      );
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  const active = list.filter((m) => m.is_active).length;
  const visible = list
    .filter(
      (m) =>
        (filter === "all" ||
          m.role === filter ||
          (m.is_active ? "active" : "paused") === filter) &&
        (m.display_name + " @" + m.username)
          .normalize()
          .toLowerCase()
          .includes(query.trim().normalize().toLowerCase()),
    )
    .sort(
      (a, b) =>
        (order === "recent" ? b.created_at - a.created_at : 0) ||
        a.display_name.localeCompare(b.display_name, "ko") ||
        a.username.localeCompare(b.username),
    );
  const title =
    form?.kind === "create"
      ? "새 계정 만들기"
      : form?.kind === "rename"
        ? "정보 수정"
        : "비밀번호 초기화";
  return (
    <section className="accounts">
      <div className="adminLine">
        <h3>계정 관리</h3>
        <button
          className="solid"
          disabled={busy}
          onClick={() => open("create")}
        >
          + 새 계정 만들기
        </button>
      </div>
      <small>
        전체 {list.length} · 활성 {active} · 중지 {list.length - active} ·
        관리자 {list.filter((m) => m.role === "admin").length}
      </small>
      <div className="adminLine">
        <input
          aria-label="계정 검색"
          placeholder="이름 · 아이디 검색"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Segments
          label="계정 정렬"
          value={order}
          choices={{ name: "이름순", recent: "최근 가입순" }}
          onChange={sort}
        />
      </div>
      <div className="adminLine">
        <Segments
          label="계정 필터"
          value={filter}
          choices={{
            all: "전체",
            admin: "관리자",
            member: "일반",
            active: "활성",
            paused: "중지",
          }}
          onChange={limit}
        />
        {info && <small role="status">{info}</small>}
      </div>
      <div className="adminList">
        <div className="stretchBody">
          {visible.map((m) => (
            <div className="accountRow" key={m.id}>
              <Photo id={m.id} name={m.display_name} />
              <div
                className="accountInfo"
                title={m.display_name + " @" + m.username}
              >
                <div>
                  <b>{m.display_name}</b> <span>@{m.username}</span>
                </div>
                <div>
                  <small>
                    {m.is_root
                      ? "최초 관리자"
                      : m.role === "admin"
                        ? "관리자"
                        : "일반"}
                  </small>
                  <small data-active={m.is_active}>
                    {m.is_active ? "활성" : "중지"}
                  </small>
                  <time title="가입일">
                    {new Date(m.created_at * 1000)
                      .toLocaleDateString("ko-KR", {
                        year: "numeric",
                        month: "2-digit",
                        day: "2-digit",
                      })
                      .replaceAll(" ", "")}
                  </time>
                </div>
              </div>
              <div className="accountActions">
                <button disabled={busy} onClick={() => open("rename", m)}>
                  정보 수정
                </button>
                {!m.is_root && (
                  <>
                    <button
                      disabled={busy}
                      onClick={() =>
                        update(
                          m,
                          undefined,
                          m.role === "admin" ? "member" : "admin",
                        )
                      }
                    >
                      {m.role === "admin" ? "일반 전환" : "관리자 지정"}
                    </button>
                    {m.id !== me && (
                      <>
                        <button disabled={busy} onClick={() => update(m)}>
                          {m.is_active ? "비활성화" : "활성화"}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => open("reset", m)}
                        >
                          비밀번호 초기화
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
          {!visible.length && <p>표시할 계정이 없습니다.</p>}
        </div>
      </div>
      {form && (
        <Modal label={title} close={() => pick(undefined)}>
          <header>
            <h3>{title}</h3>
            <button type="button" data-dismiss aria-label="창 닫기">
              <X />
            </button>
          </header>
          {form.member && <p>@{form.member.username}</p>}
          <Form onSubmit={(e) => void submit(new FormData(e.currentTarget))}>
            {form.kind === "create" && (
              <label>
                아이디
                <input
                  name="Username"
                  required
                  pattern="[a-zA-Z0-9_.\-]{1,48}"
                />
              </label>
            )}
            {form.kind !== "reset" && (
              <label>
                표시 이름
                <input
                  name="DisplayName"
                  required
                  maxLength={48}
                  defaultValue={form.member?.display_name}
                />
              </label>
            )}
            {form.kind !== "reset" && (
              <ProfileFields
                email={form.member?.email}
                birthday={form.member?.birthday}
                group={form.member?.user_group}
              />
            )}
            {form.kind !== "rename" && (
              <NewPassword
                label={
                  form.kind === "create" ? "임시 비밀번호" : "새 임시 비밀번호"
                }
              />
            )}
            {err && (
              <p role="alert" className="warning">
                {err}
              </p>
            )}
            <div className="formActions">
              <button type="button" className="outline" data-dismiss>
                취소
              </button>
              <button className="solid" disabled={busy}>
                {form.kind === "create"
                  ? "만들기"
                  : form.kind === "rename"
                    ? "저장"
                    : "초기화 적용"}
              </button>
            </div>
          </Form>
        </Modal>
      )}
      {dialog}
    </section>
  );
}
export function CopyButton({
  text,
  code = false,
  label,
}: {
  text: string;
  code?: boolean;
  label?: string;
}) {
  const { note, copy } = useCopy("복사했습니다.");
  return (
    <>
      <button
        aria-label={label || (code ? "코드 복사" : "메시지 복사")}
        onClick={() => void copy(text)}
      >
        {note?.ok ? <Check className="copied" /> : <Copy />}
        {label}
      </button>
      {note && <Toast key={note.time} text={note.text} />}
    </>
  );
}
