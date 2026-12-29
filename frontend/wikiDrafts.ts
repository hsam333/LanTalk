// Wiki drafts stay in this browser profile, separated by account. A small
// index lists them; each body has its own key so typing never rewrites others.
export type Draft = {
  title: string;
  content: string;
  tags: string[];
  parent_id: string;
  summary: string;
  base_version: number;
  at: number;
  format?: 0 | 1;
  icon?: string;
  fresh?: boolean;
};
// page is empty for a new document. key equals the page id for an edit.
export type DraftInfo = {
  key: string;
  page: string;
  title: string;
  excerpt: string;
  parent_id: string;
  at: number;
};
const indexKey = (me: string) => "wikiDrafts:" + me;
const bodyKey = (me: string, key: string) => "wikiDraft:" + me + ":" + key;

export function readDraft(me: string, key: string): Draft | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(bodyKey(me, key)) || "null");
    if (typeof v?.content === "string" && Array.isArray(v.tags)) return v;
  } catch {}
}
const describe = (key: string, page: string, d: Draft): DraftInfo => ({
  key,
  page,
  title: d.title,
  excerpt: d.content.slice(0, 300),
  parent_id: d.parent_id || "",
  at: d.at || 0,
});
function save(me: string, rows: DraftInfo[]) {
  localStorage.setItem(indexKey(me), JSON.stringify(rows));
}
export function listDrafts(me: string): DraftInfo[] {
  try {
    const raw = JSON.parse(localStorage.getItem(indexKey(me)) || "[]");
    const rows: DraftInfo[] = (Array.isArray(raw) ? raw : []).filter(
      (r) => r?.key && localStorage.getItem(bodyKey(me, r.key)) !== null,
    );
    return rows.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}
export function writeDraft(me: string, key: string, page: string, d: Draft) {
  try {
    localStorage.setItem(
      bodyKey(me, key),
      JSON.stringify({ ...d, fresh: !page }),
    );
    save(me, [
      describe(key, page, d),
      ...listDrafts(me).filter((r) => r.key !== key),
    ]);
    return true;
  } catch {
    return false;
  }
}
export function dropDraft(me: string, key: string) {
  try {
    localStorage.removeItem(bodyKey(me, key));
    save(
      me,
      listDrafts(me).filter((r) => r.key !== key),
    );
  } catch {}
}
// 0.14 kept one unnamed new document and one draft per page without an index.
// Adopt anything the index does not know, including after a damaged index.
export function adoptDrafts(me: string) {
  try {
    const prefix = bodyKey(me, ""),
      known = new Set(listDrafts(me).map((r) => r.key));
    const rows = listDrafts(me);
    const found = Object.keys(localStorage).filter(
      (k) => k.startsWith(prefix) && !known.has(k.slice(prefix.length)),
    );
    for (const name of found) {
      let key = name.slice(prefix.length);
      const draft = readDraft(me, key);
      if (!draft) continue;
      let page = draft.fresh ? "" : key;
      if (key === "new") {
        key = crypto.randomUUID();
        page = "";
        localStorage.setItem(
          bodyKey(me, key),
          JSON.stringify({ ...draft, fresh: true }),
        );
        localStorage.removeItem(name);
      }
      rows.push(describe(key, page, draft));
    }
    if (found.length) save(me, rows);
  } catch {}
}
