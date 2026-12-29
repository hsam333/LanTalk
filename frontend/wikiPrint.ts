// Printing a wiki page. The article is copied to a sheet of its own, so that no
// scrolling panel of the window clips it, and printed in light ink.
import "./wikiPrint.css";

type Article = { title: string; meta: string; body: HTMLElement | null };

export function printable(article: () => Article) {
  let sheet: HTMLElement | undefined, theme: string | undefined;
  function before() {
    after();
    const { title, meta, body } = article();
    if (!body) return;
    sheet = document.createElement("div");
    sheet.className = "lmPrint";
    const head = document.createElement("h1");
    head.textContent = title;
    const info = document.createElement("p");
    info.className = "lmPrintMeta";
    info.textContent = meta;
    const copy = body.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("details").forEach((d) => (d.open = true));
    sheet.append(head, info, copy);
    document.body.appendChild(sheet);
    theme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = "light";
  }
  function after() {
    if (!sheet) return;
    sheet.remove();
    sheet = undefined;
    if (theme !== undefined) document.documentElement.dataset.theme = theme;
  }
  addEventListener("beforeprint", before);
  addEventListener("afterprint", after);
  return () => {
    removeEventListener("beforeprint", before);
    removeEventListener("afterprint", after);
    after();
  };
}
