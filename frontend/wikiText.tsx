import React, { memo, useCallback, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  CircleCheck,
  CircleX,
  Download,
  Info,
  TriangleAlert,
} from "lucide-react";
import { Preview, Viewer } from "./extras";
import { CopyButton } from "./phase4";
import type { FileMeta } from "./transport";
import { remarkWiki, type Format } from "./wikiConv";
import { DocIcon, saveFile } from "./wikiParts";

export { normal } from "./wikiConv";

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

const notes: Record<string, [string, typeof Info]> = {
  info: ["안내", Info],
  warn: ["주의", TriangleAlert],
  ok: ["확인", CircleCheck],
  err: ["경고", CircleX],
};
const none: FileMeta[] = [];
type Props = {
  text: string;
  format?: Format;
  titles: Set<string>;
  open: (title: string) => void;
  files?: FileMeta[];
  // Lower-cased page title -> chosen document icon.
  icons?: Map<string, string>;
};

// Same boundary as chat: no raw HTML, no remote images and no external
// navigation from the privileged WebView. Only wiki titles are clickable, and
// only images attached to this very page are ever requested.
const Body = memo(function Body({
  text,
  format = 0,
  titles,
  open,
  files = none,
  icons,
  zoom,
}: Props & { zoom: (id: string) => void }) {
  const source = text.replace(/^\ufeff/, "");
  const plugins = useMemo(
    () => [remarkGfm, [remarkWiki, { source, format }], softBreaks] as any[],
    [source, format],
  );
  return (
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
        table: ({ children, className, style }) => (
          <div className="wikiTable">
            <table className={className} style={style}>
              {children}
            </table>
          </div>
        ),
        aside: (props) => {
          const kind = (props as Record<string, unknown>)["data-kind"];
          const [label, Icon] = notes[String(kind)] ?? notes.info;
          return (
            <div
              className="ltNote"
              data-kind={String(kind)}
              role="note"
              aria-label={label}
            >
              <Icon aria-hidden="true" />
              <div>{props.children}</div>
            </div>
          );
        },
        img: (props) => {
          const data = props as Record<string, unknown>;
          const id = data["data-file"],
            alt = props.alt;
          if (typeof id !== "string")
            return <span>[이미지 · {alt || "자동 표시 안 함"}]</span>;
          const file = files.find((f) => f.id === id && !f.deleted);
          if (!file?.preview)
            return (
              <span className="ltGone">
                [이미지 · {alt || file?.name || "표시할 수 없음"}]
              </span>
            );
          const { width, height } = file;
          return (
            <span
              className="ltImage"
              data-w={String(data["data-w"])}
              data-align={String(data["data-align"])}
              style={width ? { maxWidth: width } : undefined}
            >
              <button
                type="button"
                data-file={id}
                title="크게 보기"
                aria-label={(alt || file.name) + " 크게 보기"}
                style={
                  width && height
                    ? { aspectRatio: width + " / " + height }
                    : undefined
                }
                onClick={() => zoom(id)}
              >
                <Preview file={file} />
              </button>
              {alt && <span className="ltCaption">{alt}</span>}
            </span>
          );
        },
        a: (props) => {
          const title = (props as Record<string, unknown>)["data-wiki"];
          const download = (props as Record<string, unknown>)["data-download"];
          const { href = "", children } = props;
          if (typeof download === "string") {
            const file = files.find((f) => f.id === download && !f.deleted);
            if (!file)
              return <span className="ltGone">[첨부 · {children}]</span>;
            return (
              <button
                type="button"
                className="ltFile"
                data-download={download}
                title={file.name + " 다운로드"}
                onClick={() => void saveFile(file)}
              >
                <Download aria-hidden="true" />
                <span>{children}</span>
              </button>
            );
          }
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
                {icons?.get(title.toLowerCase()) && (
                  <DocIcon id={icons.get(title.toLowerCase())} />
                )}
                {children}
              </button>
            );
          }
          if (!href || href[0] === "#") return <span>{children}</span>;
          const same = typeof children === "string" && href.endsWith(children);
          return (
            <span className="wikiUrl">
              {children}
              {!same && " (" + href + ")"}
            </span>
          );
        },
      }}
    >
      {source}
    </Markdown>
  );
});

// "page" is the id the attachments belong to; empty while a page is unsaved.
export const WikiText = memo(function WikiText({
  page = "",
  ...props
}: Props & { page?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [shown, show] = useState<{ files: FileMeta[]; start: number }>();
  const { files = none } = props;
  const zoom = useCallback(
    (id: string) => {
      const ids = Array.from(
        root.current!.querySelectorAll<HTMLElement>("[data-file]"),
        (el) => el.dataset.file!,
      );
      const list = [...new Set(ids)].flatMap(
        (i) => files.find((f) => f.id === i) ?? [],
      );
      show({ files: list, start: list.findIndex((f) => f.id === id) });
    },
    [files],
  );
  return (
    <>
      <div className="wikiText" ref={root}>
        <Body {...props} zoom={zoom} />
      </div>
      {shown && <Viewer {...shown} page={page} close={() => show(undefined)} />}
    </>
  );
});
