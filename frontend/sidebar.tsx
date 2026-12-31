import React, { useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  Hash,
  LockKeyhole,
  Pencil,
  Pin,
  Plus,
  Search,
  Star,
  UserRound,
  X,
} from "lucide-react";
import { Photo, useProfiles } from "./profiles";
import { Dot } from "./settings";
import { Modal, menuPoint } from "./ui";
import { usePill } from "./motion";
import { draftMarks, readMarks, watchDrafts } from "./drafts";
import { NotifyIcon, NotifySetting } from "./notifyMenu";
import { Favorites, type RowDrag } from "./favorites";
import {
  desktop,
  request,
  roomLevel,
  type Channel,
  type NotifyLevel,
  type Profile,
} from "./transport";

// One rule for every unread count in the sidebar.
export const formatUnread = (n: number) => (n >= 100 ? "+99" : String(n));

type Props = {
  channels: Channel[];
  online: Record<string, string>;
  selected: string;
  quick: string;
  finding: boolean;
  finder: React.ReactNode;
  // Enter in the finder opens whatever matches first.
  pickFirst: React.MutableRefObject<() => void>;
  toggleFinder: () => void;
  open: (id: string) => void;
  start: (uid: string) => void;
  browse: (mode: "채널 만들기" | "채널 찾기") => void;
  menu: (channel: Channel, event: React.MouseEvent) => void;
  togglePin: (channel: Channel) => Promise<void>;
  toggleFavorite: (channel: Channel) => Promise<void>;
  setNotify: (channel: Channel, level: NotifyLevel) => Promise<void>;
  refresh: () => void;
  report: (err: unknown) => void;
};

