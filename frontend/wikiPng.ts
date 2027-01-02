// Draws one wiki page to a PNG without any network resource: the article is
// laid out in a shadow root to learn its height, then painted through an SVG
// <foreignObject> whose styles and images are all inline.
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { WikiText } from "./wikiText";
import type { Format } from "./wikiConv";
import { desktop, type FileMeta } from "./transport";

export type PngPage = {
  id: string;
  title: string;
  author_name: string;
  editor_name: string;
  updated_at: number;
  version: number;
  tags: string[];
  content: string;
  content_format: Format;
  files: FileMeta[];
};

const WIDTH = 960,
  MAX_HEIGHT = 16000;

const css = `
.lmPng{box-sizing:border-box;width:${WIDTH}px;padding:40px;background:#fff;color:#193333;
 font:15px/1.7 "Malgun Gothic","맑은 고딕","Apple SD Gothic Neo","Noto Sans CJK KR","Noto Sans KR",sans-serif;
 text-align:left;word-break:break-word;overflow-wrap:anywhere}
.lmPng *{box-sizing:border-box}
.lmPng h1,.lmPng h2,.lmPng h3,.lmPng h4,.lmPng h5,.lmPng h6{line-height:1.35;margin:1.1em 0 .5em}
.lmPng h1{font-size:26px}.lmPng h2{font-size:21px}.lmPng h3{font-size:18px}
.lmPng h4,.lmPng h5,.lmPng h6{font-size:15px}
.lmPng .title{margin:0 0 6px;font-size:30px}
.lmPng .meta{margin:0 0 20px;padding-bottom:12px;border-bottom:1px solid #cbd5e1;color:#666;font-size:12px}
.lmPng p{margin:.55em 0}
.lmPng ul,.lmPng ol{margin:.5em 0;padding-left:1.7em}
.lmPng li.task-list-item{list-style:none}
.lmPng li.task-list-item>input,.lmPng li.task-list-item>p>input{margin:0 6px 0 -1.4em}
.lmPng blockquote{margin:.7em 0;padding:0 0 0 12px;border-left:3px solid #0f766e;color:#526663}
.lmPng hr{border:0;border-top:1px solid #cbd5e1;margin:1.2em 0}
.lmPng pre{margin:.7em 0;padding:10px 12px;background:#f4f5f7;border:1px solid #dde3e8;border-radius:6px;
 white-space:pre-wrap;font:13px/1.55 Consolas,"D2Coding",monospace}
.lmPng code{font-family:Consolas,"D2Coding",monospace;background:#f1f5f9;border-radius:3px;padding:0 3px}
.lmPng pre code{background:none;padding:0}
.lmPng .syn-kw,.lmPng .syn-tag{color:#6d28d9}.lmPng .syn-str{color:#116329}.lmPng .syn-num{color:#9a4406}
.lmPng .syn-com{color:#575a66}.lmPng .syn-fn,.lmPng .syn-info{color:#1d4ed8}.lmPng .syn-type,.lmPng .syn-attr{color:#0369a1}
.lmPng .syn-key{color:#0f4c81}.lmPng .syn-op{color:#4b5563}.lmPng .syn-err{color:#b91c1c}.lmPng .syn-warn{color:#92400e}
.lmPng table{border-collapse:collapse;margin:.7em 0;max-width:100%}
.lmPng table.ltFixed{table-layout:fixed}
.lmPng th,.lmPng td{border:1px solid #cbd5e1;padding:5px 9px;vertical-align:top;text-align:left}
.lmPng th{background:#f1f5f9}
.lmPng [data-align="center"]{text-align:center}.lmPng [data-align="right"]{text-align:right}
.lmPng [data-valign="middle"],.lmPng [data-valign="center"]{vertical-align:middle}
.lmPng [data-valign="bottom"]{vertical-align:bottom}
.lmPng [data-bg="yellow"]{background:#fff0b0}.lmPng [data-bg="mint"]{background:#d3f3e6}
.lmPng [data-bg="blue"]{background:#dcebff}.lmPng [data-bg="red"]{background:#ffe0db}
.lmPng [data-bg="purple"]{background:#eee2fb}.lmPng [data-bg="gray"]{background:#e8eded}
.lmPng [data-bg="teal"]{background:#d3eee7}
.lmPng [data-color="muted"]{color:#526663}.lmPng [data-color="teal"]{color:#08705f}
.lmPng [data-color="blue"]{color:#1d5fbf}.lmPng [data-color="red"]{color:#bf2f22}
.lmPng [data-color="amber"]{color:#8a5a00}.lmPng [data-color="green"]{color:#28722f}
.lmPng [data-color="purple"]{color:#7a3fb5}
.lmPng .ltNote{margin:.7em 0;padding:8px 14px;border:1px solid #cbd5e1;border-left:4px solid #0f766e;border-radius:6px;background:#f0f9f7}
.lmPng .ltNote[data-kind="warn"]{border-left-color:#d97706;background:#fff8ec}
.lmPng .ltNote[data-kind="ok"]{border-left-color:#15803d;background:#eefaf1}
.lmPng .ltNote[data-kind="err"]{border-left-color:#dc2626;background:#fef1f0}
.lmPng .ltNote::before{content:"안내";font-weight:700;font-size:12px}
.lmPng .ltNote[data-kind="warn"]::before{content:"주의"}
.lmPng .ltNote[data-kind="ok"]::before{content:"확인"}
.lmPng .ltNote[data-kind="err"]::before{content:"경고"}
.lmPng .ltToggle{margin:.7em 0}.lmPng summary{font-weight:700}
.lmPng .ltToggle>div{padding-left:16px}
.lmPng .ltImage{display:block;width:75%;margin:.7em 0}
.lmPng .ltImage[data-w="25"]{width:25%}.lmPng .ltImage[data-w="50"]{width:50%}
.lmPng .ltImage[data-w="100"]{width:100%}
.lmPng .ltImage[data-align="center"]{margin-left:auto;margin-right:auto}
.lmPng .ltImage[data-align="right"]{margin-left:auto}
.lmPng img{display:block;width:100%;height:auto}
.lmPng .ltCaption{display:block;color:#526663;font-size:12px;text-align:center}
.lmPng .wikiRef{color:#08705f;text-decoration:underline}
.lmPng .ltFile,.lmPng .wikiUrl{color:#08705f}
.lmPng .ltGone{color:#666}
.lmPng u{text-underline-offset:3px}.lmPng sub,.lmPng sup{font-size:.75em;line-height:0}
`;

