import React, { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyButton } from "./phase4";

export const normal = (s: string) => s.trim().normalize("NFC");

// [[문서 제목]] is tokenized before Markdown emphasis and ordinary links, so
// titles keep their punctuation and code spans or blocks are left untouched.
function wikiLinks(this: any) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    text: { 91: { name: "wikiLink", tokenize } },
  });
  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      wikiLink(this: any, token: any) {
        this.enter({ type: "wikiLink", children: [], data: {} }, token);
      },
    },
    exit: {
      wikiTitle(this: any, token: any) {
        const title = normal(this.sliceSerialize(token));
        const node = this.stack.at(-1);
        node.data = { hName: "a", hProperties: { dataWiki: title } };
        node.children = [{ type: "text", value: title }];
      },
      wikiLink(this: any, token: any) {
        this.exit(token);
      },
    },
  });
}
type State = (code: number | null) => State | undefined;
function tokenize(effects: any, ok: State, nok: State): State {
  let size = 0,
    filled = false;
  const close: State = (code) => {
    if (code !== 93) return nok(code);
    effects.consume(code);
    effects.exit("wikiLink");
    return ok;
  };
  const title: State = (code) => {
    if (code === 93 && filled) {
      effects.exit("wikiTitle");
      effects.consume(code);
      return close;
    }
    if (code === null || code < 0 || code === 91 || code === 93 || ++size > 400)
      return nok(code);
    if (code !== 32) filled = true;
    effects.consume(code);
    return title;
  };
  const second: State = (code) => {
    if (code !== 91) return nok(code);
    effects.consume(code);
    effects.enter("wikiTitle");
    return title;
  };
  return (code) => {
    effects.enter("wikiLink");
    effects.consume(code);
    return second;
  };
}
// List excerpts are plain text. Drop the markers that carry no meaning there.
export const plain = (s: string) =>
  s
    .replace(/\[\[([^\]\n]*)\]\]/g, "$1")
    .replace(/(^|\s)(?:#{1,6}|[-+>]|(?:[-+*] )?\[[ x]\])(?=\s)/gi, "$1")
    .replace(/\|?(?:\s*:?-{3,}:?\s*\|)+/g, " ")
    .replace(/[*`|]|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
// Enter once is a line break, as it looks in the editor. Code keeps its text
// in "value" on its own node types, so only plain text is split here.
function softBreaks() {
  const walk = (node: any) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child: any) => {
      if (child.type !== "text" || !/[\r\n]/.test(child.value)) {
        walk(child);
        return [child];
      }
      return child.value
        .split(/\r?\n|\r/)
        .flatMap((value: string, i: number) => [
          ...(i ? [{ type: "break" }] : []),
          ...(value ? [{ type: "text", value }] : []),
        ]);
    });
  };
  return walk;
}
const plugins = [remarkGfm, wikiLinks, softBreaks];

// Same boundary as chat: no raw HTML, no remote images and no external
// navigation from the privileged WebView. Only wiki titles are clickable.
export const WikiText = memo(function WikiText({
  text,
  titles,
  open,
}: {
  text: string;
  titles: Set<string>;
  open: (title: string) => void;
}) {
  return (
    <div className="wikiText">
      <Markdown
        remarkPlugins={plugins}
        remarkRehypeOptions={{
          footnoteLabel: "각주",
          footnoteBackLabel: "본문으로",
        }}
        components={{
          pre: ({ children }) => (
            <div className="codeBlock">
              <CopyButton
                text={String(
                  (children as React.ReactElement<{ children?: string }>).props
                    .children ?? "",
                )}
                code
              />
              <pre>{children}</pre>
            </div>
          ),
          table: ({ children }) => (
            <div className="wikiTable">
              <table>{children}</table>
            </div>
          ),
          img: ({ alt }) => <span>[이미지 · {alt || "자동 표시 안 함"}]</span>,
          a: (props) => {
            const title = (props as Record<string, unknown>)["data-wiki"];
            const { href = "", children } = props;
            if (typeof title === "string") {
              const missing = !titles.has(title.toLowerCase());
              return (
                <button
                  type="button"
                  className="wikiRef"
                  data-missing={missing || undefined}
                  title={missing ? "아직 없는 문서" : title + " 열기"}
                  onClick={() => open(title)}
                >
                  {children}
                </button>
              );
            }
            if (!href || href[0] === "#") return <span>{children}</span>;
            const same =
              typeof children === "string" && href.endsWith(children);
            return (
              <span className="wikiUrl">
                {children}
                {!same && " (" + href + ")"}
              </span>
            );
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
