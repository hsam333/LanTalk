// The rich editor's side of find and replace: decorations for the matches and
// single transactions for the replacements.
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { occurrences, type Finder } from "./wikiFind";

type State = { query: string; at: number; set: DecorationSet };
const key = new PluginKey<State>("wikiFind");

function matches(doc: Node, query: string) {
  const out: { from: number; to: number }[] = [];
  if (!query) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Inline leaves take one position each, like the character standing in.
    const text = node.textBetween(0, node.content.size, undefined, "\ufffc");
    for (const i of occurrences(text, query))
      out.push({ from: pos + 1 + i, to: pos + 1 + i + query.length });
    return false;
  });
  return out;
}
function state(doc: Node, query: string, at: number): State {
  return {
    query,
    at,
    set: DecorationSet.create(
      doc,
      matches(doc, query).map((m, i) =>
        Decoration.inline(m.from, m.to, {
          class: i === at ? "rtFound current" : "rtFound",
        }),
      ),
    ),
  };
}
export const findPlugin = () =>
  new Plugin<State>({
    key,
    state: {
      init: () => ({ query: "", at: 0, set: DecorationSet.empty }),
      apply(tr, old) {
        const next = tr.getMeta(key);
        if (!next && !tr.docChanged) return old;
        return state(tr.doc, next?.query ?? old.query, next?.at ?? old.at);
      },
    },
    props: { decorations: (s) => key.getState(s)?.set },
  });

export function richFinder(editor: Editor): Finder {
  const query = () => key.getState(editor.state)?.query || "";
  const set = (next: { query: string; at: number }) =>
    editor.view.dispatch(editor.state.tr.setMeta(key, next));
  const found = () => matches(editor.state.doc, query());
  return {
    scan(text) {
      set({ query: text, at: 0 });
      return found().length;
    },
    show(index, scroll) {
      set({ query: query(), at: index });
      if (scroll)
        editor.view.dom
          .querySelector(".rtFound.current")
          ?.scrollIntoView({ block: "nearest" });
    },
    replace(index, text) {
      const m = found()[index];
      if (!m) return;
      const tr = closeHistory(editor.state.tr);
      editor.view.dispatch(tr.insertText(text, m.from, m.to));
    },
    replaceAll(text) {
      const all = found();
      if (!all.length) return 0;
      const tr = closeHistory(editor.state.tr);
      // Back to front, so that earlier positions stay where they are.
      for (let i = all.length - 1; i >= 0; i--)
        tr.insertText(text, all[i].from, all[i].to);
      editor.view.dispatch(tr);
      return all.length;
    },
    close(index) {
      const m = found()[index];
      set({ query: "", at: 0 });
      if (m) editor.commands.setTextSelection(m);
      editor.commands.focus();
    },
  };
}
