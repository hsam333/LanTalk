// The Tiptap schema for the editor document that wikiConv.ts reads and writes.
// Node, mark and attribute names must match the "Editor document" comment there.
import { Extension, Mark, Node, mergeAttributes } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { ListItem, TaskItem, TaskList } from "@tiptap/extension-list";
import {
  Table,
  TableView,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";

// An attribute kept in the document and mirrored to one data-* attribute.
const data = (name: string, fallback: any = null, html = "data-" + name) => ({
  default: fallback,
  parseHTML: (el: HTMLElement) => el.getAttribute(html) ?? fallback,
  renderHTML: (attrs: Record<string, any>) =>
    attrs[name] == null ? {} : { [html]: String(attrs[name]) },
});
const hidden = (fallback: any = null) => ({
  default: fallback,
  renderHTML: () => ({}),
});

const simpleMark = (name: string, tag: string, excludes?: string) =>
  Mark.create({
    name,
    ...(excludes !== undefined && { excludes }),
    parseHTML: () => [{ tag }],
    renderHTML: ({ HTMLAttributes }) => [tag, HTMLAttributes, 0],
  });
const colorMark = (name: string, key: string) =>
  Mark.create({
    name,
    addAttributes: () => ({ color: data("color", null, key) }),
    parseHTML: () => [{ tag: `span[${key}]` }],
    renderHTML: ({ HTMLAttributes }) => [
      "span",
      mergeAttributes(HTMLAttributes, { class: "ltMark" }),
      0,
    ],
  });

const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ kind: data("kind", "info") }),
  parseHTML: () => [{ tag: "div[data-lt=note]", contentElement: "div" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, { class: "ltNote", "data-lt": "note" }),
    ["div", 0],
  ],
});
const Align = Node.create({
  name: "align",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ align: data("align", "center") }),
  parseHTML: () => [{ tag: "div[data-lt=align]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, { class: "ltAlign", "data-lt": "align" }),
    0,
  ],
});
const Details = Node.create({
  name: "details",
  group: "block",
  content: "detailsSummary detailsContent",
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: "div[data-lt=toggle]" }],
  renderHTML: () => ["div", { class: "ltToggle", "data-lt": "toggle" }, 0],
});
const DetailsSummary = Node.create({
  name: "detailsSummary",
  content: "text*",
  marks: "",
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: "div[data-lt=summary]" }],
  renderHTML: () => [
    "div",
    { class: "ltSummary", "data-lt": "summary", "aria-label": "접기 제목" },
    0,
  ],
  addKeyboardShortcuts() {
    return {
      // Enter in the title goes into the body instead of splitting the title.
      Enter: () => {
        const { $from } = this.editor.state.selection;
        if ($from.parent.type.name !== this.name) return false;
        return this.editor.commands.setTextSelection($from.after() + 2);
      },
    };
  },
});
const DetailsContent = Node.create({
  name: "detailsContent",
  content: "block+",
  defining: true,
  parseHTML: () => [{ tag: "div[data-lt=body]" }],
  renderHTML: () => ["div", { class: "ltBody", "data-lt": "body" }, 0],
});
const RawBlock = Node.create({
  name: "rawBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes: () => ({ source: hidden(""), reason: hidden("") }),
  parseHTML: () => [],
  renderHTML: ({ node }) => [
    "div",
    { class: "ltRaw", contenteditable: "false" },
    ["small", `원문 보존 블록 · ${node.attrs.reason} · 원문 모드에서 편집`],
    ["pre", node.attrs.source],
  ],
});
const WikiLink = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ title: data("title", "", "data-wiki") }),
  parseHTML: () => [{ tag: "span[data-wiki]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "span",
    mergeAttributes(HTMLAttributes, { class: "wikiRef" }),
    node.attrs.title,
  ],
  renderText: ({ node }) => `[[${node.attrs.title}]]`,
});
export const WikiImage = Node.create({
  name: "wikiImage",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addAttributes: () => ({
    id: data("id", "", "data-wiki-image"),
    caption: data("caption", ""),
    w: data("w", "75"),
    align: data("align", "left"),
  }),
  // Only our own images are ever read back; every other <img> is dropped.
  parseHTML: () => [{ tag: "span[data-wiki-image]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "span",
    mergeAttributes(HTMLAttributes, { class: "ltImage" }),
  ],
  renderText: ({ node }) => node.attrs.caption,
});

// Markdown facts that must survive an edit of the block around them.
const Keep = Extension.create({
  name: "ltKeep",
  addGlobalAttributes: () => [
    { types: ["bulletList"], attributes: { bullet: hidden("-") } },
    { types: ["orderedList"], attributes: { delimiter: hidden(".") } },
    { types: ["taskList"], attributes: { bullet: hidden("-") } },
    {
      types: ["bulletList", "orderedList", "taskList"],
      attributes: { loose: hidden(false) },
    },
    { types: ["link"], attributes: { title: hidden() } },
  ],
});

const cellAttrs = () => ({
  bg: data("bg"),
  valign: data("valign"),
  align: data("align"),
});
const Cell = TableCell.extend({
  content: "paragraph+",
  addAttributes() {
    return { ...this.parent?.(), ...cellAttrs() };
  },
});
const Head = TableHeader.extend({
  content: "paragraph+",
  addAttributes() {
    return { ...this.parent?.(), ...cellAttrs() };
  },
});
const Row = TableRow.extend({
  addAttributes() {
    return {
      height: {
        default: null,
        parseHTML: (el: HTMLElement) => parseInt(el.style.height) || null,
        renderHTML: (a: Record<string, any>) =>
          a.height ? { style: `height:${a.height}px` } : {},
      },
    };
  },
});

// The stock view keeps a column's old width after it has been cleared, by undo
// for example, so every column starts blank and takes its width from the node.
class Columns extends TableView {
  update(node: Parameters<TableView["update"]>[0]) {
    if (node.type === this.node.type)
      for (const col of Array.from(this.colgroup.children))
        (col as HTMLElement).style.width = "";
    return super.update(node);
  }
}
export const extensions = [
  StarterKit.configure({
    code: false,
    listItem: false,
    link: {
      openOnClick: false,
      autolink: false,
      linkOnPaste: false,
      HTMLAttributes: { target: null, rel: null, class: null },
      isAllowedUri: (url, ctx) =>
        url.startsWith("lantalk-file://") || ctx.defaultValidate(url),
    },
  }),
  ListItem.extend({ content: "block+" }),
  TaskList,
  TaskItem.configure({ nested: true }),
  simpleMark("code", "code", ""),
  simpleMark("subscript", "sub", "superscript"),
  simpleMark("superscript", "sup", "subscript"),
  colorMark("textStyle", "data-color"),
  colorMark("highlight", "data-bg"),
  Callout,
  Align,
  Details,
  DetailsSummary,
  DetailsContent,
  RawBlock,
  WikiLink,
  WikiImage,
  Table.extend({
    addAttributes() {
      return { ...this.parent?.(), headerCol: hidden(false) };
    },
  }).configure({ resizable: true, cellMinWidth: 40, View: Columns }),
  Row,
  Head,
  Cell,
  Keep,
];
