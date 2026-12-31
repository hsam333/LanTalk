import React, { useEffect, useState } from "react";
import {
  X,
  ArrowUpRight,
  Pin,
  Users,
  LogOut,
  Star,
  Trash2,
  Pencil,
  Download,
} from "lucide-react";
import { ExportDialog } from "./chatExtras";
import { NotifySetting } from "./notifyMenu";
import {
  request,
  desktop,
  roomLevel,
  type Channel,
  type NotifyLevel,
  type Profile,
} from "./transport";
import { Photo, Person } from "./profiles";
import { Dot } from "./settings";
import { Modal, Form, Segments, useConfirm, Toast, menuPoint } from "./ui";

type Viewer = { Id: string; Role: string };
const manager = (c: Channel, u: Viewer) =>
  u.Id === c.creator_id || u.Role === "admin";
type Target = {
  id: string;
  joined: number | null;
  tab: "menu" | "members" | "settings";
  x?: number;
  y?: number;
};

export function useChannelActions(
  channels: Channel[],
  user: Viewer,
  online: Record<string, string>,
  refresh: () => void,
  report: (e: unknown) => void,
  togglePin: (c: Channel) => Promise<void>,
  setNotify: (c: Channel, level: NotifyLevel) => Promise<void>,
  toggleFavorite: (c: Channel) => Promise<void>,
) {
  const [target, set] = useState<Target>();
  const [note, say] = useState({ text: "", id: 0 });
  const [exporting, exportChat] = useState<Channel>();
  const channel = channels.find(
    (c) =>
      c.id === target?.id &&
      c.joined_seq !== null &&
      c.joined_seq === target.joined,
  );
  function show(c: Channel, event?: React.MouseEvent) {
    event?.preventDefault();
    event?.currentTarget instanceof HTMLElement && event.currentTarget.focus();
    set({
      id: c.id,
      joined: c.joined_seq,
      tab: event ? "menu" : "members",
      ...(event && menuPoint(event)),
    });
  }
  useEffect(() => {
    if (!channel) set(undefined);
  }, [channel]);
  return {
    show,
    close: () => set(undefined),
    ui: (
      <>
        {channel && target && (
          <ChannelActions
            key={channel.id + ":" + channel.joined_seq}
            {...{
              channel,
              target,
              set,
              user,
              online,
              refresh,
              report,
              togglePin,
              setNotify,
              toggleFavorite,
            }}
            toast={(text) => say({ text, id: Date.now() })}
            exportChat={exportChat}
          />
        )}
        {exporting && (
          <ExportDialog
            channel={exporting}
            close={() => exportChat(undefined)}
            done={(name) =>
              say({ text: "'" + name + "' 저장했습니다.", id: Date.now() })
            }
          />
        )}
        {note.text && <Toast key={note.id} text={note.text} />}
      </>
    ),
  };
}