// Missing, deleted or oversized images become a text note, never a failure.
async function original(page: string, id: string, signal: AbortSignal) {
  try {
    if (desktop) return await desktop.WikiOriginalImage(page, id);
    const res = await fetch(
      "/api/v1/wiki/pages/" + page + "/files/" + id + "/original",
      { signal },
    );
    if (!res.ok) return "";
    const blob = await res.blob();
    if (!/^image\/(png|jpeg)$/.test(blob.type)) return "";
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    });
  } catch {
    signal.throwIfAborted();
    return "";
  }
}

function element(tag: string, className: string, text: string) {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

// The read view as static markup, with no controls left in it.
async function article(
  page: PngPage,
  titles: Set<string>,
  signal: AbortSignal,
) {
  const mount = document.createElement("div");
  const root = createRoot(mount);
  const box = element("div", "lmPng", "");
  try {
    // The mount stays detached; previews are swapped for originals below.
    flushSync(() =>
      root.render(
        React.createElement(WikiText, {
          text: page.content,
          format: page.content_format,
          files: page.files,
          titles,
          open: () => {},
        }),
      ),
    );
    const d = new Date(page.updated_at),
      two = (n: number) => String(n).padStart(2, "0");
    box.append(
      element("h1", "title", page.title),
      element(
        "p",
        "meta",
        `작성: ${page.author_name} · 수정: ${page.editor_name} (${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}) · v${page.version}` +
          page.tags.map((t) => " #" + t).join(""),
      ),
    );
    const body = mount.querySelector(".wikiText");
    if (body) box.append(body.cloneNode(true));
  } finally {
    root.unmount();
  }
  box.querySelectorAll("details").forEach((d) => (d.open = true));
  box.querySelectorAll(".codeBlock > header, svg").forEach((e) => e.remove());
  for (const button of box.querySelectorAll<HTMLElement>("[data-file]")) {
    signal.throwIfAborted();
    const src = await original(page.id, button.dataset.file!, signal);
    const name = button.getAttribute("aria-label") ?? "";
    const img = document.createElement("img");
    if (src) img.src = src;
    button.replaceWith(
      src
        ? img
        : element(
            "span",
            "ltGone",
            "[이미지 · " + name.replace(/ 크게 보기$/, "") + "]",
          ),
    );
  }
  // An image that failed to load above keeps only its caption.
  for (const img of box.querySelectorAll("img"))
    if (!img.src.startsWith("data:")) img.remove();
  box.querySelectorAll("button").forEach((b) => {
    const span = element("span", b.className, "");
    span.append(...b.childNodes);
    b.replaceWith(span);
  });
  return box;
}

async function paint(box: HTMLElement) {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "all:initial;position:fixed;left:-20000px;top:0;visibility:hidden";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.append(element("style", "", css), box);
  document.body.append(host);
  try {
    await Promise.all(
      [...box.querySelectorAll("img")].map((i) => i.decode().catch(() => {})),
    );
    const height = Math.max(1, Math.ceil(box.getBoundingClientRect().height));
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}">` +
      `<foreignObject width="100%" height="100%">` +
      `<div xmlns="http://www.w3.org/1999/xhtml"><style><![CDATA[${css}]]></style>` +
      new XMLSerializer().serializeToString(box) +
      `</div></foreignObject></svg>`;
    return { svg, height };
  } finally {
    host.remove();
  }
}

