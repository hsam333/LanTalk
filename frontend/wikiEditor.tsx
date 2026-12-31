import React, {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Bold,
  Code,
  FileText,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListChecks,
  Table,
  X,
  Search,
} from "lucide-react";
import { desktop, Failure, request } from "./transport";
import { useAttachments } from "./extras";
import { FindBar, occurrences, textareaBox, type Finder } from "./wikiFind";
import { useFrame } from "./motion";
import { CopyButton } from "./phase4";
import { Modal, Segments, useConfirm } from "./ui";
import { WikiText, normal } from "./wikiText";
import { dropDraft, readDraft, writeDraft } from "./wikiDrafts";
import { bodyFiles, fileHref, openWiki, type Format } from "./wikiConv";
import {
  chooseFiles,
  BodyFiles,
  DocIcon,
  IconPicker,
  saveFile,
} from "./wikiParts";
import type { RichHandle } from "./wikiRich";
import type { FileMeta } from "./transport";
import type { WikiPage, WikiSummary } from "./wiki";

const Rich = lazy(() => import("./wikiRich"));
const usedMessage = "본문에서 먼저 제거한 뒤 삭제하세요.";

export type Values = {
  format: Format;
  icon: string;
  title: string;
  content: string;
  tags: string[];
  parent_id: string;
  summary: string;
};
export type Guard = {
  busy: boolean;
  changed: boolean;
  files: number;
  // Takes in the last keystrokes and answers for what is there right now.
  check?: () => { changed: boolean; files: number };
  flush?: () => void;
  discard?: () => void;
};
const same = (a: Values, b: Values) =>
  a.title === b.title &&
  a.content === b.content &&
  a.parent_id === b.parent_id &&
  a.format === b.format &&
  a.icon === b.icon &&
  a.summary === b.summary &&
  a.tags.join("\n") === b.tags.join("\n");