function ChannelActions({
  channel: c,
  target,
  set,
  user,
  online,
  refresh,
  report,
  toast,
  exportChat,
  togglePin,
  setNotify,
  toggleFavorite,
}: {
  exportChat: (c: Channel) => void;
  toggleFavorite: (c: Channel) => Promise<void>;
  togglePin: (c: Channel) => Promise<void>;
  setNotify: (c: Channel, level: NotifyLevel) => Promise<void>;
  channel: Channel;
  target: Target;
  set: (v?: Target) => void;
  user: Viewer;
  online: Record<string, string>;
  refresh: () => void;
  report: (e: unknown) => void;
  toast: (s: string) => void;
}) {
  const [members, list] = useState<Profile[]>([]);
  const [people, all] = useState<Profile[]>([]);
  const [filter, query] = useState("");
  const [ready, loaded] = useState(false);
  const [busy, wait] = useState(false);
  const [err, error] = useState("");
  const [rev, reload] = useState(0);
  const { ask, dialog } = useConfirm();
  const path = "channels/" + c.id,
    canManage = manager(c, user),
    menu = target.tab === "menu";
  const close = () => set();
  const tab = (v: Target["tab"]) => {
    error("");
    set({ ...target, tab: v });
  };
  useEffect(() => {
    if (target.tab !== "members") return;
    let stale = false;
    loaded(false);
    Promise.all([request(path + "/members"), request("users")])
      .then(([m, p]) => {
        if (!stale) {
          list(m);
          all(p);
          loaded(true);
        }
      })
      .catch((e) => {
        if (!stale) error(String(e));
      });
    return () => {
      stale = true;
    };
  }, [path, c.latest_seq, target.tab, rev]);
  async function change(
    suffix: string,
    method: string,
    body: unknown,
    success: string,
    dismiss = false,
  ) {
    if (busy) return;
    wait(true);
    error("");
    try {
      await request(path + suffix, method, body);
      if (dismiss || menu) close();
      else reload((n) => n + 1);
      refresh();
      toast(success);
    } catch (e) {
      if (menu) {
        close();
        report(e);
      } else error(String(e));
    } finally {
      wait(false);
    }
  }
  function remove() {
    ask({
      title: "채널 삭제",
      detail:
        "‘" +
        c.name +
        "’ 채널과 모든 대화를 삭제합니다. 첨부파일은 기본적으로 보존되며 관리자만 열 수 있습니다.",
      option: "첨부파일도 함께 삭제 (복구 불가)",
      accept: "채널 삭제",
      action: (checked) =>
        void change(
          "",
          "DELETE",
          { delete_files: checked },
          "채널을 삭제했습니다.",
          true,
        ),
    });
  }
  function leave() {
    ask({
      title: "채널 나가기",
      detail:
        "‘" +
        c.name +
        "’ 채널에서 나갈까요?" +
        (c.type === "P" ? " 다시 초대되어도 이전 대화는 보이지 않습니다." : ""),
      accept: "나가기",
      action: () =>
        void change(
          "/members/" + user.Id,
          "DELETE",
          undefined,
          "채널에서 나왔습니다.",
          true,
        ),
    });
  }
  function pop() {
    close();
    if (desktop) void desktop.OpenChannelWindow(c.id, c.name).catch(report);
    else {
      const win = window.open(
        "/?popout=1&channel=" + encodeURIComponent(c.id),
        "_blank",
        "popup,width=460,height=680",
      );
      if (!win) report("새 창이 차단되었습니다. 팝업을 허용해 주세요.");
    }
  }
  const shown = (items: Profile[]) =>
    items.filter((p) =>
      (p.display_name + " " + p.username)
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  function rows(items: Profile[], joined: boolean) {
    if (!ready) return <p role="status">불러오는 중</p>;
    if (items.length && !shown(items).length)
      return <p role="status">찾는 사용자가 없습니다.</p>;
    return shown(items).map((p) => (
        <div className="memberRow" key={p.id}>
          <Dot state={online[p.id]} />
          <Person id={p.id}>
            <Photo id={p.id} name={p.display_name} />
            <span>
              {p.display_name}{" "}
              <small>
                · {p.username}
                {p.id === user.Id
                  ? " (나)"
                  : p.id === c.creator_id
                    ? " (개설자)"
                    : ""}
              </small>
            </span>
          </Person>
          {joined ? (
            canManage &&
            p.id !== user.Id && (
              <button
                disabled={busy}
                className="danger"
                onClick={() =>
                  ask({
                    title: "멤버 내보내기",
                    detail:
                      p.display_name +
                      " 님을 ‘" +
                      c.name +
                      "’ 채널에서 내보낼까요?",
                    action: () =>
                      void change(
                        "/members/" + p.id,
                        "DELETE",
                        undefined,
                        "멤버를 내보냈습니다.",
                      ),
                  })
                }
              >
                내보내기
              </button>
            )
          ) : (
            <button
              disabled={busy}
              className="outline"
              onClick={() =>
                change("/members", "POST", { user_id: p.id }, "초대했습니다.")
              }
            >
              초대
            </button>
          )}
        </div>
      ));
  }
  const memberIDs = new Set(members.map((p) => p.id));
  const available = people.filter((p) => !memberIDs.has(p.id));
  return (
    <>
      {menu ? (
        <Modal
          label={c.name + " 메뉴"}
          className="contextMenu"
          close={close}
          at={{ x: target.x!, y: target.y! }}
        >
          <button data-focus onClick={pop}>
            <ArrowUpRight />새 창에서 열기
          </button>
          <button
            disabled={busy}
            onClick={() => {
              close();
              void togglePin(c);
            }}
          >
            <Pin />
            {c.is_pinned ? "상단 고정 해제" : "상단 고정"}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              close();
              void toggleFavorite(c);
            }}
          >
            <Star />
            {c.is_favorite ? "즐겨찾기 해제" : "즐겨찾기 추가"}
          </button>
          <NotifySetting
            channel={c}
            direct={c.type === "D"}
            pick={(level) => {
              close();
              if (level !== roomLevel(c)) void setNotify(c, level);
            }}
          />
          <button
            onClick={() => {
              close();
              exportChat(c);
            }}
          >
            <Download />
            대화 기록 내보내기
          </button>
          {c.type !== "D" && (
            <>
              <hr />
              <button onClick={() => tab("members")}>
                <Users />
                {canManage ? "채널 관리" : "멤버 보기"}
              </button>
              {canManage && (
                <>
                  <button onClick={() => tab("settings")}>
                    <Pencil />
                    이름/설명 수정
                  </button>
                  <button className="danger" onClick={remove}>
                    <Trash2 />
                    채널 삭제
                  </button>
                </>
              )}
              <button onClick={leave}>
                <LogOut />
                채널 나가기
              </button>
            </>
          )}
        </Modal>
      ) : (
        <Modal
          key="manage"
          label="채널 관리"
          className="panel channelPanel"
          close={close}
        >
          <header>
            <strong>{c.name}</strong>
            <button data-dismiss aria-label="닫기" onClick={close}>
              <X />
            </button>
          </header>
          <Segments
            label="채널 관리"
            choices={{ members: "멤버 관리", settings: "채널 설정" }}
            value={target.tab}
            onChange={(v) => tab(v as Target["tab"])}
          />
          {target.tab === "members" ? (
            <>
              <input
                aria-label="멤버 검색"
                placeholder="이름이나 아이디로 찾기"
                value={filter}
                onChange={(e) => query(e.target.value)}
              />
              <h3>참여 멤버 · {ready ? members.length : "…"}</h3>
              {rows(members, true)}
              <h3>초대 가능 사용자 · {ready ? available.length : "…"}</h3>
              {rows(available, false)}
            </>
          ) : (
            <>
              {canManage ? (
                <Form
                  onSubmit={(e) =>
                    void change(
                      "",
                      "PATCH",
                      Object.fromEntries(new FormData(e.currentTarget)),
                      "채널 정보를 저장했습니다.",
                    )
                  }
                >
                  <label>
                    채널 이름
                    <input
                      required
                      name="name"
                      maxLength={64}
                      defaultValue={c.name}
                    />
                  </label>
                  <label>
                    설명
                    <input name="description" defaultValue={c.description} />
                  </label>
                  <div className="formActions">
                    <button disabled={busy} className="solid">
                      저장
                    </button>
                  </div>
                </Form>
              ) : (
                <p>{c.description || "등록된 설명이 없습니다."}</p>
              )}
              <div className="channelFooter">
                <button
                  className="outline"
                  disabled={busy}
                  onClick={leave}
                >
                  채널 나가기
                </button>
                {canManage && (
                  <button disabled={busy} className="danger" onClick={remove}>
                    채널 삭제
                  </button>
                )}
              </div>
            </>
          )}
          {err && (
            <p className="warning" role="alert">
              {err}
            </p>
          )}
        </Modal>
      )}
      {dialog}
    </>
  );
}
