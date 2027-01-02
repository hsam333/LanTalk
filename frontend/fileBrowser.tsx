import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Image,
  FileText,
  Archive,
  File as FileIcon,
  List,
  LayoutGrid,
  Rows3,
  Copy,
  ExternalLink,
  FileSearch,
  RefreshCw,
  MoreVertical,
  Trash2,
  X,
  Download,
  FolderOpen,
  Hash,
  LockKeyhole,
  MessageSquare,
  Calendar,
  BookOpen,
  Bookmark,
} from "lucide-react";
import {
  desktop,
  request,
  type Channel,
  type FileMeta,
  type Post,
} from "./transport";
import { saveBookmark } from "./bookmarks";
import { Segments, Modal, Toast, menuPoint, useConfirm } from "./ui";
import { Combo, type Option } from "./combo";
import { bytes } from "./fileManager";
import { isTextFile } from "./codeHighlight";
import { TextViewer } from "./codeView";
import { Attachment, Preview, Viewer } from "./extras";
import { RowsSkeleton, useDelayedFlag } from "./motion";
import { DownloadPanel, startDownload, startDownloads } from "./downloads";
import "./fileBrowser.css";

type Kind = "all" | "image" | "document" | "archive" | "other";
type Source = "all" | "channel" | "dm" | "schedule" | "wiki";
type ScopeFilter = "all" | "name" | "content" | "sender";
type Sort = "recent" | "oldest" | "size_desc" | "name_asc";

export type FileItem = {
  id: string;
  name: string;
  size: number;
  preview: boolean;
  kind: "image" | "document" | "archive" | "other";
  source: "channel" | "dm" | "schedule" | "wiki";
  created_at: number;
  uploader_id: string;
  uploader_name: string;
  uploader_username: string;
  location: string;
  summary: string;
  channel_id: string;
  channel_type: "O" | "P" | "D" | "";
  post_id: string;
  root_id: string;
  created_seq: number;
  schedule_id: string;
  schedule_scope: string;
  schedule_start_at: number;
  wiki_id: string;
  can_delete: boolean;
};
type Response = {
  items: FileItem[];
  total_count: number;
  total_bytes: number;
  has_more: boolean;
};

const PAGE = 60;

function kindIcon(k: FileItem["kind"]) {
  return k === "image" ? (
    <Image />
  ) : k === "document" ? (
    <FileText />
  ) : k === "archive" ? (
    <Archive />
  ) : (
    <FileIcon />
  );
}
type Origin = "channel" | "private" | "dm" | "schedule" | "wiki";
function origin(f: FileItem): { kind: Origin; text: string } {
  if (f.source === "channel")
    return {
      kind: f.channel_type === "P" ? "private" : "channel",
      text: f.location + (f.root_id ? " · 답글" : ""),
    };
  if (f.source === "dm") return { kind: "dm", text: f.location };
  if (f.source === "schedule") {
    const d = f.schedule_start_at
      ? new Date(f.schedule_start_at).toLocaleDateString("ko-KR", {
          month: "2-digit",
          day: "2-digit",
        })
      : "";
    return { kind: "schedule", text: f.location + (d ? " · " + d : "") };
  }
  return { kind: "wiki", text: f.location };
}
const badge = (f: FileItem) => origin(f).text;
function SourceBadge({ f }: { f: FileItem }) {
  const { kind, text } = origin(f);
  const Icon =
    kind === "private"
      ? LockKeyhole
      : kind === "channel"
        ? Hash
        : kind === "dm"
          ? MessageSquare
          : kind === "schedule"
            ? Calendar
            : BookOpen;
  return (
    <span className="fbSource" data-source={kind}>
      <Icon aria-hidden="true" />
      {text}
    </span>
  );
}
const toMeta = (f: FileItem) => ({
  id: f.id,
  name: f.name,
  size: f.size,
  preview: f.preview,
});

