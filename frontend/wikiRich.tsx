// The rich editor. Loaded with import() only when editing starts, so reading a
// page never pays for Tiptap. The Markdown string stays the source of truth:
// every change is written back through saveWiki against the opening session.
import React, {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Editor } from "@tiptap/core";
import { TextSelection, NodeSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { closeHistory } from "@tiptap/pm/history";
import { findPlugin, richFinder } from "./wikiFindRich";
import type { Finder } from "./wikiFind";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  ChevronDown,
  CircleHelp,
  Code,
  Columns3,
  Combine,
  Highlighter,
  Image as ImageIcon,
  Info,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  MoreHorizontal,
  Minus,
  PaintBucket,
  Paperclip,
  Quote,
  Redo2,
  RemoveFormatting,
  Rows3,
  Split,
  SquareCode,
  Strikethrough,
  Superscript,
  Subscript,
  Table,
  Trash2,
  Underline,
  Undo2,
  Globe,
  ListCollapse,
  FileText,
  Search,
} from "lucide-react";
import {
  fileHref,
  fileId,
  openWiki,
  palettes,
  saveWiki,
  type Doc,
  type Format,
  type Saved,
} from "./wikiConv";
import { extensions, WikiImage } from "./wikiSchema";
import { tableFromTsv, tablesFromHtml } from "./wikiPaste";
import { Viewer } from "./extras";
import { desktop, type FileMeta } from "./transport";

const names: Record<string, string> = {
  default: "기본",
  muted: "흐리게",
  teal: "청록",
  blue: "파랑",
  red: "빨강",
  amber: "주황",
  green: "초록",
  purple: "보라",
  yellow: "노랑",
  mint: "민트",
  gray: "회색",
  info: "안내",
  warn: "주의",
  ok: "확인",
  err: "경고",
};

export type Heading = { text: string; level: number };
export type RichHandle = {
  finder: () => Finder | undefined;
  goHeading: (index: number) => void;
  flush: () => Saved;
  insertFiles: (files: FileMeta[]) => void;
  block: () => number;
  focus: () => void;
};
type Props = {
  // Headings as they are typed, for the outline beside the editor.
  outline?: (list: Heading[]) => void;
  find?: (replacing: boolean) => void;
  finding?: boolean;
  content: string;
  format: Format;
  files: FileMeta[];
  pages: { id: string; title: string }[];
  block?: number;
  templates?: boolean; // images and download links are not allowed
  label?: string;
  change: (saved: Saved) => void;
  // Uploads the given files, or opens the picker, and returns what arrived.
  attach?: (files?: File[]) => Promise<FileMeta[]>;
  notice: (text: string) => void;
  download: (file: FileMeta) => void;
};

type Item = {
  label: string;
  run?: () => void;
  icon?: React.ReactNode;
  off?: boolean;
  on?: boolean;
  sub?: Item[];
  rule?: boolean;
};

function Menu({
  x,
  y,
  items,
  close,
}: {
  x: number;
  y: number;
  items: Item[];
  close: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [open, show] = useState(-1);
  // Keep the whole menu on screen, whatever its containing block is.
  // Use offsetWidth/offsetHeight so an enter transform (scale) cannot under-clamp.
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.left = el.style.top = "0px";
    const base = el.getBoundingClientRect();
    const w = el.offsetWidth || base.width;
    const h = el.offsetHeight || base.height;
    const left = Math.max(4, Math.min(x, innerWidth - w - 4));
    const top = Math.max(4, Math.min(y, innerHeight - h - 4));
    el.style.left = left - base.left + "px";
    el.style.top = top - base.top + "px";
    el.dataset.flip = String(left + w * 2 > innerWidth);
    el.focus();
  }, [x, y]);
  useEffect(() => {
    const away = (e: Event) => {
      const t = e.target as Element;
      // The button that opened it toggles it from its own click.
      if (t.closest?.('[aria-haspopup="menu"]')) return;
      if (!box.current?.contains(t)) close();
    };
    addEventListener("pointerdown", away, true);
    addEventListener("resize", close);
    addEventListener("blur", close);
    return () => {
      removeEventListener("pointerdown", away, true);
      removeEventListener("resize", close);
      removeEventListener("blur", close);
    };
  }, []);
  const row = (item: Item, i: number, nested?: boolean) =>
    item.rule ? (
      <hr key={i} />
    ) : (
      <div
        key={i}
        className="rtSubWrap"
        onPointerEnter={() => !nested && show(item.sub ? i : -1)}
      >
        <button
          type="button"
          role="menuitem"
          disabled={item.off}
          aria-haspopup={item.sub ? "menu" : undefined}
          aria-expanded={item.sub ? open === i : undefined}
          onClick={() => {
            if (item.sub) return show(open === i ? -1 : i);
            close();
            item.run?.();
          }}
        >
          {item.icon}
          <span>{item.label}</span>
          {item.sub && <b aria-hidden="true">▸</b>}
        </button>
        {item.sub && open === i && (
          <div className="rtMenu rtSub" role="menu">
            {item.sub.map((s, j) => row(s, j, true))}
          </div>
        )}
      </div>
    );
  return (
    <div
      ref={box}
      className="rtMenu"
      role="menu"
      aria-label="편집 메뉴"
      tabIndex={-1}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const all = [
          ...box.current!.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        ];
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[
          (at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length
        ]?.focus();
      }}
    >
      {items.map((item, i) => row(item, i))}
    </div>
  );
}

// ------------------------------------------------------------ Editor helpers

const topIndex = (editor: Editor) => editor.state.selection.$from.index(0);
function goToBlock(editor: Editor, index: number) {
  const { doc } = editor.state;
  let pos = 0;
  for (let i = 0; i < Math.min(index, doc.childCount - 1); i++)
    pos += doc.child(i).nodeSize;
  editor.commands.setTextSelection(
    TextSelection.near(doc.resolve(Math.min(pos + 1, doc.content.size))).from,
  );
  (editor.view.nodeDOM(pos) as HTMLElement | null)?.scrollIntoView({
    block: "nearest",
  });
}

function moveBlock(editor: Editor, by: -1 | 1) {
  const { state, view } = editor;
  const { $from } = state.selection;
  const i = $from.index(0),
    j = i + by;
  if (j < 0 || j >= state.doc.childCount) return false;
  const node = state.doc.child(i);
  let from = 0;
  for (let k = 0; k < i; k++) from += state.doc.child(k).nodeSize;
  const to =
    by < 0
      ? from - state.doc.child(j).nodeSize
      : from + state.doc.child(j).nodeSize;
  const offset = state.selection.from - from;
  const tr = state.tr.delete(from, from + node.nodeSize).insert(to, node);
  tr.setSelection(TextSelection.near(tr.doc.resolve(to + offset)));
  view.dispatch(tr.scrollIntoView());
  return true;
}
function topRange(editor: Editor) {
  const { $from } = editor.state.selection;
  const i = $from.index(0);
  let from = 0;
  for (let k = 0; k < i; k++) from += editor.state.doc.child(k).nodeSize;
  const node = editor.state.doc.maybeChild(i);
  return node && { from, to: from + node.nodeSize, node };
}