const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString("ko-KR", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
const encoder = new TextEncoder();
const size = (s: string) => encoder.encode(s).length;
const limit = 200000;

// Searchable replacement for a native select. Lists stay short on purpose.
export function Picker({
  label,
  placeholder,
  items,
  first,
  pick,
  close,
}: {
  label: string;
  placeholder: string;
  items: { id: string; name: string; hint?: string }[];
  first?: { name: string; pick: () => void };
  pick: (id: string) => void;
  close: () => void;
}) {
  const [query, search] = useState("");
  const key = normal(query).toLowerCase();
  const found = items.filter((i) =>
    (i.name + " " + (i.hint || "")).toLowerCase().includes(key),
  );
  return (
    <Modal label={label} className="panel wikiPicker" close={close}>
      <header>
        <strong>{label}</strong>
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </header>
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {first && !key && (
        <button className="choice" onClick={first.pick}>
          {first.name}
        </button>
      )}
      {found.slice(0, 80).map((i) => (
        <button key={i.id} className="choice" onClick={() => pick(i.id)}>
          <span>
            {i.name}
            {i.hint && <small>{i.hint}</small>}
          </span>
        </button>
      ))}
      {found.length > 80 && (
        <p>
          검색어를 입력하면 나머지 {found.length - 80}개를 찾을 수 있습니다.
        </p>
      )}
      {!found.length && <p>찾는 문서가 없습니다.</p>}
    </Modal>
  );
}

export function WikiEditor({
  me,
  draftKey,
  page,
  initial,
  pages,
  titles,
  path,
  openTitle,
  guard,
  done,
  cancel,
  reload,
  stored,
}: {
  me: string;
  draftKey: string;
  page?: WikiPage;
  initial: Values;
  pages: WikiSummary[];
  titles: Set<string>;
  path: (id: string) => string;
  openTitle: (title: string) => void;
  guard: React.RefObject<Guard>;
  done: (page: WikiPage) => void;
  cancel: () => void;
  reload: (page: WikiPage) => void;
  stored: () => void;
}) {
  const id = page?.id || "";
  const [draft] = useState(() => readDraft(me, draftKey));
  const [values, set] = useState<Values>(() =>
    draft
      ? {
          title: draft.title,
          content: draft.content,
          tags: draft.tags,
          parent_id: draft.parent_id || "",
          summary: draft.summary || "",
          format: draft.format ?? initial.format,
          icon: draft.icon ?? initial.icon,
        }
      : initial,
  );
  const [base, rebase] = useState(draft?.base_version || page?.version || 0);
  const [restored, mark] = useState(!!draft && !same(values, initial));
  const [mode, layout] = useState(() => {
    try {
      return localStorage.getItem("wikiEditor") || "split";
    } catch {
      return "split";
    }
  });
  const [editor, switchEditor] = useState<"rich" | "md">(() => {
    try {
      return localStorage.getItem("wikiEditorMode") === "md" ? "md" : "rich";
    } catch {
      return "rich";
    }
  });
  const [generation, renew] = useState(0),
    [richError, refuse] = useState(""),
    [iconOpen, chooseIcon] = useState(false),
    [notice, tell] = useState("");
  // The icon this edit started from: the server compares before replacing it.
  const [baseIcon, rebaseIcon] = useState(page?.icon ?? "");
  const rich = useRef<RichHandle>(null);
  const blockRef = useRef(0);
  const [tag, typeTag] = useState(""),
    [preview, render] = useState(values.content),
    [removed, remove] = useState<string[]>([]),
    [picker, choose] = useState<"" | "parent" | "link">(""),
    [saving, busy] = useState(false),
    [room, keep] = useState(true),
    [savedAt, stamp] = useState(draft?.at || 0),
    [error, warn] = useState(""),
    [conflict, collide] = useState<{ version: number; by: string }>();
  const area = useRef<HTMLTextAreaElement>(null);
  const frame = useFrame();
  const [finding, seek] = useState<{
    replacing: boolean;
    seed: string;
    request: number;
  }>();
  const [hit, spot] = useState<{
    from: number;
    to: number;
    box: { top: number; left: number; width: number; height: number };
  }>();
  const [richOutline, setOutline] = useState<{ text: string; level: number }[]>(
    [],
  );
  const [rail, setRail] = useState(() => {
    const saved = localStorage.getItem("wikiEditToc");
    return saved ? saved === "open" : innerWidth >= 1280;
  });
  const found = useRef({ query: "", list: [] as number[] });
  // The text this sitting opened with, or last stored on purpose. Leaving
  // without saving returns to it.
  const [kept, settle] = useState({ values, draft });
  const { ask, dialog } = useConfirm();
  const upload = useAttachments(
    "",
    saving,
    "wiki",
    undefined,
    undefined,
    (files) => insert(files),
  );
  const locked = saving || upload.loading;
  const changed =
    !same(values, kept.values) || !!tag.trim() || removed.length > 0;
  useEffect(
    () => () => {
      guard.current = { busy: false, changed: false, files: 0 };
    },
    [],
  );
  const change = (part: Partial<Values>) => {
    warn("");
    set((v) => ({ ...v, ...part }));
  };

  // Keep this document's draft. It is written after typing pauses, every 30
  // seconds, and when the window hides or unmounts. Matching the saved
  // document again drops it, unless the writer stored it on purpose.
  const latest = useRef({
    values,
    base,
    dirty: false,
    closed: false,
    pinned: false,
    written: values,
  });
  latest.current.values = values;
  latest.current.base = base;
  latest.current.dirty = !same(values, initial);
  function store(manual = false) {
    const now = latest.current;
    if (now.closed || (!manual && now.values === now.written)) return;
    if (manual) now.pinned = true;
    now.written = now.values;
    if (!now.dirty && !now.pinned) {
      dropDraft(me, draftKey);
      stamp(0);
    } else {
      const at = Date.now();
      const draft = { ...now.values, base_version: now.base, at };
      const ok = writeDraft(me, draftKey, id, draft);
      if (ok && manual) settle({ values: now.values, draft });
      keep(ok);
      if (ok) stamp(at);
    }
    stored();
  }
  function forget() {
    latest.current.closed = true;
    if (kept.draft) writeDraft(me, draftKey, id, kept.draft);
    else dropDraft(me, draftKey);
    stored();
  }
  const keeper = useRef(store);
  keeper.current = store;
  // The rich editor hands its text over a moment after typing stops. Anything
  // that leaves or stores the document asks for it first.
  function settled() {
    const flushed = rich.current?.flush();
    if (!flushed?.ok) return !flushed;
    const now = latest.current;
    if (
      flushed.source !== now.values.content ||
      flushed.format !== now.values.format
    )
      now.values = {
        ...now.values,
        content: flushed.source,
        format: flushed.format,
      };
    now.dirty = !same(now.values, initial);
    return true;
  }
  guard.current = {
    busy: saving,
    changed,
    files: upload.files.length,
    check: () => ({
      // What cannot be stored is still something the writer would lose.
      changed:
        !settled() || changed || !same(latest.current.values, kept.values),
      files: upload.files.length,
    }),
    flush: () => {
      settled();
      store(true);
    },
    discard: forget,
  };
  useEffect(() => {
    const timer = setTimeout(() => keeper.current(), 700);
    return () => clearTimeout(timer);
  }, [values]);
  useEffect(() => {
    const flush = () => {
      rich.current?.flush();
      keeper.current();
    };
    const hide = () => {
      if (document.hidden) flush();
    };
    const timer = setInterval(flush, 30000);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
      flush();
    };
  }, []);
  useEffect(() => {
    if (mode !== "split") return;
    const timer = setTimeout(() => render(values.content), 180);
    return () => clearTimeout(timer);
  }, [values.content, mode]);
  function arrange(value: string) {
    layout(value);
    render(values.content);
    try {
      localStorage.setItem("wikiEditor", value);
    } catch {}
  }

  // insertText keeps the browser's own undo history for toolbar edits.
  function replace(
    from: number,
    to: number,
    text: string,
    select?: [number, number],
  ) {
    const el = area.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(from, to);
    if (!document.execCommand("insertText", false, text)) {
      el.setRangeText(text, from, to, "end");
      change({ content: el.value });
    }
    const [a, b] = select || [text.length, text.length];
    frame(() => area.current?.setSelectionRange(from + a, from + b));
  }
  function wrap(mark: string, sample: string) {
    const { selectionStart: s, selectionEnd: e, value } = area.current!;
    const inner = value.slice(s, e) || sample;
    replace(s, e, mark + inner + mark, [
      mark.length,
      mark.length + inner.length,
    ]);
  }
  function lines(prefix: string) {
    const { selectionStart: s, selectionEnd: e, value } = area.current!;
    const from = value.lastIndexOf("\n", s - 1) + 1;
    const end = value.indexOf("\n", e);
    const to = end < 0 ? value.length : end;
    const rows = value.slice(from, to).split("\n");
    const on = rows.every((r) => r.startsWith(prefix));
    const text = rows
      .map((r) =>
        on
          ? r.slice(prefix.length)
          : prefix +
            r.replace(
              prefix[0] === "#" ? /^#{1,6} +/ : /^[-*] (\[[ x]\] )?/,
              "",
            ),
      )
      .join("\n");
    replace(from, to, text);
  }
  function block(text: string, select?: [number, number]) {
    const { selectionStart: s, selectionEnd: e, value } = area.current!;
    const lead =
      !s || value.slice(0, s).endsWith("\n\n")
        ? ""
        : value[s - 1] === "\n"
          ? "\n"
          : "\n\n";
    replace(
      s,
      e,
      lead + text,
      select && [select[0] + lead.length, select[1] + lead.length],
    );
  }
  function code() {
    const { selectionStart: s, selectionEnd: e, value } = area.current!;
    const inner = value.slice(s, e) || "코드";
    block("```\n" + inner + "\n```\n", [4, 4 + inner.length]);
  }
  const tools: [string, React.ReactNode, () => void][] = [
    ["제목 2", <Heading2 />, () => lines("## ")],
    ["제목 3", <Heading3 />, () => lines("### ")],
    ["굵게 (Ctrl+B)", <Bold />, () => wrap("**", "굵은 글씨")],
    ["기울임 (Ctrl+I)", <Italic />, () => wrap("*", "기울임")],
    ["목록", <List />, () => lines("- ")],
    ["체크리스트", <ListChecks />, () => lines("- [ ] ")],
    ["코드", <Code />, code],
    [
      "표",
      <Table />,
      () => block("| 항목 | 내용 |\n| --- | --- |\n| 이름 | 설명 |\n", [2, 4]),
    ],
    ["문서 링크", <Link2 />, () => choose("link")],
  ];

  function withTag() {
    const value = normal(tag.replace(/^#+/, ""));
    if (!value) return values.tags;
    if (Array.from(value).length > 30)
      throw Error("태그는 30자까지 입력할 수 있습니다.");
    if (values.tags.includes(value)) return values.tags;
    if (values.tags.length >= 10)
      throw Error("태그는 10개까지 추가할 수 있습니다.");
    return [...values.tags, value];
  }
  function addTag() {
    try {
      change({ tags: withTag() });
      typeTag("");
    } catch (e) {
      warn((e as Error).message);
    }
  }

  const used = useMemo(() => size(values.content), [values.content]);
  const letters = useMemo(() => {
    const all = Array.from(values.content);
    return [all.length, all.filter((c) => !/\s/.test(c)).length];
  }, [values.content]);
  const inBody = useMemo(
    () => bodyFiles(values.content, values.format),
    [values.content, values.format],
  );
  // Headings of the Markdown source, skipping fenced code.
  const sourceOutline = useMemo(() => {
    const list: { text: string; level: number; at: number }[] = [];
    let at = 0,
      fence = "";
    for (const line of values.content.split("\n")) {
      const open = /^ {0,3}(```+|~~~+)/.exec(line);
      if (open) {
        if (!fence) fence = open[1];
        else if (open[1].startsWith(fence)) fence = "";
      } else if (!fence) {
        const h = /^ {0,3}(#{1,4})[ \t]+(.*?)[ \t#]*$/.exec(line);
        if (h && h[2]) list.push({ text: h[2], level: h[1].length, at });
      }
      at += line.length + 1;
    }
    return list;
  }, [values.content]);
  const outline = editor === "rich" ? richOutline : sourceOutline;
  const top = Math.min(...outline.map((h) => h.level));

  // A range of the source, scrolled into view and marked without taking the
  // cursor out of the find field.
  function reveal(from: number, to: number, scroll: boolean) {
    const el = area.current;
    if (!el) return;
    const box = textareaBox(el, from, to);
    if (
      scroll &&
      (box.top < el.scrollTop ||
        box.top + box.height > el.scrollTop + el.clientHeight)
    )
      el.scrollTop = box.top - el.clientHeight / 2;
    spot({ from, to, box });
  }
  const sourceFinder: Finder = {
    scan(query) {
      const list = occurrences(area.current?.value || "", query);
      found.current = { query, list };
      if (!list.length) spot(undefined);
      return list.length;
    },
    show(index, scroll) {
      const { query, list } = found.current;
      if (list[index] !== undefined)
        reveal(list[index], list[index] + query.length, scroll);
    },
    replace(index, text) {
      const { query, list } = found.current;
      if (list[index] !== undefined)
        replace(list[index], list[index] + query.length, text);
    },
    replaceAll(text) {
      const el = area.current;
      const { query, list } = found.current;
      if (!el || !list.length) return 0;
      let next = "",
        end = 0;
      for (const at of list) {
        next += el.value.slice(end, at) + text;
        end = at + query.length;
      }
      replace(0, el.value.length, next + el.value.slice(end), [0, 0]);
      return list.length;
    },
    close(index) {
      const { query, list } = found.current;
      spot(undefined);
      const el = area.current;
      el?.focus();
      if (list[index] !== undefined)
        el?.setSelectionRange(list[index], list[index] + query.length);
    },
  };
  const finder = () =>
    editor === "rich" ? rich.current?.finder() : sourceFinder;
  function openFind(replacing: boolean) {
    const selected =
      editor === "md" && area.current
        ? area.current.value.slice(
            area.current.selectionStart,
            area.current.selectionEnd,
          )
        : String(getSelection() || "");
    seek((old) => ({
      replacing,
      seed: selected.includes("\n") ? "" : selected,
      request: (old?.request || 0) + 1,
    }));
  }
  function goHeading(index: number) {
    if (editor === "rich") return rich.current?.goHeading(index);
    const el = area.current;
    const h = sourceOutline[index];
    if (!el || !h) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(h.at, h.at);
    el.scrollTop = textareaBox(el, h.at, h.at).top;
  }
  const kept_ = (page?.files || []).filter((f) => !removed.includes(f.id));
  const allFiles = [...kept_, ...upload.files];
  const say = (text: string) => tell(text);

  function onRich(saved: {
    ok: boolean;
    source: string;
    format: Format;
    issues: { text: string }[];
  }) {
    if (!saved.ok)
      return refuse(saved.issues[0]?.text || "저장할 수 없는 형식입니다.");
    refuse("");
    if (
      saved.source === latest.current.values.content &&
      saved.format === latest.current.values.format
    )
      return;
    const part = { content: saved.source, format: saved.format };
    latest.current.values = { ...latest.current.values, ...part };
    change(part);
  }
  // Attachments into the body, whichever editor is open.
  function insert(files: FileMeta[]) {
    if (editor === "rich") return rich.current?.insertFiles(files);
  }
  function insertOne(f: FileMeta) {
    if (editor === "rich") return rich.current?.insertFiles([f]);
    const el = area.current;
    if (!el) return;
    change({ format: 1 });
    const text = f.preview
      ? "![](" + fileHref(f.id) + ")"
      : "[" +
        f.name.replace(/[\\[\]`*_<>&!|{}~]/g, "\\$&") +
        "](" +
        fileHref(f.id) +
        ")";
    replace(el.selectionStart, el.selectionEnd, text);
  }
  function detach(f: FileMeta, inText: boolean) {
    warn("");
    // The rich editor reports a little after typing, so it is asked again.
    const flushed = rich.current?.flush();
    const now = flushed?.ok
      ? bodyFiles(flushed.source, flushed.format).all.has(f.id)
      : inText;
    if (now) return warn(usedMessage);
    if (upload.files.some((v) => v.id === f.id)) return upload.remove(f);
    remove((list) => [...list, f.id]);
  }
  function blockAt(offset: number) {
    const { blocks } = openWiki(values.content, values.format);
    const i = blocks.findIndex((b) => offset <= b.end);
    return i < 0 ? blocks.length - 1 : i;
  }
  function show(next: "rich" | "md") {
    if (next === editor) return;
    const go = (content: string, format: Format) => {
      refuse("");
      switchEditor(next);
      try {
        localStorage.setItem("wikiEditorMode", next);
      } catch {}
      if (next === "md") {
        render(content);
        const at =
          openWiki(content, format).blocks[blockRef.current]?.start ?? 0;
        frame(() => {
          area.current?.focus();
          area.current?.setSelectionRange(at, at);
        });
      }
    };
    if (next === "rich") {
      blockRef.current = blockAt(area.current?.selectionStart ?? 0);
      return go(values.content, values.format);
    }
    blockRef.current = rich.current?.block() ?? 0;
    const saved = rich.current?.flush();
    if (saved && !saved.ok)
      return ask({
        title: "원문 모드로 전환",
        detail:
          "저장 형식으로 옮길 수 없는 최근 변경이 있습니다 (" +
          (saved.issues[0]?.text || "") +
          "). 그 변경을 버리고 원문 모드로 전환할까요?",
        accept: "전환",
        action: () =>
          go(latest.current.values.content, latest.current.values.format),
      });
    go(saved?.source ?? values.content, saved?.format ?? values.format);
  }
  const live = page && pages.find((p) => p.id === id);
  const trashed = !!page && !live;
  async function save(force = false) {
    if (locked || trashed) return;
    const flushed = rich.current?.flush();
    if (flushed && !flushed.ok) {
      warn(
        "저장 형식으로 옮길 수 없습니다: " +
          (flushed.issues[0]?.text || "") +
          " · 실행취소하거나 원문 모드에서 확인하세요.",
      );
      return;
    }
    const content = flushed?.source ?? values.content;
    const format = flushed?.format ?? values.format;
    const title = normal(values.title);
    let tags: string[];
    try {
      tags = withTag();
      if (!title) throw Error("제목을 입력하세요.");
      if (Array.from(title).length > 200)
        throw Error("제목은 200자까지 입력할 수 있습니다.");
      if (size(content) > limit)
        throw Error("본문이 너무 깁니다. 문서를 나누어 저장하세요.");
    } catch (e) {
      warn((e as Error).message);
      return;
    }
    const files = upload.files.map((f) => f.id);
    const refs = bodyFiles(content, format).all;
    if (removed.some((id) => refs.has(id))) {
      warn(usedMessage);
      return;
    }
    const body = {
      title,
      content,
      content_format: format,
      ...(!page
        ? { icon: values.icon }
        : values.icon !== baseIcon
          ? { icon: values.icon, base_icon: baseIcon }
          : {}),
      tags,
      summary: normal(values.summary),
      ...(!page || values.parent_id !== page.parent_id
        ? { parent_id: values.parent_id }
        : {}),
      ...(page
        ? {
            base_version: base,
            force,
            add_file_ids: files,
            remove_file_ids: removed,
          }
        : { file_ids: files }),
    };
    if (size(JSON.stringify(body)) > 262144) {
      warn("본문이 너무 깁니다. 문서를 나누어 저장하세요.");
      return;
    }
    busy(true);
    warn("");
    try {
      const saved: WikiPage = await request(
        "wiki/pages" + (id ? "/" + id : ""),
        id ? "PATCH" : "POST",
        body,
      );
      upload.clear();
      latest.current.closed = true;
      dropDraft(me, draftKey);
      done(saved);
    } catch (e) {
      if (e instanceof Failure && e.data?.reason === "icon_conflict") {
        rebaseIcon(e.data.current_icon ?? "");
        change({ icon: e.data.current_icon ?? "" });
        warn(
          "다른 사용자가 문서 아이콘을 변경했습니다. 바뀐 아이콘을 반영했으니 다시 저장하세요.",
        );
      } else if (
        e instanceof Failure &&
        e.status === 409 &&
        e.data?.current_version
      )
        collide({
          version: e.data.current_version,
          by: e.data.updated_by || "다른 사용자",
        });
      else warn(e instanceof Error ? e.message : String(e));
      busy(false);
    }
  }
  async function fetchLatest() {
    try {
      const fresh: WikiPage = await request("wiki/pages/" + id);
      collide(undefined);
      latest.current.closed = true;
      dropDraft(me, draftKey);
      reload(fresh);
    } catch (e) {
      collide(undefined);
      warn(e instanceof Error ? e.message : String(e));
    }
  }

  const below = useMemo(() => {
    const out = new Set([id]);
    if (!id) return out;
    for (let grew = true; grew;) {
      grew = false;
      for (const p of pages)
        if (out.has(p.parent_id) && !out.has(p.id)) {
          out.add(p.id);
          grew = true;
        }
    }
    return out;
  }, [pages, id]);
  const parent = pages.find((p) => p.id === values.parent_id);
  const renamed =
    !!page && normal(values.title) !== page.title && page.backlinks.length > 0;
  const dead = page?.files.filter((f) => removed.includes(f.id)) || [];
  return (
    <div
      className="wikiEditor"
      onKeyDown={(e) => {
        if (!e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
        const key = e.key.toLowerCase();
        if (key === "s") {
          e.preventDefault();
          void save();
        } else if (key === "f" || key === "h") {
          e.preventDefault();
          openFind(key === "h");
        } else if (
          editor === "md" &&
          e.target === area.current &&
          (key === "b" || key === "i")
        ) {
          e.preventDefault();
          if (key === "b") wrap("**", "굵은 글씨");
          else wrap("*", "기울임");
        }
      }}
    >
      {restored && (
        <div className="wikiNote" role="status">
          임시저장한 내용을 불러왔습니다
          {draft && " (" + new Date(draft.at).toLocaleString("ko-KR") + ")"}.
          <button
            onClick={() =>
              ask({
                title: "임시저장 버리기",
                detail: "불러온 임시저장 내용을 버리고 되돌릴까요?",
                accept: "버리기",
                action: () => {
                  latest.current.pinned = false;
                  set(initial);
                  renew((n) => n + 1);
                  rebase(page?.version || 0);
                  render(initial.content);
                  mark(false);
                },
              })
            }
          >
            {page ? "저장된 문서로 되돌리기" : "처음부터 쓰기"}
          </button>
        </div>
      )}
      {trashed && (
        <div className="wikiNote" role="status">
          이 문서가 휴지통으로 이동해 지금은 저장할 수 없습니다.
        </div>
      )}
      {live && live.version > base && !conflict && (
        <div className="wikiNote" role="status">
          {live.editor_name} 님이 새 버전(v{live.version})을 저장했습니다.
          저장할 때 반영 방법을 선택합니다.
        </div>
      )}
      <div className="wikiTitleRow">
        <button
          type="button"
          className="wikiIconButton"
          title="아이콘 변경"
          aria-label="아이콘 변경"
          onClick={() => chooseIcon(true)}
        >
          <DocIcon id={values.icon} />
        </button>
        <input
          className="wikiTitle"
          data-focus
          aria-label="문서 제목"
          placeholder="문서 제목"
          value={values.title}
          onChange={(e) => change({ title: e.target.value })}
        />
      </div>
      {renamed && (
        <small className="wikiHint">
          이 문서를 참조하는 {page!.backlinks.length}개 문서의 [[링크]]는 이전
          제목을 유지합니다.
        </small>
      )}
      <div className="wikiFields">
        <button
          type="button"
          className="wikiParent"
          aria-label="상위 문서 선택"
          onClick={() => choose("parent")}
        >
          <FileText />
          <span>상위: {parent?.title || "최상위"}</span>
        </button>
        <div className="wikiTags">
          {values.tags.map((t) => (
            <button
              type="button"
              key={t}
              aria-label={t + " 태그 제거"}
              onClick={() =>
                change({ tags: values.tags.filter((v) => v !== t) })
              }
            >
              #{t}
              <X />
            </button>
          ))}
          <input
            aria-label="태그 입력"
            placeholder={
              values.tags.length ? "태그 추가" : "태그 (Enter로 추가)"
            }
            value={tag}
            onChange={(e) => typeTag(e.target.value)}
            onBlur={() => tag.trim() && addTag()}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addTag();
              } else if (e.key === "Backspace" && !tag && values.tags.length)
                change({ tags: values.tags.slice(0, -1) });
            }}
          />
        </div>
      </div>
      <div className="wikiModes">
        <Segments
          label="편집기"
          choices={{ rich: "리치 편집", md: "마크다운 원문" }}
          value={editor}
          onChange={(v) => {
            seek(undefined);
            spot(undefined);
            show(v as "rich" | "md");
          }}
        />
        {editor === "md" && (
          <Segments
            label="편집 방식"
            choices={{ single: "단독 편집", split: "좌우 분할 편집" }}
            value={mode}
            onChange={arrange}
          />
        )}
        {outline.length > 0 && (
          <button
            type="button"
            className="toggle wikiTocToggle"
            aria-pressed={rail}
            onClick={() => {
              setRail(!rail);
              try {
                localStorage.setItem("wikiEditToc", rail ? "closed" : "open");
              } catch {}
            }}
          >
            목차
          </button>
        )}
      </div>
      <div className="wikiEditRow">
        <div
          ref={upload.box}
          className={"wikiEditBody" + (upload.drag ? " dropping" : "")}
        >
          {editor === "rich" ? (
            <Suspense
              fallback={<p className="wikiEmpty">편집기를 불러오는 중</p>}
            >
              <Rich
                key={generation}
                ref={rich}
                content={values.content}
                format={values.format}
                block={blockRef.current}
                files={allFiles}
                pages={pages.filter((p) => p.id !== id)}
                change={onRich}
                outline={setOutline}
                find={openFind}
                finding={!!finding}
                attach={async (files) =>
                  upload.add(
                    files || (desktop ? undefined : await chooseFiles()),
                  )
                }
                notice={say}
                download={(f) => void saveFile(f, say)}
              />
            </Suspense>
          ) : (
            <>
              <div className="wikiTools">
                <button
                  type="button"
                  title="찾기 · 바꾸기 (Ctrl+F / Ctrl+H)"
                  aria-label="찾기 · 바꾸기"
                  onClick={() => openFind(true)}
                >
                  <Search />
                </button>
                {tools.map(([name, icon, run]) => (
                  <button
                    type="button"
                    key={name}
                    title={name}
                    aria-label={name}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={run}
                  >
                    {icon}
                  </button>
                ))}
              </div>
              <div className={"composeBox wikiDraft " + mode}>
                <textarea
                  ref={area}
                  aria-label="문서 본문"
                  placeholder="마크다운으로 작성하세요. [[문서 제목]]으로 다른 문서를 연결합니다."
                  spellCheck={false}
                  value={values.content}
                  onChange={(e) => change({ content: e.target.value })}
                  onScroll={() => hit && reveal(hit.from, hit.to, false)}
                  onPaste={(e) => {
                    if (e.clipboardData.files.length) {
                      e.preventDefault();
                      void upload.add(Array.from(e.clipboardData.files));
                    }
                  }}
                />
                {finding && hit && area.current && (
                  <i
                    aria-hidden="true"
                    className="wikiFindMark"
                    style={{
                      top:
                        area.current.offsetTop +
                        hit.box.top -
                        area.current.scrollTop,
                      left: area.current.offsetLeft + hit.box.left,
                      width: hit.box.width,
                      height: hit.box.height,
                      display:
                        hit.box.top < area.current.scrollTop ||
                        hit.box.top >
                          area.current.scrollTop + area.current.clientHeight
                          ? "none"
                          : undefined,
                    }}
                  />
                )}
                {mode === "split" && (
                  <section
                    className="wikiScroll wikiPreview"
                    aria-label="미리보기"
                  >
                    <div className="stretchBody">
                      {preview.trim() ? (
                        <WikiText
                          text={preview}
                          format={values.format}
                          files={allFiles}
                          titles={titles}
                          open={openTitle}
                        />
                      ) : (
                        <p className="wikiEmpty">
                          미리보기가 여기에 표시됩니다.
                        </p>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </>
          )}
          <p className="wikiStatus">
            <small data-over={used > limit || undefined}>
              글자 {letters[0].toLocaleString()} (공백 제외{" "}
              {letters[1].toLocaleString()}) · 본문 {(used / 1000).toFixed(1)} /
              200KB
              {used > 180000 && " · 저장 요청 한도(262KB)에 가깝습니다"}
              {!room && " · 임시저장 공간이 부족합니다"}
            </small>
            {notice && <small role="status">{notice}</small>}
          </p>
          {richError && (
            <p role="alert" className="warning">
              {richError} · 이 변경은 아직 저장 내용에 반영되지 않았습니다.
            </p>
          )}
          <div className="wikiUploads">
            <div>
              {upload.picker}
              <span>첨부파일</span>
            </div>
            <BodyFiles
              files={allFiles}
              images={inBody.images}
              links={inBody.links}
              page={id}
              insert={insertOne}
              remove={detach}
            />
            {dead.length > 0 && (
              <div className="wikiKept">
                {dead.map((f) => (
                  <label className="remember" key={f.id}>
                    <input
                      type="checkbox"
                      checked
                      onChange={() =>
                        remove((list) => list.filter((v) => v !== f.id))
                      }
                    />
                    {f.name} 삭제 예정
                  </label>
                ))}
              </div>
            )}
            {upload.progress}
          </div>
          {finding && (
            <FindBar
              key={editor}
              {...finding}
              version={values.content}
              finder={finder}
              close={() => seek(undefined)}
            />
          )}
        </div>
        {rail && outline.length > 0 && (
          <nav className="wikiEditToc wikiScroll" aria-label="편집 중 목차">
            {outline.map((h, i) => (
              <button
                type="button"
                key={i}
                title={h.text}
                style={{ paddingLeft: 6 + (h.level - top) * 10 }}
                onClick={() => goHeading(i)}
              >
                {h.text || "(제목 없음)"}
              </button>
            ))}
          </nav>
        )}
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="wikiSave">
        <input
          aria-label="수정 사유"
          placeholder="수정 사유 (선택)"
          maxLength={200}
          value={values.summary}
          onChange={(e) => change({ summary: e.target.value })}
        />
        {savedAt > 0 && (
          <small className="wikiSaved">{hhmm(savedAt)} 임시저장됨</small>
        )}
        <button
          type="button"
          className="outline"
          disabled={saving}
          onClick={() => {
            const issue = rich.current?.flush();
            if (issue && !issue.ok)
              return warn(
                "저장 형식으로 옮길 수 없습니다: " +
                  (issue.issues[0]?.text || ""),
              );
            if (tag.trim()) addTag();
            // Let a tag typed just now reach the stored copy.
            setTimeout(() => keeper.current(true));
          }}
        >
          임시저장
        </button>
        <button
          type="button"
          className="outline"
          disabled={saving}
          onClick={cancel}
        >
          취소
        </button>
        <button
          type="button"
          className="solid"
          title="Ctrl+S"
          disabled={locked || trashed}
          onClick={() => void save()}
        >
          {saving ? "저장 중…" : "저장"}
        </button>
      </div>
      {iconOpen && (
        <IconPicker
          value={values.icon}
          pick={(icon) => {
            change({ icon });
            chooseIcon(false);
          }}
          close={() => chooseIcon(false)}
        />
      )}
      {picker === "parent" && (
        <Picker
          label="상위 문서 선택"
          placeholder="문서 이름으로 찾기"
          first={{
            name: "최상위에 두기",
            pick: () => {
              change({ parent_id: "" });
              choose("");
            },
          }}
          items={pages
            .filter((p) => !below.has(p.id))
            .map((p) => ({ id: p.id, name: p.title, hint: path(p.parent_id) }))}
          pick={(parent_id) => {
            change({ parent_id });
            choose("");
          }}
          close={() => choose("")}
        />
      )}
      {picker === "link" && (
        <Picker
          label="문서 링크 삽입"
          placeholder="연결할 문서 찾기"
          items={pages
            .filter((p) => p.id !== id)
            .map((p) => ({ id: p.id, name: p.title, hint: path(p.parent_id) }))}
          pick={(key) => {
            const title = pages.find((p) => p.id === key)?.title;
            choose("");
            if (title)
              frame(() => {
                const el = area.current;
                if (el)
                  replace(
                    el.selectionStart,
                    el.selectionEnd,
                    "[[" + title + "]]",
                  );
              });
          }}
          close={() => choose("")}
        />
      )}
      {conflict && (
        <Modal
          label="동시 수정 충돌"
          className="panel confirmDialog wikiConflict"
          close={() => collide(undefined)}
        >
          <h3>다른 사용자가 먼저 저장했습니다</h3>
          <p>
            {conflict.by} 님이 새 버전(v{conflict.version})을 저장했습니다. 내
            편집은 v{base} 기준입니다. 최신 버전을 불러오면 내 변경 내용과
            추가한 첨부는 사라지므로, 필요하면 본문을 먼저 복사하세요. 덮어써도
            상대방의 내용은 버전 이력에 남습니다.
          </p>
          <CopyButton text={values.content} label="내 본문 복사" />
          <div>
            <button type="button" data-focus data-dismiss>
              계속 편집
            </button>
            <button type="button" onClick={() => void fetchLatest()}>
              최신 버전 불러오기
            </button>
            <button
              type="button"
              className="destructive"
              onClick={() => {
                collide(undefined);
                void save(true);
              }}
            >
              내 내용으로 덮어쓰기
            </button>
          </div>
        </Modal>
      )}
      {dialog}
    </div>
  );
}