function canvas(height: number) {
  const scale = Math.min(2, MAX_HEIGHT / height);
  const el = document.createElement("canvas");
  el.width = Math.round(WIDTH * scale);
  el.height = Math.round(height * scale);
  const g = el.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, el.width, el.height);
  g.scale(scale, scale);
  return { el, g };
}

async function bytes(el: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>((resolve) =>
    el.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("이미지를 만들지 못했습니다.");
  const data = new Uint8Array(await blob.arrayBuffer());
  if (data[0] !== 0x89 || data[1] !== 0x50)
    throw new Error("이미지를 만들지 못했습니다.");
  return data;
}

// Plain wrapped text, for an engine that refuses the SVG route.
function plainCanvas(box: HTMLElement) {
  box
    .querySelectorAll("p,li,tr,h1,h2,h3,h4,h5,h6,pre,summary")
    .forEach((e) => e.append("\n"));
  const probe = document.createElement("canvas").getContext("2d")!;
  const font = '15px "Malgun Gothic",sans-serif';
  probe.font = font;
  const lines: string[] = [];
  for (const source of (box.textContent ?? "").split("\n")) {
    let line = "";
    for (const ch of source) {
      if (probe.measureText(line + ch).width > WIDTH - 80) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
    lines.push(line);
    if (lines.length > 600) break;
  }
  const { el, g } = canvas(Math.min(MAX_HEIGHT, 80 + lines.length * 24));
  g.fillStyle = "#193333";
  g.font = font;
  lines.forEach((line, i) => g.fillText(line, 40, 56 + i * 24));
  return bytes(el);
}

export async function pagePng(
  page: PngPage,
  titles: Set<string>,
  signal: AbortSignal,
) {
  const box = await article(page, titles, signal);
  try {
    const { svg, height } = await paint(box);
    const img = new Image();
    // A data: URL keeps the canvas readable; a blob: URL would taint it.
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await img.decode();
    const { el, g } = canvas(height);
    g.drawImage(img, 0, 0, WIDTH, height);
    return await bytes(el);
  } catch {
    signal.throwIfAborted();
    return plainCanvas(box);
  }
}