type TableAt = {
  node: any;
  pos: number;
  map: TableMap;
  // Selected rectangle, or the cell with the cursor.
  left: number;
  right: number;
  top: number;
  bottom: number;
  many: boolean;
};
function tableAt(editor: Editor): TableAt | undefined {
  const sel = editor.state.selection;
  const $pos =
    sel instanceof CellSelection ? sel.$anchorCell : (sel.$from as any);
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d);
    if (node.type.name !== "table") continue;
    const pos = $pos.before(d),
      map = TableMap.get(node);
    let rect;
    if (sel instanceof CellSelection)
      rect = map.rectBetween(
        sel.$anchorCell.pos - pos - 1,
        sel.$headCell.pos - pos - 1,
      );
    else {
      let cell = $pos.depth;
      while (cell > d + 2) cell--;
      rect = map.findCell($pos.before(d + 2) - pos - 1);
    }
    return { node, pos, map, ...rect, many: sel instanceof CellSelection };
  }
}
const range = (a: number, b: number) =>
  Array.from({ length: b - a }, (_, i) => a + i);

// Every anchor cell of the table once, with its grid position.
function cells(t: TableAt) {
  const seen = new Set<number>();
  const out: { pos: number; r: number; c: number; node: any }[] = [];
  t.map.map.forEach((pos, i) => {
    if (seen.has(pos)) return;
    seen.add(pos);
    out.push({
      pos,
      r: Math.floor(i / t.map.width),
      c: i % t.map.width,
      node: t.node.nodeAt(pos),
    });
  });
  return out;
}
function setCells(
  editor: Editor,
  t: TableAt,
  pick: (cell: { r: number; c: number; node: any }) => object | undefined,
) {
  const tr = editor.state.tr;
  for (const cell of cells(t)) {
    const attrs = pick(cell);
    if (attrs)
      tr.setNodeMarkup(t.pos + 1 + cell.pos, undefined, {
        ...cell.node.attrs,
        ...attrs,
      });
  }
  editor.view.dispatch(tr);
}
const dom = (editor: Editor, pos: number) =>
  editor.view.nodeDOM(pos) as HTMLElement;
function columnWidths(editor: Editor, t: TableAt) {
  const widths: number[] = Array(t.map.width).fill(0);
  for (const cell of cells(t)) {
    const span = cell.node.attrs.colspan;
    const w = dom(editor, t.pos + 1 + cell.pos).offsetWidth / span;
    for (let c = cell.c; c < cell.c + span; c++)
      if (span === 1 || !widths[c]) widths[c] = w;
  }
  return widths.map((w) => Math.max(40, Math.round(w || 120)));
}
function setWidths(editor: Editor, t: TableAt, widths: number[] | null) {
  setCells(editor, t, ({ c, node }) => ({
    colwidth: widths && widths.slice(c, c + node.attrs.colspan),
  }));
}
// With a multi-column selection only those columns are evened out.
function equalColumns(editor: Editor) {
  const t = tableAt(editor);
  if (!t) return;
  const widths = columnWidths(editor, t);
  const chosen =
    t.many && t.right - t.left > 1
      ? range(t.left, t.right)
      : range(0, t.map.width);
  const each = Math.round(
    chosen.reduce((n, c) => n + widths[c], 0) / chosen.length,
  );
  for (const c of chosen) widths[c] = Math.max(40, Math.min(2000, each));
  setWidths(editor, t, widths);
}
function rowPositions(t: TableAt) {
  const out: number[] = [];
  let pos = t.pos + 1;
  t.node.forEach((row: any) => {
    out.push(pos);
    pos += row.nodeSize;
  });
  return out;
}
function equalRows(editor: Editor) {
  const t = tableAt(editor);
  if (!t) return;
  const rows = rowPositions(t);
  const chosen =
    t.many && t.bottom - t.top > 1
      ? range(t.top, t.bottom)
      : range(0, rows.length);
  const height = Math.min(
    2000,
    Math.max(24, ...chosen.map((r) => dom(editor, rows[r]).offsetHeight)),
  );
  const tr = editor.state.tr;
  for (const r of chosen)
    tr.setNodeMarkup(rows[r], undefined, {
      ...t.node.child(r).attrs,
      height,
    });
  editor.view.dispatch(tr);
}
function fullWidth(editor: Editor) {
  const t = tableAt(editor);
  if (!t) return;
  const room = editor.view.dom.clientWidth - 2;
  const each = Math.max(40, Math.floor(room / t.map.width));
  setWidths(editor, t, Array(t.map.width).fill(each));
}
// Alignment belongs to a whole column in the stored format.
function alignColumns(editor: Editor, align: string | null) {
  const t = tableAt(editor);
  if (!t) return;
  setCells(editor, t, ({ c }) =>
    c >= t.left && c < t.right ? { align } : undefined,
  );
}
function shade(editor: Editor, key: "bg" | "valign", value: string | null) {
  const t = tableAt(editor);
  if (!t) return;
  setCells(editor, t, ({ r, c }) =>
    c >= t.left && c < t.right && r >= t.top && r < t.bottom
      ? { [key]: value }
      : undefined,
  );
}

function headingsOf(editor: Editor) {
  const out: (Heading & { pos: number })[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "heading" && node.attrs.level <= 4)
      out.push({ text: node.textContent, level: node.attrs.level, pos });
    return !node.isTextblock;
  });
  return out;
}

const imageAt = (editor: Editor) => {
  const sel = editor.state.selection;
  return sel instanceof NodeSelection && sel.node.type.name === "wikiImage"
    ? sel.node
    : undefined;
};

// ------------------------------------------------------------------- Images

function imageView(files: () => FileMeta[], zoom: (id: string) => void) {
  return WikiImage.extend({
    addNodeView() {
      return ({ node }) => {
        const box = document.createElement("span");
        box.className = "ltImage";
        box.contentEditable = "false";
        const frame = document.createElement("button");
        frame.type = "button";
        frame.tabIndex = -1;
        const img = document.createElement("img");
        img.draggable = false;
        const caption = document.createElement("span");
        caption.className = "ltCaption";
        frame.append(img);
        box.append(frame, caption);
        let shown = "";
        const paint = (n: any) => {
          const { id, w, align, caption: text } = n.attrs;
          box.dataset.wikiImage = id;
          box.dataset.w = w;
          box.dataset.align = align;
          caption.textContent = text;
          caption.hidden = !text;
          const file = files().find((f) => f.id === id && !f.deleted);
          img.alt = text || file?.name || "이미지";
          if (file?.width && file.height) {
            box.style.maxWidth = file.width + "px";
            frame.style.aspectRatio = file.width + " / " + file.height;
          }
          if (shown === id) return;
          shown = id;
          if (!desktop) img.src = "/api/v1/files/" + id + "/preview";
          else
            desktop
              .Preview(id)
              .then((url) => shown === id && (img.src = url))
              .catch(() => {});
        };
        frame.ondblclick = () => zoom(node.attrs.id);
        paint(node);
        return {
          dom: box,
          update: (next) => {
            if (next.type.name !== "wikiImage") return false;
            node = next;
            paint(next);
            return true;
          },
          ignoreMutation: () => true,
        };
      };
    },
  });
}

// ---------------------------------------------------------------- Component