type View = "list" | "compact" | "gallery";
const views = [
  ["list", "목록 보기", List],
  ["compact", "한줄 보기", Rows3],
  ["gallery", "갤러리 보기", LayoutGrid],
] as const;
const savedView = (): View => {
  try {
    const value = localStorage.getItem("lm:fb:view");
    if (value === "compact" || value === "gallery") return value;
  } catch {}
  return "list";
};
export function FileBrowserModal({
  close,
  channels,
  locate,
  openCalendar,
  openWiki,
}: {
  close: () => void;
  channels: Channel[];
  locate: (p: Post) => void;
  openCalendar: () => void;
  openWiki: () => void;
}) {
  const [q, query] = useState(""),
    [scope, setScope] = useState<ScopeFilter>("all"),
    [channelId, setChannelId] = useState(""),
    [source, setSource] = useState<Source>("all"),
    [kind, setKind] = useState<Kind>("all"),
    [mine, setMine] = useState(false),
    [sort, setSort] = useState<Sort>("recent"),
    [view, setView] = useState<View>(savedView),
    [items, setItems] = useState<FileItem[]>([]),
    [total, setTotal] = useState(0),
    [totalBytes, setTotalBytes] = useState(0),
    [more, setMore] = useState(false),
    [loading, wait] = useState(false),
    // The rows on screen answer an earlier question of the same room or source.
    [requery, setRequery] = useState(false),
    [err, error] = useState(""),
    [expanded, expand] = useState<Set<string>>(new Set()),
    [viewer, setViewer] = useState(-1),
    [reading, read] = useState<FileMeta>(),
    [menu, setMenu] = useState<{ x: number; y: number; item: FileItem }>(),
    [toast, tell] = useState({ text: "", key: 0 }),
    [selected, choose] = useState<Set<string>>(new Set()),
    [busy, work] = useState(false);
  // Counted, so that the same words again are a new notice and a redraw is not.
  const say = (text: string) => tell((t) => ({ text, key: t.key + 1 }));
  const { ask, dialog } = useConfirm();
  const offset = useRef(0);
  const menuBox = useRef<HTMLDivElement>(null),
    find = useRef<HTMLInputElement>(null);
  // Keep the whole menu on screen, whatever its height.
  useLayoutEffect(() => {
    const el = menuBox.current;
    if (!el || !menu) return;
    const r = el.getBoundingClientRect();
    const x = Math.max(8, Math.min(menu.x, innerWidth - r.width - 8)),
      y = Math.max(8, Math.min(menu.y, innerHeight - r.height - 8));
    el.style.left = menu.x + x - r.left + "px";
    el.style.top = menu.y + y - r.top + "px";
    // Bloom from the pointer, even where the box was clamped away from it.
    const near = (v: number, size: number) =>
      Math.round(Math.min(Math.max(v, 0), size));
    el.style.transformOrigin =
      near(menu.x - x, r.width) + "px " + near(menu.y - y, r.height) + "px";
  }, [menu]);
  const lateLoading = useDelayedFlag(loading && !items.length, 100);
  const gen = useRef(0),
    scopeKey = useRef(""),
    timer = useRef(0),
    // The conditions of the list on screen, and the text they were typed with.
    loaded = useRef(""),
    typed = useRef("");

  function params(at: number) {
    const p = new URLSearchParams();
    if (source !== "all") p.set("source", source);
    if (channelId) p.set("channel_id", channelId);
    const query_ = q.trim();
    if (query_) {
      p.set("q", query_);
      if (scope !== "all") p.set("scope", scope);
    }
    if (kind !== "all") p.set("kind", kind);
    if (mine) p.set("mine", "1");
    if (sort !== "recent") p.set("sort", sort);
    p.set("limit", String(PAGE));
    p.set("offset", String(at));
    return p.toString();
  }

  const condition = params(0);
  async function load(reset: boolean) {
    clearTimeout(timer.current);
    const my = ++gen.current;
    const key = params(0);
    if (reset) loaded.current = "";
    const at = reset ? 0 : offset.current;
    wait(true);
    error("");
    try {
      const res: Response = await request("files?" + params(at));
      if (my !== gen.current) return;
      setItems((cur) => (reset ? res.items : [...cur, ...res.items]));
      if (reset) choose(new Set());
      loaded.current = key;
      setTotal(res.total_count);
      setTotalBytes(res.total_bytes);
      setMore(res.has_more);
      offset.current = at + res.items.length;
    } catch (e) {
      if (my === gen.current) error(String(e));
    } finally {
      if (my === gen.current) {
        wait(false);
        if (reset) setRequery(false);
      }
    }
  }
  useEffect(() => {
    // An answer to the previous conditions is stale from here on, even while
    // this one still waits for the typing to end.
    gen.current++;
    clearTimeout(timer.current);
    // Another room, source or kind of search: the old rows answer a question
    // nobody asks any more. Same scope: they stay, dimmed, until the new ones land.
    const place = [source, channelId].join("|");
    if (scopeKey.current && scopeKey.current !== place) {
      setItems([]);
      setTotal(0);
      setTotalBytes(0);
      setMore(false);
      choose(new Set());
      offset.current = 0;
    }
    scopeKey.current = place;
    if (loaded.current === condition) {
      setRequery(false);
      return wait(false);
    }
    setRequery(true);
    wait(true);
    const typing = typed.current !== q;
    typed.current = q;
    timer.current = window.setTimeout(
      () => void load(true),
      typing && q ? 280 : 0,
    );
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [condition]);

  useEffect(() => {
    function away() {
      setMenu(undefined);
    }
    // Esc closes the menu first; only the next one reaches the dialog.
    function esc(e: KeyboardEvent) {
      if (e.key !== "Escape" || !menuBox.current) return;
      e.preventDefault();
      e.stopPropagation();
      setMenu(undefined);
    }
    window.addEventListener("click", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("click", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, []);

  const images = items.filter((f) => f.preview);
  // Only what is on the list now: a filtered-out file is never deleted.
  const removable = items.filter((f) => f.can_delete),
    chosen = items.filter((f) => selected.has(f.id)),
    // Anyone may download what they see; only the uploader or the rule that
    // set can_delete may remove it.
    chosenRemovable = chosen.filter((f) => f.can_delete);
  const allPicked = !!items.length && chosen.length === items.length;
  const minePicked =
    !!removable.length &&
    chosen.length === removable.length &&
    chosenRemovable.length === removable.length;
  const [preparing, prepare] = useState(false);
  async function downloadChosen() {
    prepare(true);
    error("");
    try {
      await startDownloads(chosen);
    } catch (e) {
      error(String(e));
    } finally {
      prepare(false);
    }
  }

  function pick(id: string) {
    choose((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  async function erase(files: FileItem[]) {
    work(true);
    let failed = "",
      done = 0;
    try {
      for (let i = 0; i < files.length; i += 1000) {
        const part = files.slice(i, i + 1000);
        await request("files/delete", "POST", {
          file_ids: part.map((f) => f.id),
        });
        done += part.length;
      }
    } catch (e) {
      failed = String(e);
    }
    await load(true);
    work(false);
    // After the reload, which clears older errors.
    if (failed) error(failed);
    if (done) say("파일 " + done + "개를 삭제했습니다.");
  }
  function askErase(files: FileItem[]) {
    const chat = files.filter(
        (f) => f.source === "channel" || f.source === "dm",
      ).length,
      rest = files.length - chat;
    ask({
      title:
        files.length === 1 ? "파일 삭제" : "파일 " + files.length + "개 삭제",
      detail:
        (files.length === 1
          ? "‘" + files[0].name + "’ 파일의 "
          : "선택한 파일의 ") +
        "원본과 미리보기를 영구 삭제합니다. 되돌릴 수 없습니다." +
        (chat
          ? " 채팅·채널" +
            (rest ? " 파일 " + chat + "개는" : "에서는") +
            " 글을 남기고 ‘삭제된 파일입니다.’로 표시합니다."
          : "") +
        (rest
          ? " 일정·위키" +
            (chat ? " 파일 " + rest + "개는" : "에서는") +
            " 첨부 목록에서 사라집니다."
          : ""),
      accept: "삭제",
      action: () => void erase(files),
    });
  }

  function go(f: FileItem) {
    if (f.source === "channel" || f.source === "dm") {
      close();
      locate({
        id: f.post_id,
        channel_id: f.channel_id,
        root_id: f.root_id || null,
        created_seq: f.created_seq,
      } as unknown as Post);
      return;
    }
    if (f.source === "schedule") {
      localStorage.setItem(
        "lm:nav:calendar",
        JSON.stringify({
          id: f.schedule_id,
          start_at: f.schedule_start_at,
          scope: f.schedule_scope,
          channel_id: f.channel_id,
          ts: Date.now(),
        }),
      );
      openCalendar();
      return;
    }
    localStorage.setItem(
      "lm:nav:wiki",
      JSON.stringify({ id: f.wiki_id, ts: Date.now() }),
    );
    openWiki();
  }
  async function quickDownload(f: FileItem) {
    if (desktop) {
      try {
        await startDownload(f);
      } catch (e) {
        error(String(e));
      }
      return;
    }
    const a = document.createElement("a");
    a.href = "/api/v1/files/" + f.id;
    a.download = f.name;
    a.click();
  }
  function copyName(f: FileItem) {
    void navigator.clipboard?.writeText(f.name).then(
      () => say("파일명을 복사했습니다."),
      () => say("복사에 실패했습니다."),
    );
  }

  const channelOptions: Option[] = [
    { id: "", name: "전체 범위" },
    ...channels
      .filter((c) => c.joined_seq !== null)
      .map((c) => ({
        id: c.id,
        name: c.name,
        hint: c.type === "D" ? "채팅" : c.type === "P" ? "비공개" : "공개",
      })),
  ];

  return (
    <Modal label="파일 탐색기" className="panel fileBrowserModal" close={close}>
      <header>
        <strong>
          <FolderOpen aria-hidden="true" />파일 탐색기
        </strong>
        <button data-dismiss aria-label="닫기" onClick={close}>
          <X />
        </button>
      </header>
      <div className="fbFilters">
        <div className="fbRow">
          <div className="fbSearch">
            <input
              ref={find}
              className="find"
              aria-label="파일 검색"
              placeholder="파일명 · 내용 · 보낸이 검색"
              value={q}
              onChange={(e) => query(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing)
                  void load(true);
              }}
            />
            {q && (
              <button
                aria-label="검색어 지우기"
                onClick={() => {
                  query("");
                  find.current?.focus();
                }}
              >
                <X />
              </button>
            )}
          </div>
          <Segments
            label="검색 기준"
            value={scope}
            onChange={(v) => setScope(v as ScopeFilter)}
            choices={{
              all: "전체",
              name: "파일명",
              content: "내용",
              sender: "보낸이",
            }}
          />
          <Combo
            label="범위"
            items={channelOptions}
            value={channelId}
            onChange={setChannelId}
          />
        </div>
        <div className="fbRow">
          <Segments
            label="출처"
            value={source}
            onChange={(v) => setSource(v as Source)}
            choices={{
              all: "전체",
              channel: "채널",
              dm: "채팅",
              schedule: "일정",
              wiki: "위키",
            }}
          />
          <Segments
            label="파일 종류"
            value={kind}
            onChange={(v) => setKind(v as Kind)}
            choices={{
              all: "전체",
              image: "이미지",
              document: "문서",
              archive: "압축",
              other: "기타",
            }}
          />
          <button
            aria-pressed={mine}
            className="toggle outline"
            onClick={() => setMine((v) => !v)}
          >
            내 파일만
          </button>
          <Segments
            label="정렬"
            value={sort}
            onChange={(v) => setSort(v as Sort)}
            choices={{
              recent: "최신순",
              oldest: "오래된순",
              size_desc: "크기순",
              name_asc: "이름순",
            }}
          />
          <div className="fbViews" role="group" aria-label="보기 방식">
            {views.map(([id, name, Icon]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                aria-label={name}
                title={name}
                className="toggle"
                onClick={() => {
                  setView(id);
                  try {
                    localStorage.setItem("lm:fb:view", id);
                  } catch {}
                }}
              >
                <Icon />
              </button>
            ))}
          </div>
          <button
            aria-label="새로고침"
            disabled={loading}
            onClick={() => void load(true)}
          >
            <RefreshCw />
          </button>
        </div>
      </div>
      <div className="fbSummary">
        <span>
          총 {total}개 · {bytes(totalBytes)}
        </span>
        <small>항목 우클릭으로 첨부 위치 이동 · 다운로드</small>
        <div className="fbActions">
          <button
            disabled={busy || !items.length}
            aria-pressed={allPicked}
            title="지금 목록에 보이는 파일 전체"
            onClick={() =>
              choose(allPicked ? new Set() : new Set(items.map((f) => f.id)))
            }
          >
            {allPicked ? "선택 해제" : "전체선택"} ({items.length})
          </button>
          <button
            disabled={busy || !removable.length}
            aria-pressed={minePicked}
            title="지금 목록에 보이는 파일 중 내가 올려 삭제할 수 있는 파일"
            onClick={() =>
              choose(
                minePicked ? new Set() : new Set(removable.map((f) => f.id)),
              )
            }
          >
            내 파일 전체선택 ({removable.length})
          </button>
          <button
            disabled={busy || preparing || !chosen.length}
            onClick={() => void downloadChosen()}
          >
            <Download /> 선택 다운로드 ({chosen.length})
          </button>
          <button
            className="danger"
            disabled={busy || !chosenRemovable.length}
            title="선택한 파일 중 삭제할 수 있는 파일만 지웁니다"
            onClick={() => askErase(chosenRemovable)}
          >
            <Trash2 /> 선택 삭제 ({chosenRemovable.length})
          </button>
        </div>
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div
        className={"fbList " + view + (requery && items.length ? " dimmed" : "")}
        inert={requery && items.length > 0}
        aria-busy={loading}
      >
        <div className="stretchBody">
          {!loading && !items.length && (
            <p className="emptyState">표시할 파일이 없습니다.</p>
          )}
          {lateLoading && <RowsSkeleton kind={view} />}
          {view === "compact"
            ? items.map((f) => (
                <div
                  className="fbCompactRow"
                  key={f.id}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setMenu({ ...menuPoint(e), item: f });
                  }}
                >
                  <input
                    type="checkbox"
                    className="fbCheck"
                    aria-label={f.name + " 선택"}
                    checked={selected.has(f.id)}
                    disabled={busy}
                    onChange={() => pick(f.id)}
                  />
                  <span className="fbKind">{kindIcon(f.kind)}</span>
                  <span className="fbName" title={f.name}>
                    {f.name}
                  </span>
                  <small className="fbBadge" title={badge(f)}>
                    <SourceBadge f={f} />
                  </small>
                  <small className="fbWho" title={f.uploader_name}>
                    {f.uploader_name}
                  </small>
                  <small className="fbDate">
                    {new Date(f.created_at).toLocaleDateString("ko-KR", {
                      year: "2-digit",
                      month: "2-digit",
                      day: "2-digit",
                    })}
                  </small>
                  <small className="fbSize">{bytes(f.size)}</small>
                  <Attachment compact file={toMeta(f)} />
                  <button
                    aria-label="더 보기"
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = e.currentTarget.getBoundingClientRect();
                      setMenu({ x: r.left, y: r.bottom, item: f });
                    }}
                  >
                    <MoreVertical />
                  </button>
                </div>
              ))
            : view === "list"
              ? items.map((f) => (
                  <div
                    className="fbRowItem"
                    key={f.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMenu({ ...menuPoint(e), item: f });
                    }}
                  >
                    <input
                      type="checkbox"
                      className="fbCheck"
                      aria-label={f.name + " 선택"}
                      checked={selected.has(f.id)}
                      disabled={busy}
                      onChange={() => pick(f.id)}
                    />
                    <button
                      className="fbThumb"
                      aria-label={
                        f.name +
                        (f.preview
                          ? " 미리보기"
                          : isTextFile(f)
                            ? " 내용 보기"
                            : " (미리보기 없음)")
                      }
                      onClick={() =>
                        f.preview
                          ? setViewer(images.findIndex((i) => i.id === f.id))
                          : read(toMeta(f))
                      }
                      disabled={!f.preview && !isTextFile(f)}
                    >
                      {f.preview ? (
                        <Preview file={toMeta(f)} />
                      ) : (
                        kindIcon(f.kind)
                      )}
                    </button>
                    <div className="fbInfo">
                      <div className="fbName" title={f.name}>
                        {f.name} <small>· {bytes(f.size)}</small>
                      </div>
                      <div className="fbMeta">
                        <SourceBadge f={f} /> {f.uploader_name} ·{" "}
                        {new Date(f.created_at).toLocaleString("ko-KR", {
                          year: "numeric",
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                      {f.summary && (
                        <div
                          className={
                            "fbPreviewText" +
                            (expanded.has(f.id) ? " open" : "")
                          }
                        >
                          {expanded.has(f.id)
                            ? f.summary
                            : f.summary.replace(/\n\s*\n/g, "\n")}
                        </div>
                      )}
                      {((f.summary?.length || 0) > 90 ||
                        f.summary?.includes("\n")) && (
                        <button
                          className="link"
                          onClick={() =>
                            expand((cur) => {
                              const next = new Set(cur);
                              if (!next.delete(f.id)) next.add(f.id);
                              return next;
                            })
                          }
                        >
                          {expanded.has(f.id) ? "접기" : "내용 펼치기"}
                        </button>
                      )}
                    </div>
                    <Attachment compact file={toMeta(f)} />
                    <button
                      aria-label="더 보기"
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        setMenu({ x: r.left, y: r.bottom, item: f });
                      }}
                    >
                      <MoreVertical />
                    </button>
                  </div>
                ))
              : items.map((f) => (
                  <div
                    className="fbCard"
                    key={f.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMenu({ ...menuPoint(e), item: f });
                    }}
                  >
                    <input
                      type="checkbox"
                      className="fbCheck"
                      aria-label={f.name + " 선택"}
                      checked={selected.has(f.id)}
                      disabled={busy}
                      onChange={() => pick(f.id)}
                    />
                    <button
                      className="fbThumb"
                      aria-label={
                        f.name +
                        (f.preview
                          ? " 미리보기"
                          : isTextFile(f)
                            ? " 내용 보기"
                            : " (미리보기 없음)")
                      }
                      onClick={() =>
                        f.preview
                          ? setViewer(images.findIndex((i) => i.id === f.id))
                          : read(toMeta(f))
                      }
                      disabled={!f.preview && !isTextFile(f)}
                    >
                      {f.preview ? (
                        <Preview file={toMeta(f)} />
                      ) : (
                        kindIcon(f.kind)
                      )}
                    </button>
                    <div className="fbName" title={f.name}>
                      {f.name}
                    </div>
                    <small>
                      <SourceBadge f={f} /> · {bytes(f.size)}
                    </small>
                    <Attachment compact file={toMeta(f)} />
                    <button
                      className="fbCardMore"
                      aria-label="더 보기"
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        setMenu({ x: r.left, y: r.bottom, item: f });
                      }}
                    >
                      <MoreVertical />
                    </button>
                  </div>
                ))}
        </div>
      </div>
      {more && (
        <button
          className="fbMore"
          disabled={loading}
          onClick={() => void load(false)}
        >
          더 보기 (현재 {items.length} / 전체 {total}개)
        </button>
      )}
      {menu && (
        <div
          className="ctxMenu"
          ref={menuBox}
          key={menu.item.id + menu.x + "/" + menu.y}
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              go(menu.item);
              setMenu(undefined);
            }}
          >
            <ExternalLink /> 첨부 위치로 이동
          </button>
          <button
            onClick={() => {
              void quickDownload(menu.item);
              setMenu(undefined);
            }}
          >
            <Download /> 다운로드
          </button>
          {menu.item.preview && (
            <button
              onClick={() => {
                setViewer(images.findIndex((i) => i.id === menu.item.id));
                setMenu(undefined);
              }}
            >
              <Image /> 이미지 미리보기
            </button>
          )}
          {!menu.item.preview && isTextFile(menu.item) && (
            <button
              onClick={() => {
                read(toMeta(menu.item));
                setMenu(undefined);
              }}
            >
              <FileSearch /> 내용 보기
            </button>
          )}
          <button
            onClick={() => {
              copyName(menu.item);
              setMenu(undefined);
            }}
          >
            <Copy /> 파일명 복사
          </button>
          <button
            onClick={() => {
              const id = menu.item.id;
              setMenu(undefined);
              void saveBookmark("file", id).then(say);
            }}
          >
            <Bookmark /> 북마크 저장
          </button>
          {menu.item.can_delete && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                askErase([menu.item]);
                setMenu(undefined);
              }}
            >
              <Trash2 /> 파일 삭제
            </button>
          )}
        </div>
      )}
      {viewer >= 0 && images[viewer] && (
        <Viewer
          key={images.map((f) => f.id).join()}
          files={images.map(toMeta)}
          start={viewer}
          close={() => setViewer(-1)}
        />
      )}
      {reading && <TextViewer file={reading} close={() => read(undefined)} />}
      <DownloadPanel />
      {toast.text && <Toast key={toast.key} text={toast.text} />}
      {dialog}
    </Modal>
  );
}