export function Sidebar({
  channels,
  online,
  selected,
  quick,
  finding,
  finder,
  pickFirst,
  toggleFinder,
  open,
  start,
  browse,
  menu,
  togglePin,
  toggleFavorite,
  setNotify,
  refresh,
  report,
}: Props) {
  const { users, me, show } = useProfiles();
  const marks = useSyncExternalStore(watchDrafts, draftMarks);
  const drafts = useMemo(() => readMarks(marks).byRoom, [marks]);
  const tabs = useRef<HTMLDivElement>(null);
  usePill(tabs);
  const [view, setView] = useState<"default" | "group">(() => {
    try {
      return localStorage.getItem("userListView") === "group"
        ? "group"
        : "default";
    } catch {
      return "default";
    }
  });
  const pickView = (v: "default" | "group") => {
    setView(v);
    try {
      localStorage.setItem("userListView", v);
    } catch {}
  };
  const [tab, select] = useState("사용자"),
    [reveal, setReveal] = useState(""),
    [fold, collapse] = useState<Record<string, boolean>>({}),
    [target, setTarget] = useState<{ uid: string; x: number; y: number }>();
  const { people, rooms, dms } = useMemo(() => {
    const rooms: Channel[] = [],
      dms = new Map<string, Channel>();
    for (const c of channels) {
      if (c.joined_seq === null) continue;
      if (c.peer_id) dms.set(c.peer_id, c);
      else rooms.push(c);
    }
    const people = [...users.values()]
      .filter((p) => p.id !== me)
      .sort((a, b) => {
        const x = dms.get(a.id),
          y = dms.get(b.id);
        return (
          (y?.is_pinned || 0) - (x?.is_pinned || 0) ||
          (y?.last_post_at || 0) - (x?.last_post_at || 0) ||
          a.display_name.localeCompare(b.display_name, "ko")
        );
      });
    return { rooms, dms, people };
  }, [channels, users, me]);
  const peer = target && users.get(target.uid),
    dm = peer && dms.get(peer.id);
  const close = () => setTarget(undefined);
  async function userAction(
    p: Profile,
    kind: "pop" | "pin" | "mute" | "favorite",
    level: NotifyLevel = "all",
  ) {
    close();
    const win =
      kind === "pop" && !desktop
        ? window.open("about:blank", "_blank", "popup,width=460,height=680")
        : null;
    try {
      if (kind === "pop" && !desktop && !win)
        throw Error("새 창이 차단되었습니다. 팝업을 허용해 주세요.");
      const id =
        dm?.id || (await request("channels/dm", "POST", { user_id: p.id })).id;
      if (kind === "pop") {
        if (desktop) await desktop.OpenChannelWindow(id, p.display_name);
        else
          win!.location.href = "/?popout=1&channel=" + encodeURIComponent(id);
      } else if (dm)
        await (kind === "pin"
          ? togglePin(dm)
          : kind === "favorite"
            ? toggleFavorite(dm)
            : setNotify(dm, level));
      else
        await request(
          "channels/" + id + "/" + kind,
          "PATCH",
          kind === "pin"
            ? { pinned: true }
            : kind === "favorite"
              ? { favorite: true }
              : { level },
        );
    } catch (e) {
      win?.close();
      report(e);
    } finally {
      refresh();
    }
  }
  function row(c?: Channel, p?: Profile, drag?: RowDrag) {
    const name = p?.display_name || c!.name;
    // The open room shows its own input, so only the others need a mark.
    const draft = c && c.id !== selected ? drafts.get(c.id) : "";
    return (
      <button
        key={p?.id || c!.id}
        title={p ? name + " @" + p.username : name}
        className={
          "channel" +
          (c?.id === selected ? " selected" : "") +
          (c?.unread ? " unread" : "")
        }
        onContextMenu={(e) => {
          if (!p) return menu(c!, e);
          e.preventDefault();
          e.currentTarget.focus();
          setTarget({ uid: p.id, ...menuPoint(e) });
        }}
        {...drag}
        onClick={(e) => {
          if (drag?.onClick(e)) return;
          c ? open(c.id) : start(p!.id);
        }}
      >
        {p ? (
          <>
            <Photo id={p.id} />
            <Dot state={online[p.id]} />
          </>
        ) : c!.type === "P" ? (
          <LockKeyhole />
        ) : (
          <Hash />
        )}
        <span>{name}</span>
        {draft === "failed" ? (
          <CircleAlert className="draftFailed" aria-label="전송 실패">
            <title>보내지 못한 글이나 첨부가 있습니다</title>
          </CircleAlert>
        ) : (
          draft && (
            <Pencil aria-label="작성 중">
              <title>작성 중인 글이 있습니다</title>
            </Pencil>
          )
        )}
        {!!c?.is_pinned && <Pin aria-label="상단 고정됨" />}
        <NotifyIcon channel={c} />
        {!!c?.mentions && (
          <em className="mentionBadge" key={"m" + c.mentions}>
            @{c.mentions}
          </em>
        )}
        {!!c?.unread && (
          <em className="unreadBadge" key={"u" + formatUnread(c.unread)}>
            {formatUnread(c.unread)}
          </em>
        )}
      </button>
    );
  }
  function category(label: string, active: boolean) {
    const items = people.filter(
      (p) => ((online[p.id] || "offline") !== "offline") === active,
    );
    return (
      <div
        className="channelGroup"
        data-reveal={reveal === label || undefined}
        onAnimationEnd={() => setReveal("")}
      >
        <button
          className="groupHead"
          aria-expanded={!fold[label]}
          onClick={() => {
            setReveal(fold[label] ? label : "");
            collapse({ ...fold, [label]: !fold[label] });
          }}
        >
          <ChevronDown />
          {label} ({items.length})
        </button>
        {!fold[label] && items.map((p) => row(dms.get(p.id), p))}
      </div>
    );
  }
  // Grouped view: named groups A-Z (ko), 미소속 last; online people first.
  function groupView() {
    const byGroup = new Map<string, Profile[]>();
    for (const p of people) {
      const g = p.user_group || "미소속";
      byGroup.set(g, [...(byGroup.get(g) || []), p]);
    }
    const names = [...byGroup.keys()].sort((a, b) =>
      a === "미소속" ? 1 : b === "미소속" ? -1 : a.localeCompare(b, "ko-KR"),
    );
    return names.map((g) => {
      const items = byGroup
        .get(g)!
        .slice()
        .sort(
          (a, b) =>
            Number((online[b.id] || "offline") !== "offline") -
              Number((online[a.id] || "offline") !== "offline") ||
            a.display_name.localeCompare(b.display_name, "ko"),
        );
      const key = "그룹:" + g;
      return (
        <div
          className="channelGroup"
          key={key}
          data-reveal={reveal === key || undefined}
          onAnimationEnd={() => setReveal("")}
        >
          <button
            className="groupHead"
            aria-expanded={!fold[key]}
            onClick={() => {
              setReveal(fold[key] ? key : "");
              collapse({ ...fold, [key]: !fold[key] });
            }}
          >
            <ChevronDown />
            {g} ({items.length})
          </button>
          {!fold[key] && items.map((p) => row(dms.get(p.id), p))}
        </div>
      );
    });
  }
  function tabButton(name: string, items: (Channel | undefined)[]) {
    let unread = 0,
      mentions = 0;
    for (const c of items) {
      unread += c?.unread || 0;
      mentions += c?.mentions || 0;
    }
    return (
      <button
        aria-label={name}
        aria-pressed={!quick && tab === name}
        onClick={() => {
          select(name);
          if (finding) toggleFinder();
        }}
      >
        <span>{name}</span>
        {!!mentions && <em className="mentionBadge">@{mentions}</em>}
        {!!unread && <em className="unreadBadge">{formatUnread(unread)}</em>}
      </button>
    );
  }
  const favorites = (
    <Favorites
      channels={channels}
      users={users}
      fold={!!fold["즐겨찾기"]}
      toggle={() => collapse({ ...fold, 즐겨찾기: !fold["즐겨찾기"] })}
      row={row}
      refresh={refresh}
      report={report}
    />
  );
  const matches = (v: string) =>
    v
      .normalize()
      .toLowerCase()
      .includes(quick.trim().normalize().toLowerCase());
  const foundPeople = quick
      ? people.filter((p) =>
          matches(p.display_name + " @" + p.username + " " + (p.user_group || "")),
        )
      : [],
    foundRooms = quick ? rooms.filter((c) => matches(c.name)) : [];
  pickFirst.current = () => {
    if (!quick.trim()) return;
    const p = foundPeople[0],
      c = foundRooms[0];
    if (p) {
      const room = dms.get(p.id);
      if (room) open(room.id);
      else start(p.id);
    } else if (c) open(c.id);
  };
  return (
    <>
      <div className="sideBar">
        <button
          className="finder"
          title="사용자 · 채널 찾기 (Ctrl+K)"
          aria-label="사용자 및 채널 찾기"
          aria-expanded={finding}
          onClick={toggleFinder}
        >
          <Search />
        </button>
        <div className="sideTabs" ref={tabs}>
          {tabButton(
            "사용자",
            people.map((p) => dms.get(p.id)),
          )}
          {tabButton("채널", rooms)}
        </div>
      </div>
      <div className="quickSlot" data-open={finding || undefined}>
        <div className="quickBox" inert={!finding}>
          {finder}
          <button aria-label="검색 닫기" onClick={toggleFinder}>
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="groups" key={quick ? "search" : tab}>
        <div className="stretchBody">
          {quick ? (
            <>
              <div className="channelGroup">
                <div className="groupHead">사용자</div>
                {foundPeople.map((p) => row(dms.get(p.id), p))}
              </div>
              <div className="channelGroup">
                <div className="groupHead">채널</div>
                {foundRooms.map((c) => row(c))}
              </div>
              {!foundPeople.length && !foundRooms.length && (
                <p className="quickEmpty emptyState" role="status">
                  검색 결과가 없습니다.
                </p>
              )}
            </>
          ) : tab === "사용자" ? (
            <>
              <div className="viewToggle" role="group" aria-label="사용자 보기">
                <button
                  aria-pressed={view === "default"}
                  onClick={() => pickView("default")}
                >
                  기본 보기
                </button>
                <button
                  aria-pressed={view === "group"}
                  onClick={() => pickView("group")}
                >
                  그룹별 보기
                </button>
              </div>
              {favorites}
              {view === "group" ? (
                groupView()
              ) : (
                <>
                  {category("온라인", true)}
                  {category("오프라인", false)}
                </>
              )}
            </>
          ) : (
            <>
              {favorites}
              <div className="channelGroup">
                <div className="groupHead">
                  채널
                  <button
                    title="채널 만들기"
                    aria-label="채널 만들기"
                    onClick={() => browse("채널 만들기")}
                  >
                    <Plus />
                  </button>
                </div>
                {rooms.map((c) => row(c))}
                {!rooms.length && (
                  <button className="sub" onClick={() => browse("채널 찾기")}>
                    공개 채널 둘러보기
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {target && peer && (
        <Modal
          label={peer.display_name + " 메뉴"}
          className="contextMenu"
          close={close}
          at={target}
        >
          <button data-focus onClick={() => void userAction(peer, "pop")}>
            <ArrowUpRight />새 창에서 열기
          </button>
          <button onClick={() => void userAction(peer, "pin")}>
            <Pin />
            {dm?.is_pinned ? "상단 고정 해제" : "상단 고정"}
          </button>
          <button onClick={() => void userAction(peer, "favorite")}>
            <Star />
            {dm?.is_favorite ? "즐겨찾기 해제" : "즐겨찾기 추가"}
          </button>
          <NotifySetting
            channel={dm}
            direct
            pick={(level) => {
              // Nothing to store, and no chat to open, for what already is.
              if (level === roomLevel(dm)) close();
              else void userAction(peer, "mute", level);
            }}
          />
          <button
            onClick={() => {
              close();
              show(peer.id);
            }}
          >
            <UserRound />
            사용자 정보 보기
          </button>
        </Modal>
      )}
    </>
  );
}