type Suggest = {
  kind: "slash" | "link";
  from: number;
  query: string;
  x: number;
  y: number;
  at: number;
};

const Rich = React.forwardRef<RichHandle, Props>(function Rich(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  // Files that arrived before the parent re-rendered with them.
  const extra = useRef<FileMeta[]>([]);
  const known = () => [
    ...live.current.files,
    ...extra.current.filter((f) =>
      live.current.files.every((v) => v.id !== f.id),
    ),
  ];
  const live = useRef(props);
  live.current = props;
  const [editor, setEditor] = useState<Editor>();
  const [, redraw] = useState(0);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    items: Item[];
    owner?: string;
  }>();
  const [suggest, setSuggest] = useState<Suggest>();
  const [prompt, setPrompt] = useState<{
    label: string;
    value: string;
    done: (v: string) => void;
  }>();
  const [help, setHelp] = useState(false);
  const [zoomed, setZoom] = useState("");
  const [narrow, setNarrow] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  // The handlers below are created once, so they read through this ref.
  const popup = useRef<{
    suggest?: Suggest;
    items: Item[];
    timer: number;
    dirty: boolean;
    closed?: number;
    context?: (x: number, y: number) => void;
  }>({ items: [], timer: 0, dirty: false });
  popup.current.suggest = suggest;
  // Untouched blocks keep their bytes because saving is always done against
  // the text this editor opened with.
  const [session] = useState(() => openWiki(props.content, props.format));

  function flush(): Saved {
    clearTimeout(popup.current.timer);
    if (!editor || !popup.current.dirty)
      return {
        ok: true,
        source: live.current.content,
        format: live.current.format,
        issues: [],
      };
    const saved = saveWiki(session, editor.getJSON() as Doc);
    if (saved.ok) popup.current.dirty = false;
    live.current.change(saved);
    return saved;
  }
  const flusher = useRef(flush);
  flusher.current = flush;

  function insertFiles(files: FileMeta[]) {
    if (!editor || !files.length) return;
    extra.current.push(...files);
    const nodes: any[] = files.map((f) =>
      f.preview
        ? {
            type: "wikiImage",
            attrs: { id: f.id, caption: "", w: "75", align: "left" },
          }
        : {
            type: "text",
            text: f.name,
            marks: [{ type: "link", attrs: { href: fileHref(f.id) } }],
          },
    );
    const content = nodes.flatMap((n, i) =>
      i ? [{ type: "text", text: " " }, n] : [n],
    );
    const sel = editor.state.selection;
    // An image or link never replaces what is selected.
    const at = sel instanceof CellSelection ? sel.$headCell.pos + 2 : sel.to;
    editor.chain().focus().insertContentAt(at, content).run();
  }
  async function attach(files?: File[]) {
    const { templates, attach, notice } = live.current;
    if (templates || !attach)
      return notice("템플릿에는 본문 이미지나 첨부 링크를 포함할 수 없습니다.");
    insertFiles(await attach(files));
  }
  const attacher = useRef(attach);
  attacher.current = attach;
  const inserter = useRef(insertFiles);
  inserter.current = insertFiles;

  useEffect(() => {
    const Image = imageView(known, (id) => setZoom(id));
    let composing = false;
    const look = (e: Editor) => {
      const { selection } = e.state;
      const { $from } = selection;
      if (
        !selection.empty ||
        composing ||
        e.view.composing ||
        $from.parent.type.name !== "paragraph" ||
        e.isActive("code")
      )
        return setSuggest(undefined);
      const before = $from.parent.textBetween(
        0,
        $from.parentOffset,
        undefined,
        "\ufffc",
      );
      const link = /\[\[([^[\]\ufffc]{0,40})$/.exec(before);
      const slash = /(?:^|\s)\/([^\s/\ufffc]{0,20})$/.exec(before);
      const found = link || slash;
      if (!found) {
        popup.current.closed = undefined;
        return setSuggest(undefined);
      }
      const from = selection.from - found[1].length - (link ? 2 : 1);
      if (popup.current.closed === from) return setSuggest(undefined);
      const c = e.view.coordsAtPos(selection.from);
      setSuggest((old) => ({
        kind: link ? "link" : "slash",
        from,
        query: found[1],
        x: c.left,
        y: c.bottom + 4,
        at: old?.query === found[1] ? old.at : 0,
      }));
    };
    let outlined = "";
    function report(of: Editor) {
      const list = headingsOf(of).map(({ text, level }) => ({ text, level }));
      const next = JSON.stringify(list);
      if (next === outlined) return;
      outlined = next;
      live.current.outline?.(list);
    }
    const e = new Editor({
      element: host.current!,
      extensions: extensions.map((x) => (x.name === "wikiImage" ? Image : x)),
      content: session.doc as any,
      injectCSS: false,
      editorProps: {
        attributes: {
          class: "wikiText rtBody",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": live.current.label || "문서 본문",
          spellcheck: "false",
        },
        handleDOMEvents: {
          compositionstart: () => {
            composing = true;
            return false;
          },
          compositionend: () => {
            composing = false;
            return false;
          },
          click: (view, event) => {
            const a = (event.target as HTMLElement).closest("a");
            if (!a) return false;
            event.preventDefault();
            const href = a.getAttribute("href") || "";
            const id = fileId(href);
            const file = known().find((f) => f.id === id);
            if (file) live.current.download(file);
            else if (href && !id)
              navigator.clipboard
                ?.writeText(href)
                .then(() => live.current.notice("주소를 복사했습니다."))
                .catch(() => live.current.notice(href));
            return false;
          },
        },
        handleKeyDown: (view, event) => {
          if (event.isComposing || event.keyCode === 229) return false;
          const { suggest, items } = popup.current;
          if (suggest && items.length) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const by = event.key === "ArrowDown" ? 1 : -1;
              setSuggest({
                ...suggest,
                at: (suggest.at + by + items.length) % items.length,
              });
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              (items[suggest.at] || items[0]).run!();
              return true;
            }
            if (event.key === "Escape") {
              popup.current.closed = suggest.from;
              setSuggest(undefined);
              event.stopPropagation();
              return true;
            }
          }
          const mod = event.ctrlKey || event.metaKey;
          if (event.altKey && !mod && /^Arrow(Up|Down)$/.test(event.key)) {
            moveBlock(e, event.key === "ArrowUp" ? -1 : 1);
            return true;
          }
          if (mod && event.key === "\\") {
            e.chain().focus().unsetAllMarks().run();
            return true;
          }
          if (mod && event.key.toLowerCase() === "k") {
            event.stopPropagation();
            url(e);
            return true;
          }
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            const c = view.coordsAtPos(view.state.selection.from);
            popup.current.context?.(c.left, c.bottom);
            return true;
          }
          return false;
        },
        transformPastedHTML: (html) =>
          html.replace(/<img\b[^>]*>/gi, (tag) =>
            /data-wiki-image/.test(tag) ? tag : "",
          ),
        handlePaste: (view, event) => {
          const data = event.clipboardData;
          if (!data) return false;
          const html = data.getData("text/html"),
            text = data.getData("text/plain");
          const inTable = e.isActive("table"),
            inCode = e.isActive("codeBlock");
          if (!inCode && !inTable && /<table[\s>]/i.test(html)) {
            const got = tablesFromHtml(html);
            if (got) {
              e.commands.insertContent(got.blocks);
              if (got.flattened)
                live.current.notice(
                  "표 안의 목록·중첩 표는 줄바꿈 글로 바꿔 붙였습니다.",
                );
              return true;
            }
          }
          if (!inCode && !inTable && !html && text.includes("\t")) {
            const table = tableFromTsv(text);
            if (table) return e.commands.insertContent(table);
          }
          // A picture alone. Spreadsheets also offer one next to the text.
          const images = [...data.files].filter((f) =>
            f.type.startsWith("image/"),
          );
          if (images.length && !/<table[\s>]/i.test(html) && !text.trim()) {
            void attacher.current(images);
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor }) => {
        popup.current.dirty = true;
        clearTimeout(popup.current.timer);
        popup.current.timer = window.setTimeout(() => flusher.current(), 250);
        look(editor);
      },
      onSelectionUpdate: ({ editor }) => look(editor),
      onTransaction: ({ editor, transaction }) => {
        if (transaction.docChanged) report(editor);
        redraw((n) => n + 1);
      },
      onBlur: () => setSuggest(undefined),
    });
    e.registerPlugin(findPlugin());
    report(e);
    setEditor(e);
    if (live.current.block) goToBlock(e, live.current.block);
    return () => {
      clearTimeout(popup.current.timer);
      // Leaving the editor must not lose the last keystrokes.
      if (popup.current.dirty) {
        const saved = saveWiki(session, e.getJSON() as Doc);
        if (saved.ok) live.current.change(saved);
      }
      e.destroy();
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      flush: () => flusher.current(),
      insertFiles: (files) => inserter.current(files),
      block: () => (editor ? topIndex(editor) : 0),
      focus: () => editor?.commands.focus(),
      finder: () => (editor ? richFinder(editor) : undefined),
      goHeading: (index) => {
        const at = editor && headingsOf(editor)[index];
        if (!editor || !at) return;
        editor
          .chain()
          .setTextSelection(at.pos + 1)
          .focus(undefined, { scrollIntoView: false })
          .run();
        (editor.view.nodeDOM(at.pos) as HTMLElement | null)?.scrollIntoView({
          block: "start",
        });
      },
    }),
    [editor],
  );

  // Row height: drag the bottom edge of a row. It is a minimum, never a clip.
  // With several rows or columns selected, dragging one of their borders gives
  // all of them that size in one step.
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom as HTMLElement;
    const cellAt = (e: MouseEvent) => {
      const cell = (e.target as HTMLElement).closest?.(
        "td, th",
      ) as HTMLElement | null;
      return cell && root.contains(cell) ? cell : undefined;
    };
    const rowAt = (e: MouseEvent) => {
      const cell = cellAt(e);
      if (!cell) return;
      const box = cell.getBoundingClientRect();
      if (box.bottom - e.clientY > 5 || box.right - e.clientX < 8) return;
      return cell.parentElement as HTMLTableRowElement;
    };
    // A column border of a multi-column selection, under the pointer.
    const columnAt = (e: MouseEvent) => {
      const cell = cellAt(e);
      const t = cell && tableAt(editor);
      if (!cell || !t || !t.many || t.right - t.left < 2) return;
      const pos = editor.view.posAtDOM(cell, 0) - 1;
      if (pos <= t.pos || pos >= t.pos + t.node.nodeSize) return;
      const box = cell.getBoundingClientRect();
      const at = t.map.findCell(pos - t.pos - 1);
      const column =
        box.right - e.clientX <= 5
          ? at.right - 1
          : e.clientX - box.left <= 5
            ? at.left - 1
            : -1;
      if (column < t.left || column >= t.right) return;
      return { t, column, cell };
    };
    const move = (e: MouseEvent) => {
      if (!e.buttons) root.classList.toggle("rtRowResize", !!rowAt(e));
    };
    // The editor redraws what is styled from outside, so a drag is shown as a
    // line and the size is set on release.
    function guide(
      kind: string,
      style: Partial<CSSStyleDeclaration>,
      drag: (m: MouseEvent, line: HTMLElement) => void,
      done: () => void,
    ) {
      const line = document.createElement("div");
      line.className = kind;
      Object.assign(line.style, style);
      (root.closest("dialog") || document.body).appendChild(line);
      const moved = (m: MouseEvent) => drag(m, line);
      const up = () => {
        removeEventListener("mousemove", moved);
        removeEventListener("mouseup", up);
        line.remove();
        done();
      };
      addEventListener("mousemove", moved);
      addEventListener("mouseup", up);
    }
    function dragColumn(
      e: MouseEvent,
      hit: NonNullable<ReturnType<typeof columnAt>>,
    ) {
      const { t, column, cell } = hit;
      const widths = columnWidths(editor!, t);
      const from = e.clientX,
        start = widths[column];
      let width = start;
      const box = cell.closest("table")!.getBoundingClientRect();
      const edge = e.clientX;
      guide(
        "rtColGuide",
        {
          left: edge + "px",
          top: box.top + "px",
          height: box.height + "px",
        },
        (m, line) => {
          width = Math.max(40, Math.min(2000, start + m.clientX - from));
          line.style.left = edge + width - start + "px";
        },
        () => {
          if (width === start) return;
          for (let c = t.left; c < t.right; c++) widths[c] = Math.round(width);
          editor!.view.dispatch(closeHistory(editor!.state.tr));
          setWidths(editor!, t, widths);
        },
      );
    }
    const down = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const column = columnAt(e);
      if (column) {
        e.preventDefault();
        e.stopPropagation();
        return dragColumn(e, column);
      }
      const row = rowAt(e);
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      // Read before the drag: a redraw would leave this element detached.
      const pos = editor.view.posAtDOM(row, 0) - 1;
      const $row = editor.state.doc.resolve(pos);
      const t = tableAt(editor);
      const index = $row.index();
      const together =
        t?.many &&
        t.pos === $row.before() &&
        t.bottom - t.top > 1 &&
        index >= t.top &&
        index < t.bottom;
      const targets = together
        ? range(t.top, t.bottom).map((r) => rowPositions(t)[r])
        : [pos];
      const from = e.clientY,
        start = row.offsetHeight;
      let height = start;
      const box = row.getBoundingClientRect();
      guide(
        "rtRowGuide",
        {
          left: box.left + "px",
          width: box.width + "px",
          top: e.clientY + "px",
        },
        (m, line) => {
          height = Math.max(24, Math.min(2000, start + m.clientY - from));
          line.style.top = box.top + height + "px";
        },
        () => {
          if (height === start) return;
          const tr = closeHistory(editor.state.tr);
          for (const at of targets) {
            const node = tr.doc.nodeAt(at);
            if (node?.type.name === "tableRow")
              tr.setNodeMarkup(at, undefined, {
                ...node.attrs,
                height: Math.round(height),
              });
          }
          editor.view.dispatch(tr);
        },
      );
    };
    root.addEventListener("mousemove", move);
    root.addEventListener("mousedown", down, true);
    return () => {
      root.removeEventListener("mousemove", move);
      root.removeEventListener("mousedown", down, true);
    };
  }, [editor]);

  // The selection toolbar waits for the mouse to be let go, and follows
  // scrolling and resizing.
  const [pressed, press] = useState(false);
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom as HTMLElement;
    const down = (e: MouseEvent) => e.button === 0 && press(true);
    const up = () => press(false);
    const follow = () => {
      if (!editor.state.selection.empty) redraw((n) => n + 1);
    };
    root.addEventListener("mousedown", down, true);
    addEventListener("mouseup", up, true);
    addEventListener("scroll", follow, true);
    addEventListener("resize", follow);
    return () => {
      root.removeEventListener("mousedown", down, true);
      removeEventListener("mouseup", up, true);
      removeEventListener("scroll", follow, true);
      removeEventListener("resize", follow);
    };
  }, [editor]);

  useEffect(() => {
    const watch = new ResizeObserver(([entry]) =>
      setNarrow(entry.contentRect.width < 760),
    );
    if (bar.current) watch.observe(bar.current);
    return () => watch.disconnect();
  }, [editor]);

  function url(e: Editor) {
    setPrompt({
      label: "URL 링크 (비우면 링크 제거)",
      value: e.getAttributes("link").href || "https://",
      done: (value) => {
        const href = value.trim();
        const chain = e.chain().focus().extendMarkRange("link");
        if (!href || href === "https://") return void chain.unsetLink().run();
        if (!/^(https?:|mailto:)/i.test(href))
          return live.current.notice(
            "http, https, mailto 주소만 넣을 수 있습니다.",
          );
        if (e.state.selection.empty && !e.isActive("link"))
          e.chain()
            .focus()
            .insertContent({
              type: "text",
              text: href,
              marks: [{ type: "link", attrs: { href } }],
            })
            .run();
        else chain.setLink({ href }).run();
      },
    });
  }

  // Everything the toolbar, the menu and the slash list can do.
  const act = useMemo(() => {
    if (!editor) return;
    const e = editor;
    const chain = () => e.chain().focus();
    const mark = (
      label: string,
      name: string,
      icon: React.ReactNode,
    ): Item => ({
      label,
      icon,
      on: e.isActive(name),
      run: () => chain().toggleMark(name).run(),
    });
    const color = (name: string, value: string) => () =>
      void (value === "default" || !value
        ? chain().unsetMark(name).run()
        : chain().setMark(name, { color: value }).run());
    const block = (): Item[] => [
      {
        label: "본문",
        on: e.isActive("paragraph"),
        run: () => chain().setNode("paragraph").run(),
      },
      ...[1, 2, 3, 4].map((level) => ({
        label: "제목 " + level,
        on: e.isActive("heading", { level }),
        run: () => chain().setNode("heading", { level }).run(),
      })),
    ];
    const lists = (): Item[] => [
      {
        label: "글머리 목록",
        icon: <List />,
        on: e.isActive("bulletList"),
        run: () => chain().toggleBulletList().run(),
      },
      {
        label: "번호 목록",
        icon: <ListOrdered />,
        on: e.isActive("orderedList"),
        run: () => chain().toggleOrderedList().run(),
      },
      {
        label: "체크리스트",
        icon: <ListChecks />,
        on: e.isActive("taskList"),
        run: () => chain().toggleTaskList().run(),
      },
    ];
    const quote = (): Item => ({
      label: "인용",
      icon: <Quote />,
      on: e.isActive("blockquote"),
      run: () => chain().toggleBlockquote().run(),
    });
    const callouts = (): Item[] =>
      palettes.callout.map((kind) => ({
        label: names[kind] + " 상자",
        icon: <Info />,
        on: e.isActive("callout", { kind }),
        run: () => {
          if (e.isActive("callout", { kind })) chain().lift("callout").run();
          else if (e.isActive("callout"))
            chain().updateAttributes("callout", { kind }).run();
          else chain().wrapIn("callout", { kind }).run();
        },
      }));
    const toggle = (): Item => ({
      label: "접기 블록",
      icon: <ListCollapse />,
      run: () =>
        chain()
          .insertContent({
            type: "details",
            content: [
              {
                type: "detailsSummary",
                content: [{ type: "text", text: "펼치기" }],
              },
              { type: "detailsContent", content: [{ type: "paragraph" }] },
            ],
          })
          .run(),
    });
    const codeBlock = (): Item => ({
      label: "코드 블록",
      icon: <SquareCode />,
      on: e.isActive("codeBlock"),
      run: () => chain().toggleCodeBlock().run(),
    });
    const rule = (): Item => ({
      label: "구분선",
      icon: <Minus />,
      run: () => chain().setHorizontalRule().run(),
    });
    const table = (rows = 3, cols = 3): Item => ({
      label: "표",
      icon: <Table />,
      run: () => chain().insertTable({ rows, cols, withHeaderRow: true }).run(),
    });
    const files = (): Item[] =>
      live.current.templates
        ? []
        : [
            {
              label: "이미지",
              icon: <ImageIcon />,
              run: () => void attacher.current(),
            },
            {
              label: "첨부 링크",
              icon: <Paperclip />,
              run: () => void attacher.current(),
            },
          ];
    const wikiLink = (): Item => ({
      label: "[[위키 문서 링크]]",
      icon: <Link2 />,
      run: () => {
        chain().insertContent("[[").run();
      },
    });
    const align = (): Item[] =>
      (
        [
          ["왼쪽 정렬", "left", <AlignLeft />],
          ["가운데 정렬", "center", <AlignCenter />],
          ["오른쪽 정렬", "right", <AlignRight />],
        ] as const
      ).map(([label, value, icon]) => ({
        label,
        icon,
        on: e.isActive("align", { align: value }),
        run: () => {
          if (e.isActive("table"))
            return alignColumns(e, value === "left" ? null : value);
          if (imageAt(e))
            return void chain()
              .updateAttributes("wikiImage", { align: value })
              .run();
          if (value === "left") return void chain().lift("align").run();
          if (e.isActive("align"))
            chain().updateAttributes("align", { align: value }).run();
          else chain().wrapIn("align", { align: value }).run();
        },
      }));
    const textColors = (): Item[] =>
      palettes.color.map((v) => ({
        label: names[v],
        icon: <i className="rtSwatch" data-color={v} />,
        run: color("textStyle", v),
      }));
    const highlights = (): Item[] => [
      { label: "형광 없음", run: color("highlight", "") },
      ...palettes.bg.map((v) => ({
        label: names[v],
        icon: <i className="rtSwatch" data-bg={v} />,
        run: color("highlight", v),
      })),
    ];
    const shades = (): Item[] => [
      { label: "음영 없음", run: () => shade(e, "bg", null) },
      ...palettes.cell_bg.map((v) => ({
        label: names[v],
        icon: <i className="rtSwatch" data-bg={v} />,
        run: () => shade(e, "bg", v),
      })),
    ];
    const valigns = (): Item[] =>
      (
        [
          ["위", "top"],
          ["중간", "middle"],
          ["아래", "bottom"],
        ] as const
      ).map(([label, v]) => ({
        label: "세로 " + label,
        run: () => shade(e, "valign", v),
      }));
    const rowsAdd = (): Item[] => [
      { label: "위에 행 추가", run: () => chain().addRowBefore().run() },
      { label: "아래에 행 추가", run: () => chain().addRowAfter().run() },
    ];
    const colsAdd = (): Item[] => [
      { label: "왼쪽에 열 추가", run: () => chain().addColumnBefore().run() },
      { label: "오른쪽에 열 추가", run: () => chain().addColumnAfter().run() },
    ];
    const merge = (): Item => ({
      label: "셀 병합",
      icon: <Combine />,
      off: !e.can().mergeCells(),
      run: () => chain().mergeCells().run(),
    });
    const split = (): Item => ({
      label: "셀 분할",
      icon: <Split />,
      off: !e.can().splitCell(),
      run: () => chain().splitCell().run(),
    });
    const headCol = (): Item => ({
      label: "헤더 열",
      run: () => chain().toggleHeaderColumn().run(),
    });
    const sizes = (): Item[] => [
      { label: "열 너비 같게", run: () => equalColumns(e) },
      { label: "행 높이 같게", run: () => equalRows(e) },
      {
        label: "폭 자동",
        run: () => {
          const t = tableAt(e);
          if (t) setWidths(e, t, null);
        },
      },
      { label: "전체 폭", run: () => fullWidth(e) },
    ];
    const removes = (): Item[] => [
      { label: "행 삭제", run: () => chain().deleteRow().run() },
      { label: "열 삭제", run: () => chain().deleteColumn().run() },
      { label: "표 삭제", run: () => chain().deleteTable().run() },
    ];
    const image = (): Item[] => {
      const node = imageAt(e)!;
      const set = (attrs: object) =>
        void chain().updateAttributes("wikiImage", attrs).run();
      return [
        {
          label: "크기",
          sub: palettes.img_w.map((w) => ({
            label: w + "%",
            on: node.attrs.w === w,
            run: () => set({ w }),
          })),
        },
        {
          label: "정렬",
          sub: [
            ["왼쪽", "left"],
            ["가운데", "center"],
            ["오른쪽", "right"],
          ].map(([label, align]) => ({
            label,
            on: node.attrs.align === align,
            run: () => set({ align }),
          })),
        },
        {
          label: "캡션 편집",
          run: () =>
            setPrompt({
              label: "이미지 설명",
              value: node.attrs.caption,
              done: (caption) => set({ caption: caption.trim() }),
            }),
        },
        { label: "크게 보기", run: () => setZoom(node.attrs.id) },
        { label: "이미지 삭제", run: () => chain().deleteSelection().run() },
      ];
    };
    const download = (): Item[] => {
      const id = fileId(e.getAttributes("link").href || "");
      const file = known().find((f) => f.id === id);
      return [
        {
          label: "다운로드",
          off: !file,
          run: () => live.current.download(file!),
        },
        {
          label: "라벨 편집",
          run: () => {
            chain().extendMarkRange("link").run();
            const { from, to } = e.state.selection;
            setPrompt({
              label: "링크 라벨",
              value: e.state.doc.textBetween(from, to),
              done: (text) =>
                text.trim() &&
                chain()
                  .insertContentAt(
                    { from, to },
                    {
                      type: "text",
                      text: text.trim(),
                      marks: [{ type: "link", attrs: { href: fileHref(id) } }],
                    },
                  )
                  .run(),
            });
          },
        },
        {
          label: "링크 제거",
          run: () => chain().extendMarkRange("link").unsetLink().run(),
        },
      ];
    };
    return {
      mark,
      block,
      lists,
      quote,
      callouts,
      toggle,
      codeBlock,
      rule,
      table,
      files,
      wikiLink,
      align,
      textColors,
      highlights,
      shades,
      valigns,
      rowsAdd,
      colsAdd,
      merge,
      split,
      headCol,
      sizes,
      removes,
      image,
      download,
    };
  }, [editor, editor?.state]);

  function contextItems(): Item[] {
    const e = editor!,
      a = act!;
    const chain = () => e.chain().focus();
    const clip = (label: string, command: string): Item => ({
      label,
      run: () => {
        e.view.focus();
        document.execCommand(command);
      },
    });
    const paste = async (plain: boolean) => {
      e.view.focus();
      try {
        if (!plain && navigator.clipboard.read) {
          for (const item of await navigator.clipboard.read())
            if (item.types.includes("text/html")) {
              const html = await (await item.getType("text/html")).text();
              return void e.view.pasteHTML(html);
            }
        }
        e.view.pasteText(await navigator.clipboard.readText());
      } catch {
        live.current.notice("Ctrl+V로 붙여넣으세요.");
      }
    };
    const common: Item[] = [
      clip("잘라내기", "cut"),
      clip("복사", "copy"),
      { label: "붙여넣기", run: () => void paste(false) },
      { label: "서식 없이 붙여넣기", run: () => void paste(true) },
      {
        label: "실행취소",
        off: !e.can().undo(),
        run: () => chain().undo().run(),
      },
      {
        label: "다시실행",
        off: !e.can().redo(),
        run: () => chain().redo().run(),
      },
    ];
    const items: Item[] = [...common, { label: "-", rule: true }];
    if (imageAt(e)) return [...items, ...a.image()];
    if (fileId(e.getAttributes("link").href || ""))
      items.push(...a.download(), { label: "-", rule: true });
    if (!e.state.selection.empty)
      items.push(
        {
          label: "서식",
          sub: [
            a.mark("굵게", "bold", <Bold />),
            a.mark("기울임", "italic", <Italic />),
            a.mark("밑줄", "underline", <Underline />),
            a.mark("취소선", "strike", <Strikethrough />),
            a.mark("코드", "code", <Code />),
            {
              label: "서식 지우기",
              run: () => chain().unsetAllMarks().run(),
            },
          ],
        },
        {
          label: "색상 · 하이라이트",
          sub: [...a.textColors(), ...a.highlights()],
        },
        { label: "URL 링크 (Ctrl+K)", run: () => url(e) },
        a.wikiLink(),
      );
    if (e.isActive("table"))
      items.push(
        { label: "행 추가", sub: a.rowsAdd() },
        { label: "열 추가", sub: a.colsAdd() },
        a.merge(),
        a.split(),
        { label: "크기 맞추기", sub: a.sizes() },
        {
          label: "셀 스타일",
          sub: [
            ...a.shades(),
            ...a.align(),
            ...a.valigns(),
            { label: "헤더 행 (항상 사용)", off: true },
            a.headCol(),
          ],
        },
        ...a.removes(),
      );
    else
      items.push(
        {
          label: "블록 변환",
          sub: [...a.block(), ...a.lists(), a.quote(), a.codeBlock()],
        },
        {
          label: "삽입",
          sub: [
            a.table(),
            ...a.files(),
            a.wikiLink(),
            ...a.callouts(),
            a.toggle(),
            a.rule(),
          ],
        },
      );
    items.push(
      { label: "-", rule: true },
      { label: "블록 위로 이동", run: () => moveBlock(e, -1) },
      { label: "블록 아래로 이동", run: () => moveBlock(e, 1) },
      {
        label: "블록 복제",
        run: () => {
          const r = topRange(e);
          if (r) chain().insertContentAt(r.to, r.node.toJSON()).run();
        },
      },
      {
        label: "블록 삭제",
        run: () => {
          const r = topRange(e);
          if (r) chain().deleteRange(r).run();
        },
      },
    );
    return items;
  }

  function context(x: number, y: number) {
    setSuggest(undefined);
    setMenu({ x, y, items: contextItems() });
  }
  popup.current.context = context;

  function suggestions(): Item[] {
    if (!editor || !act || !suggest) return [];
    const q = suggest.query.toLowerCase();
    const done = (run: () => void) => () => {
      editor
        .chain()
        .focus()
        .deleteRange({ from: suggest.from, to: editor.state.selection.from })
        .run();
      setSuggest(undefined);
      run();
    };
    if (suggest.kind === "link")
      return props.pages
        .filter(
          (p) => p.title.toLowerCase().includes(q) && !/[[\]]/.test(p.title),
        )
        .slice(0, 8)
        .map((p) => ({
          label: p.title,
          icon: <FileText />,
          run: done(() =>
            editor
              .chain()
              .focus()
              .insertContent({ type: "wikiLink", attrs: { title: p.title } })
              .run(),
          ),
        }));
    const all: [Item, string][] = [
      ...act.block().map((i, n): [Item, string] => [i, "h" + n + " heading"]),
      [act.lists()[0], "bullet ul"],
      [act.lists()[1], "number ol"],
      [act.lists()[2], "todo check"],
      [act.quote(), "quote"],
      [act.codeBlock(), "code"],
      [act.table(), "table"],
      ...act.callouts().map((i): [Item, string] => [i, "note callout"]),
      [act.toggle(), "toggle details"],
      [act.rule(), "hr divider"],
      ...act.files().map((i): [Item, string] => [i, "image file"]),
    ];
    return all
      .filter(([i, key]) => (i.label + " " + key).toLowerCase().includes(q))
      .slice(0, 10)
      .map(([i]) => ({ ...i, run: done(i.run!) }));
  }
  const list = suggest ? suggestions() : [];
  popup.current.items = list;

  const button = (item: Item, extra?: string) => (
    <button
      key={item.label}
      type="button"
      className={extra}
      title={item.label}
      aria-label={item.label}
      aria-pressed={item.on}
      disabled={item.off}
      onMouseDown={(e) => e.preventDefault()}
      onClick={item.run}
    >
      {item.icon}
    </button>
  );
  const drop = (label: string, icon: React.ReactNode, items: Item[]) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        // A second press on the same button closes its menu.
        setMenu((now) =>
          now?.owner === label
            ? undefined
            : { x: r.left, y: r.bottom + 2, items, owner: label },
        );
      }}
    >
      {icon}
      <ChevronDown className="rtCaret" />
    </button>
  );

  function toolbar() {
    if (!editor || !act) return null;
    const e = editor,
      a = act;
    const chain = () => e.chain().focus();
    const inTable = e.isActive("table");
    const history = [
      button({
        label: "실행취소 (Ctrl+Z)",
        icon: <Undo2 />,
        off: !e.can().undo(),
        run: () => chain().undo().run(),
      }),
      button({
        label: "다시실행 (Ctrl+Y)",
        icon: <Redo2 />,
        off: !e.can().redo(),
        run: () => chain().redo().run(),
      }),
    ];
    if (inTable)
      return (
        <>
          {history}
          {drop("행 추가", <Rows3 />, a.rowsAdd())}
          {drop("열 추가", <Columns3 />, a.colsAdd())}
          {button(a.merge())}
          {button(a.split())}
          {drop("음영", <PaintBucket />, a.shades())}
          {button({ label: "헤더 열", icon: <b>H</b>, run: a.headCol().run })}
          {drop("정렬", <AlignLeft />, [...a.align(), ...a.valigns()])}
          {a.sizes().map((i) => (
            <button
              key={i.label}
              type="button"
              className="rtText"
              onMouseDown={(ev) => ev.preventDefault()}
              onClick={i.run}
            >
              {i.label}
            </button>
          ))}
          {button(a.mark("굵게 (Ctrl+B)", "bold", <Bold />))}
          {drop("삭제", <Trash2 />, a.removes())}
        </>
      );
    const current =
      [1, 2, 3, 4, 5, 6].find((level) => e.isActive("heading", { level })) ?? 0;
    const main = [
      button(a.mark("굵게 (Ctrl+B)", "bold", <Bold />)),
      button(a.mark("기울임 (Ctrl+I)", "italic", <Italic />)),
      button(a.mark("밑줄 (Ctrl+U)", "underline", <Underline />)),
      button(a.mark("취소선", "strike", <Strikethrough />)),
      drop("글자 색", <Baseline />, a.textColors()),
      drop("형광펜", <Highlighter />, a.highlights()),
      ...a.lists().map((i) => button(i)),
      button(a.table()),
      ...a.files().map((i) => button(i)),
      button(a.wikiLink()),
    ];
    const more: Item[] = [
      a.mark("코드", "code", <Code />),
      a.mark("위 첨자", "superscript", <Superscript />),
      a.mark("아래 첨자", "subscript", <Subscript />),
      {
        label: "서식 지우기 (Ctrl+\\)",
        icon: <RemoveFormatting />,
        run: () => chain().unsetAllMarks().run(),
      },
      ...a.align(),
      a.quote(),
      ...a.callouts(),
      a.toggle(),
      a.codeBlock(),
      a.rule(),
      {
        label: "URL 링크 (Ctrl+K)",
        icon: <Globe />,
        run: () => url(e),
      },
    ];
    return (
      <>
        {history}
        <button
          type="button"
          className="rtText rtBlockKind"
          aria-label="블록 종류"
          aria-haspopup="menu"
          onMouseDown={(ev) => ev.preventDefault()}
          onClick={(ev) => {
            const r = ev.currentTarget.getBoundingClientRect();
            setMenu((now) =>
              now?.owner === "블록 종류"
                ? undefined
                : {
                    x: r.left,
                    y: r.bottom + 2,
                    items: a.block(),
                    owner: "블록 종류",
                  },
            );
          }}
        >
          {current ? "H" + current : "본문"}
          <ChevronDown className="rtCaret" />
        </button>
        {narrow ? main.slice(0, 3) : main}
        {drop("더 보기", <MoreHorizontal />, [
          ...(narrow
            ? [
                a.mark("취소선", "strike", <Strikethrough />),
                { label: "글자 색", sub: a.textColors() },
                { label: "형광펜", sub: a.highlights() },
                ...a.lists(),
                a.table(),
                ...a.files(),
                a.wikiLink(),
              ]
            : []),
          ...more,
        ])}
        {e.isActive("codeBlock") && (
          <>
            <button
              type="button"
              className="rtText"
              onClick={() =>
                setPrompt({
                  label: "코드 언어",
                  value: e.getAttributes("codeBlock").language || "",
                  done: (v) =>
                    chain()
                      .updateAttributes("codeBlock", {
                        language: v.trim() || null,
                      })
                      .run(),
                })
              }
            >
              {e.getAttributes("codeBlock").language || "언어"}
            </button>
            <button
              type="button"
              className="rtText"
              onClick={() =>
                navigator.clipboard
                  ?.writeText(e.state.selection.$from.parent.textContent)
                  .then(() => props.notice("코드를 복사했습니다."))
              }
            >
              코드 복사
            </button>
          </>
        )}
      </>
    );
  }

  function bubble() {
    if (!editor || !act || pressed || menu || prompt || suggest) return null;
    const e = editor;
    const { selection } = e.state;
    if (
      props.finding ||
      !(selection instanceof TextSelection) ||
      selection.empty ||
      e.view.composing ||
      !e.isFocused ||
      e.isActive("codeBlock")
    )
      return null;
    const chain = () => e.chain().focus();
    const picked = e.state.doc.textBetween(selection.from, selection.to, "\n");
    const items: Item[] = [
      { ...act.mark("선택 굵게", "bold", <Bold />) },
      act.mark("선택 기울임", "italic", <Italic />),
      act.mark("선택 밑줄", "underline", <Underline />),
      act.mark("선택 취소선", "strike", <Strikethrough />),
      act.mark("선택 코드", "code", <Code />),
    ];
    const extra: Item[] = [
      { label: "선택에 URL 링크", icon: <Globe />, run: () => url(e) },
      {
        label: "선택을 [[위키 링크]]로",
        icon: <Link2 />,
        run: () => {
          const title = picked.trim();
          if (!title || /[[\]\n]/.test(title))
            return live.current.notice(
              "한 줄의 문서 제목만 [[링크]]로 바꿀 수 있습니다.",
            );
          chain().insertContent({ type: "wikiLink", attrs: { title } }).run();
        },
      },
      {
        label: "선택 서식 지우기",
        icon: <RemoveFormatting />,
        run: () => chain().unsetAllMarks().run(),
      },
    ];
    return (
      <Bubble editor={e}>
        {items.map((i) => button(i))}
        {drop("선택 글자 색", <Baseline />, act.textColors())}
        {drop("선택 하이라이트", <Highlighter />, act.highlights())}
        {extra.map((i) => button(i))}
      </Bubble>
    );
  }

  const images = known().filter((f) => f.preview && !f.deleted);
  return (
    <div
      className="rtEditor"
      onContextMenu={(event) => {
        const view = editor?.view;
        if (!view || !view.dom.contains(event.target as Node)) return;
        event.preventDefault();
        const target = (event.target as HTMLElement).closest(".ltImage");
        const at = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        if (target) editor!.commands.setNodeSelection(view.posAtDOM(target, 0));
        else if (at) {
          const { from, to, empty } = view.state.selection;
          const inside =
            view.state.selection instanceof CellSelection ||
            (!empty && at.pos >= from && at.pos <= to);
          if (!inside) editor!.commands.setTextSelection(at.pos);
        }
        context(event.clientX, event.clientY);
      }}
    >
      <div className="wikiTools rtBar" role="toolbar" ref={bar}>
        {toolbar()}
        {props.find && (
          <button
            type="button"
            className="rtHelp"
            title="찾기 · 바꾸기 (Ctrl+F / Ctrl+H)"
            aria-label="찾기 · 바꾸기"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.find!(true)}
          >
            <Search />
          </button>
        )}
        <button
          type="button"
          className="rtHelp"
          title="단축키 안내"
          aria-label="단축키 안내"
          aria-expanded={help}
          onClick={() => setHelp(!help)}
        >
          <CircleHelp />
        </button>
      </div>
      {help && (
        <p className="rtGuide">
          Ctrl+B 굵게 · Ctrl+I 기울임 · Ctrl+U 밑줄 · Ctrl+\ 서식 지우기 ·
          Ctrl+K 링크 · Ctrl+Z / Ctrl+Y 실행취소 / 다시실행 · Alt+↑↓ 블록 이동 ·
          / 블록 넣기 · [[ 문서 링크 · 표 안에서 Tab / Shift+Tab 셀 이동
        </p>
      )}
      {prompt && (
        <form
          className="rtPrompt"
          onSubmit={(ev) => {
            ev.preventDefault();
            prompt.done(prompt.value);
            setPrompt(undefined);
          }}
        >
          <label>
            {prompt.label}
            <input
              autoFocus
              value={prompt.value}
              onChange={(ev) =>
                setPrompt({ ...prompt, value: ev.target.value })
              }
              onKeyDown={(ev) => {
                if (ev.key === "Escape") {
                  ev.preventDefault();
                  ev.stopPropagation();
                  setPrompt(undefined);
                }
              }}
            />
          </label>
          <button type="submit" className="solid">
            확인
          </button>
          <button type="button" onClick={() => setPrompt(undefined)}>
            취소
          </button>
        </form>
      )}
      <div className="rtScroll wikiScroll" ref={host} />
      {bubble()}
      {suggest && list.length > 0 && (
        <SuggestList x={suggest.x} y={suggest.y} at={suggest.at} items={list} />
      )}
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          close={() => {
            setMenu(undefined);
            editor?.view.focus();
          }}
        />
      )}
      {zoomed && images.some((f) => f.id === zoomed) && (
        <Viewer
          files={images}
          start={images.findIndex((f) => f.id === zoomed)}
          page=""
          close={() => setZoom("")}
        />
      )}
    </div>
  );
});
export default Rich;

