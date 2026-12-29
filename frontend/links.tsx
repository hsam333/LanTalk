import React from "react";
import { Toast } from "./ui";
import { useCopy } from "./copy";

// ASCII only, except Korean that starts right after a separator: a particle
// written straight onto an address ("…/docs에서") is not part of it.
const address =
  /https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]+(?:(?<=[/=?&#_+\-])[가-힣ㄱ-ㅎㅏ-ㅣ]+[\w\-.~:/?#[\]@!$&'()*+,;=%]*)*/gi;

export type Piece = { text: string; href?: string };
export function splitLinks(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(address)) {
    let url = m[0].replace(/[.,;:!?'*_]+$/, "");
    // A closing bracket belongs to the sentence unless it was opened inside.
    for (const [open, shut] of ["()", "[]"])
      while (
        url.endsWith(shut) &&
        url.split(shut).length > url.split(open).length
      )
        url = url.slice(0, -1).replace(/[.,;:!?'*_]+$/, "");
    if (!URL.canParse(url)) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: url, href: url });
    at = m.index + url.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

// Markdown text nodes only: code and links that were written out stay as is.
export function plainLinks() {
  const walk = (node: any) => {
    if (!node.children || node.type === "link") return;
    node.children = node.children.flatMap((child: any) => {
      if (child.type !== "text") {
        walk(child);
        return child;
      }
      return splitLinks(child.value).map((p) => {
        const text = { type: "text", value: p.text };
        return p.href ? { type: "link", url: p.href, children: [text] } : text;
      });
    });
  };
  return walk;
}

// Never opens anything: the address is only copied.
export function ChatLink({
  href,
  children,
}: {
  href: string;
  children?: React.ReactNode;
}) {
  const { note, copy } = useCopy("주소를 복사했습니다.");
  return (
    <>
      <button
        type="button"
        className="chatLink"
        title="클릭하여 주소 복사"
        onClick={() => void copy(href)}
      >
        {children}
      </button>
      {note && <Toast key={note.time} text={note.text} />}
    </>
  );
}
