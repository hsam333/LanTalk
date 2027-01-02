import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Bookmark as BookmarkIcon,
  FileText,
  Link2,
  ListChecks,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Modal, Segments, useConfirm } from "./ui";
import { NoteText } from "./codeView";
import { Attachments, useAttachments } from "./extras";
import {
  request,
  type Bookmark,
  type FileMeta,
  type Memo,
} from "./transport";
import type { PostRef } from "./chatExtras";
import { ToolHelp } from "./toolHelp";

// The owner's own notes, checklists, files and bookmarks. Only this user ever
// receives them; the server hides them from every other account.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const stamp = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "short",
  day: "numeric",
});

function useVault<T>(path: string) {
  const [items, set] = useState<T[] | null>(null),
    [err, fail] = useState("");
  const load = useCallback(async () => {
    try {
      set(await request(path));
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
    window.addEventListener("lm-memos", load);
    return () => window.removeEventListener("lm-memos", load);
  }, [load]);
  return { items, err, load };
}

type Draft = { memo?: Memo; kind: Memo["kind"] };

function MemoEditor({
  draft,
  close,
}: {
  draft: Draft;
  close: () => void;
}) {
  const { memo, kind } = draft;
  const [title, setTitle] = useState(memo?.title ?? ""),
    [content, setContent] = useState(memo?.content ?? ""),
    [items, setItems] = useState(
      memo?.items?.length ? memo.items : kind === "checklist" ? [{ text: "", done: false }] : [],
    ),
    [pinned, setPinned] = useState(memo?.is_pinned ?? false),
    [removed, setRemoved] = useState<string[]>([]),
    [busy, wait] = useState(false),
    [err, fail] = useState("");
  const att = useAttachments("", busy, "memo");
  const kept = (memo?.files || []).filter(
    (f) => !f.deleted && !removed.includes(f.id),
  );
  async function save() {
    const list = items
      .map((i) => ({ text: i.text.trim(), done: i.done }))
      .filter((i) => i.text);
    if (!title.trim() && !content.trim() && !list.length && !att.files.length && !kept.length)
      return fail("내용, 항목 또는 파일을 입력하세요.");
    wait(true);
    fail("");
    try {
      const ids = att.files.map((f) => f.id);
      if (memo)
        await request("memos/" + memo.id, "PATCH", {
          title: title.trim(),
          content,
          ...(kind === "checklist" ? { items: list } : {}),
          is_pinned: pinned,
          ...(ids.length ? { add_file_ids: ids } : {}),
          ...(removed.length ? { remove_file_ids: removed } : {}),
        });
      else
        await request("memos", "POST", {
          kind,
          ...(title.trim() ? { title: title.trim() } : {}),
          ...(content.trim() ? { content } : {}),
          ...(list.length ? { items: list } : {}),
          ...(pinned ? { is_pinned: true } : {}),
          ...(ids.length ? { file_ids: ids } : {}),
        });
      att.clear();
      window.dispatchEvent(new Event("lm-memos"));
      close();
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  return (
    <Modal
      label={memo ? "보관함 항목 수정" : kind === "checklist" ? "새 체크리스트" : kind === "vault" ? "파일 올리기" : "새 메모"}
      className="panel chatExtra"
      close={close}
      title={memo ? "항목 수정" : kind === "checklist" ? "새 체크리스트" : kind === "vault" ? "파일 올리기" : "새 메모"}
      foot={
        <>
          <button type="button" data-dismiss onClick={close}>
            취소
          </button>
          <button className="solid" disabled={busy || att.loading} onClick={() => void save()}>
            저장
          </button>
        </>
      }
    >
      <label>
        제목
        <input
          data-focus
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {kind !== "vault" && kind !== "checklist" && (
        <label>
          내용
          <textarea
            rows={8}
            maxLength={32768}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length) {
                e.preventDefault();
                void att.add(files);
              }
            }}
          />
        </label>
      )}
      {kind === "checklist" && (
        <div className="pollOptionEdit">
          {items.map((it, i) => (
            <div key={i}>
              <input
                type="checkbox"
                aria-label={"완료 " + (i + 1)}
                checked={it.done}
                onChange={(e) =>
                  setItems(items.map((v, k) => (k === i ? { ...v, done: e.target.checked } : v)))
                }
              />
              <input
                aria-label={"항목 " + (i + 1)}
                maxLength={300}
                value={it.text}
                onChange={(e) =>
                  setItems(items.map((v, k) => (k === i ? { ...v, text: e.target.value } : v)))
                }
              />
              <button
                type="button"
                aria-label={"항목 " + (i + 1) + " 삭제"}
                onClick={() => setItems(items.filter((_, k) => k !== i))}
              >
                <X />
              </button>
            </div>
          ))}
          {items.length < 100 && (
            <button type="button" onClick={() => setItems([...items, { text: "", done: false }])}>
              <Plus />
              항목 추가
            </button>
          )}
        </div>
      )}
      <div ref={att.box} className="vaultDrop">
        <div className="toolButtons">
          {att.picker}
          <small>파일을 끌어다 놓거나 붙여넣을 수 있습니다 (최대 20개)</small>
        </div>
        {att.progress}
        {att.chips}
        {kept.map((f) => (
          <div key={f.id} className="calFile">
            <Attachments files={[f as FileMeta]} />
            <button
              type="button"
              className="danger"
              aria-label={f.name + " 제거"}
              onClick={() => setRemoved([...removed, f.id])}
            >
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
      <label className="checkRow">
        <input
          type="checkbox"
          checked={pinned}
          onChange={(e) => setPinned(e.target.checked)}
        />
        맨 위에 고정
      </label>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </Modal>
  );
}

function MemoCard({
  m,
  edit,
  reload,
}: {
  m: Memo;
  edit: (m: Memo) => void;
  reload: () => void;
}) {
  const { ask, dialog } = useConfirm();
  const [err, fail] = useState("");
  async function patch(body: object) {
    try {
      await request("memos/" + m.id, "PATCH", body);
      window.dispatchEvent(new Event("lm-memos"));
    } catch (e) {
      fail(message(e));
    }
  }
  const files = m.files.filter((f) => !f.deleted);
  return (
    <article className="memoCard" data-pinned={m.is_pinned || undefined}>
      <header>
        {m.kind === "checklist" ? <ListChecks aria-hidden="true" /> : m.kind === "vault" ? <Upload aria-hidden="true" /> : <FileText aria-hidden="true" />}
        <strong title={m.title || undefined}>{m.title || (m.kind === "checklist" ? "체크리스트" : m.kind === "vault" ? "파일" : "메모")}</strong>
        <small>{stamp.format(m.updated_at)}</small>
        <button
          type="button"
          aria-label={m.is_pinned ? "고정 해제" : "고정"}
          aria-pressed={m.is_pinned}
          onClick={() => void patch({ is_pinned: !m.is_pinned })}
        >
          <Pin />
        </button>
        <button type="button" aria-label="수정" onClick={() => edit(m)}>
          <Pencil />
        </button>
        <button
          type="button"
          className="danger"
          aria-label="삭제"
          onClick={() =>
            ask({
              title: "보관함 항목 삭제",
              detail: "삭제하면 첨부 파일도 함께 지워집니다.",
              action: async () => {
                try {
                  await request("memos/" + m.id, "DELETE");
                  window.dispatchEvent(new Event("lm-memos"));
                  reload();
                } catch (e) {
                  fail(message(e));
                }
              },
            })
          }
        >
          <Trash2 />
        </button>
      </header>
      {m.content && <NoteText className="memoText" text={m.content} />}
      {m.items.length > 0 && (
        <ul className="memoItems">
          {m.items.map((it, i) => (
            <li key={i}>
              <label>
                <input
                  type="checkbox"
                  checked={it.done}
                  onChange={(e) =>
                    void patch({
                      items: m.items.map((v, k) => (k === i ? { ...v, done: e.target.checked } : v)),
                    })
                  }
                />
                <span data-done={it.done || undefined}>{it.text}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && <Attachments files={files as FileMeta[]} />}
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      {dialog}
    </article>
  );
}

function BookmarkRow({
  b,
  open,
  openWiki,
}: {
  b: Bookmark;
  open: (r: PostRef) => void;
  openWiki: (id: string) => void;
}) {
  const [err, fail] = useState("");
  const label =
    b.target_type === "post"
      ? (b.channel_name ? "# " + b.channel_name + " · " : "") + (b.author_name || "") 
      : b.target_type === "file"
        ? "파일"
        : "위키";
  const title =
    b.unavailable
      ? "사용할 수 없는 항목입니다"
      : b.target_type === "post"
        ? b.snippet || "(첨부파일)"
        : b.target_type === "file"
          ? b.file_name
          : b.wiki_title;
  return (
    <li data-failed={b.unavailable || undefined}>
      <b>
        {b.target_type === "post" ? <MessageSquare /> : b.target_type === "file" ? <FileText /> : <Link2 />}
        {title}
      </b>
      <small>
        {b.unavailable ? "삭제되었거나 접근 권한이 없습니다" : label} · {stamp.format(b.created_at)}
      </small>
      {b.note && <p className="extraNote">{b.note}</p>}
      <div>
        {!b.unavailable && b.target_type === "post" && b.channel_id && (
          <button
            type="button"
            onClick={() =>
              open({ channel_id: b.channel_id!, post_id: b.target_id, root_id: b.root_id || null })
            }
          >
            메시지로 이동
          </button>
        )}
        {!b.unavailable && b.target_type === "file" && (
          <Attachments
            files={[
              {
                id: b.target_id,
                name: b.file_name || "파일",
                size: b.file_size || 0,
                preview: !!b.preview,
              },
            ]}
          />
        )}
        {!b.unavailable && b.target_type === "wiki" && (
          <button type="button" onClick={() => openWiki(b.target_id)}>
            위키에서 열기
          </button>
        )}
        <button
          type="button"
          className="danger"
          aria-label="북마크 삭제"
          onClick={() =>
            void request("bookmarks/" + b.id, "DELETE")
              .then(() => window.dispatchEvent(new Event("lm-memos")))
              .catch((e) => fail(message(e)))
          }
        >
          <Trash2 />
        </button>
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
    </li>
  );
}

export function PersonalVault({
  close,
  goto,
  openWiki,
}: {
  close: () => void;
  goto: (r: PostRef) => void;
  // Opens the wiki window on a page.
  openWiki: (id: string) => void;
}) {
  const [tab, setTab] = useState("memo"),
    [term, setTerm] = useState(""),
    [query, setQuery] = useState(""),
    [editor, setEditor] = useState<Draft>();
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(term.trim()), 200);
    return () => clearTimeout(t);
  }, [term]);
  const memos = useVault<Memo>("memos" + (query ? "?q=" + encodeURIComponent(query) : ""));
  const marks = useVault<Bookmark>("bookmarks");
  const list = (memos.items || []).filter((m) =>
    tab === "files" ? m.kind === "vault" : m.kind !== "vault",
  );
  const shownMarks = useMemo(
    () =>
      (marks.items || []).filter(
        (b) =>
          !query ||
          [b.note, b.snippet, b.file_name, b.wiki_title, b.channel_name]
            .join(" ")
            .toLowerCase()
            .includes(query.toLowerCase()),
      ),
    [marks.items, query],
  );
  return (
    <Modal label="개인 보관함" className="panel chatExtra noticeBoard" close={close}
      title="개인 보관함"
      bar={
        <>
          <ToolHelp tool="vault" />
          <small>나만 볼 수 있습니다. 다른 사용자와 관리자에게도 보이지 않습니다.</small>
          <Segments
            label="보관함 종류"
            choices={{ memo: "메모 · 체크리스트", files: "파일 보관함", marks: "북마크" }}
            value={tab}
            onChange={setTab}
          />
          <div className="noticeBar">
            <label className="vaultSearch">
              <Search aria-hidden="true" />
              <input
                aria-label="보관함 검색"
                placeholder="검색"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
            </label>
            {tab === "memo" && (
              <span>
                <button type="button" onClick={() => setEditor({ kind: "note" })}>
                  <Plus />새 메모
                </button>
                <button type="button" onClick={() => setEditor({ kind: "checklist" })}>
                  <Plus />
                  체크리스트
                </button>
              </span>
            )}
            {tab === "files" && (
              <button type="button" onClick={() => setEditor({ kind: "vault" })}>
                <Upload />
                파일 올리기
              </button>
            )}
          </div>
        </>
      }
      foot={
        <>
          <button type="button" data-dismiss data-focus onClick={close}>
            닫기
          </button>
        </>
      }
    >
      {(memos.err || marks.err) && (
        <p role="alert" className="warning">
          {tab === "marks" ? marks.err : memos.err}
        </p>
      )}
      {tab === "marks" ? (
        <>
          <ul className="extraList">
            {shownMarks.map((b) => (
              <BookmarkRow
                key={b.id}
                b={b}
                open={(r) => {
                  close();
                  goto(r);
                }}
                openWiki={(id) => {
                  close();
                  openWiki(id);
                }}
              />
            ))}
          </ul>
          {marks.items && !shownMarks.length && (
            <p className="emptyState">
              <BookmarkIcon />
              저장한 북마크가 없습니다. 메시지·파일·위키 문서에서 저장하세요.
            </p>
          )}
        </>
      ) : (
        <>
          <div className="memoList">
            {list.map((m) => (
              <MemoCard
                key={m.id}
                m={m}
                edit={(x) => setEditor({ memo: x, kind: x.kind })}
                reload={memos.load}
              />
            ))}
          </div>
          {memos.items && !list.length && (
            <p className="emptyState">
              {query ? "검색 결과가 없습니다." : "비어 있습니다."}
            </p>
          )}
        </>
      )}
      {editor && <MemoEditor draft={editor} close={() => setEditor(undefined)} />}
    </Modal>
  );
}