function SuggestList({
  x,
  y,
  at,
  items,
}: {
  x: number;
  y: number;
  at: number;
  items: Item[];
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.left = el.style.top = "0px";
    const base = el.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, innerWidth - base.width - 4));
    const top = y + base.height > innerHeight ? y - base.height - 28 : y;
    el.style.left = left - base.left + "px";
    el.style.top = top - base.top + "px";
    el.querySelector("[aria-selected=true]")?.scrollIntoView({
      block: "nearest",
    });
  });
  return (
    <div className="rtMenu rtSuggest" role="listbox" ref={box}>
      {items.map((item, i) => (
        <button
          key={item.label}
          type="button"
          role="option"
          aria-selected={i === at}
          onMouseDown={(e) => e.preventDefault()}
          onClick={item.run}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}

// Above the selection, or below it near the top of the editor; never off the
// window.
function Bubble({
  editor,
  children,
}: {
  editor: Editor;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const view = editor.view;
    const { from, to } = view.state.selection;
    const a = view.coordsAtPos(from),
      b = view.coordsAtPos(to);
    const room = view.dom.closest(".rtScroll")!.getBoundingClientRect();
    el.style.left = el.style.top = "0px";
    el.style.visibility = "";
    const base = el.getBoundingClientRect();
    if (b.bottom < room.top || a.top > room.bottom) {
      el.style.visibility = "hidden";
      return;
    }
    const above = a.top - base.height - 6;
    const top = Math.max(
      4,
      Math.min(
        above >= room.top ? above : b.bottom + 6,
        innerHeight - base.height - 4,
      ),
    );
    const middle = a.top === b.top ? (a.left + b.right) / 2 : a.left;
    const left = Math.max(
      4,
      Math.min(middle - base.width / 2, innerWidth - base.width - 4),
    );
    el.style.left = left - base.left + "px";
    el.style.top = top - base.top + "px";
  });
  return (
    <div
      className="rtBubble"
      role="toolbar"
      aria-label="선택 서식"
      ref={box}
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}
