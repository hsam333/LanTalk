import { printable } from "./wikiPrint";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  Bookmark,
  Clock3,
  Ellipsis,
  FilePenLine,
  FileText,
  History,
  Info,
  Link2,
  Lock,
  LockOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Plus,
  Star,
  Trash2,
  Undo2,
  X,
  BookOpen,
  Hash,
  LockKeyhole,
  MessageSquare,
  UserRound,
} from "lucide-react";
import { Failure, request, type Channel, type FileMeta } from "./transport";
import { bytes } from "./fileManager";
import { saveBookmark } from "./bookmarks";
import { DocSkeleton, motionEnabled, useDelayedFlag } from "./motion";
import { ThemeToggle } from "./settings";
import { Modal, Segments, Toast, useConfirm } from "./ui";
import { inspectWiki, bodyFiles, dropImages, type Format } from "./wikiConv";
import { BodyFiles, DocIcon, IconPicker } from "./wikiParts";
import { WikiText, normal, plain } from "./wikiText";
import {
  exportWiki,
  type ExportFormat,
  type ExportProgress,
} from "./wikiExport";
import { WikiEditor, type Guard, type Values } from "./wikiEditor";
import {
  adoptDrafts,
  dropDraft,
  listDrafts,
  readDraft,
  writeDraft,
  type DraftInfo,
} from "./wikiDrafts";
import {
  Relocate,
  Tree,
  TreeMenu,
  descendants,
  type MenuTarget,
} from "./wikiTree";
import {
  NewDocument,
  TemplateForm,
  TemplateManager,
  when,
  type TemplateDraft,
  type WikiTemplate,
} from "./wikiTemplates";
import { OfflineBar, SyncState, useSync } from "./popup";
import "./workspace.css";
import "./phase4.css";
import "./wiki.css";

export type WikiSummary = {
  id: string;
  parent_id: string;
  title: string;
  tags: string[];
  sort_order: number;
  version: number;
  is_locked: boolean;
  locked_by: string;
  created_by: string;
  author_name: string;
  updated_by: string;
  editor_name: string;
  created_at: number;
  updated_at: number;
  deleted_at: number;
  starred: boolean;
  snippet: string;
  icon?: string;
  content_format?: Format;
};
export type WikiPage = WikiSummary & {
  content: string;
  content_format: Format;
  files: FileMeta[];
  backlinks: { id: string; title: string; updated_at: number }[];
};
type Revision = {
  id: string;
  version: number;
  title: string;
  content: string;
  content_format: Format;
  tags: string[];
  summary: string;
  editor_id: string;
  editor_name: string;
  created_at: number;
};
type User = { Id: string; Role: string; DisplayName: string };
type View =
  "all" | "recent" | "starred" | "drafts" | "trash" | "search" | "page";
type Editing = {
  page?: WikiPage;
  initial: Values;
  draft: string;
  key: number;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const load = (key: string, fallback: string) => {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
};
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};
const names: Record<Exclude<View, "page">, string> = {
  all: "전체 문서",
  recent: "최근 수정",
  starred: "즐겨찾기",
  drafts: "임시저장",
  trash: "휴지통",
  search: "검색 결과",
};
export function WikiApp({ user, exit }: { user: User; exit: () => void }) {
  const [pages, setPages] = useState<WikiSummary[]>([]),
    [trash, setTrash] = useState<WikiSummary[]>([]),
    [found, setFound] = useState<WikiSummary[]>([]),
    [ready, prepare] = useState(false),
    [view, show] = useState<View>("all"),
    [page, setPage] = useState<WikiPage>(),
    [loading, wait] = useState(false),
    lateLoading = useDelayedFlag(loading, 100),
    [editing, setEditing] = useState<Editing>(),
    [query, search] = useState(""),
    [modal, popup] = useState<
      "" | "new" | "history" | "share" | "titles" | "templates"
    >(""),
    [templates, setTemplates] = useState<WikiTemplate[]>([]),
    [form, compose] = useState<TemplateDraft>(),
    [target, aim] = useState<MenuTarget>(),
    [relocating, relocate] = useState<{
      kind: "move" | "copy";
      page: WikiSummary;
    }>(),
    [leaving, confirmLeave] = useState<{ files: number; go: () => void }>(),
    [parentId, under] = useState(""),
    [choices, offer] = useState<WikiSummary[]>([]),
    [busy, work] = useState(false),
    [err, warn] = useState(""),
    [note, tell] = useState({ text: "", key: 0 }),
    [side, slide] = useState(() => load("wikiSidebar", "open") === "open"),
    [overlay, float] = useState(false),
    [rev, bump] = useState(0),
    [draftRev, drafted] = useState(0);
  const { ask, dialog } = useConfirm();
  const guard = useRef<Guard>({ busy: false, changed: false, files: 0 });
  const input = useRef<HTMLInputElement>(null);
  const current = useRef(""),
    ticket = useRef(0),
    trail = useRef<string[]>([]);
  const [depth, deepen] = useState(0);
  const say = (text: string) => tell({ text, key: Date.now() });
  const [bar, setBar] = useState<ExportBarState>();
  const exporter = useRef<AbortController>(undefined);
  const barTimer = useRef(0);
  useEffect(
    () => () => {
      exporter.current?.abort();
      clearTimeout(barTimer.current);
    },
    [],
  );
  const closeBar = () => {
    clearTimeout(barTimer.current);
    setBar((b) => (b ? { ...b, leaving: true } : b));
  };
  async function download(p: WikiSummary, format: ExportFormat, tree: boolean) {
    if (exporter.current) return say("다른 문서를 내보내는 중입니다.");
    const job = (exporter.current = new AbortController());
    warn("");
    clearTimeout(barTimer.current);
    const label = tree ? ".zip" : "." + format;
    setBar({
      id: Date.now(),
      title: p.title,
      label,
      phase: "run",
      progress: { text: "내보내기 준비 중…" },
    });
    try {
      const name = await exportWiki({
        id: p.id,
        title: p.title,
        format,
        tree,
        titles,
        signal: job.signal,
        progress: (progress) =>
          setBar((b) => (b && b.phase === "run" ? { ...b, progress } : b)),
      });
      if (name) {
        say("'" + name + "' 저장했습니다.");
        setBar((b) =>
          b ? { ...b, phase: "done", progress: { text: "저장 완료", percent: 100 } } : b,
        );
        barTimer.current = window.setTimeout(closeBar, 1600);
      } else closeBar();
    } catch (e) {
      // Cancelled or not, a failed export leaves its reason on the bar.
      setBar((b) => (b ? { ...b, phase: "error", error: message(e) } : b));
    } finally {
      exporter.current = undefined;
    }
  }
  const admin = user.Role === "admin";
  const owner = (p: WikiSummary) => admin || p.created_by === user.Id;
  const writable = (p: WikiSummary) =>
    !p.deleted_at && (!p.is_locked || owner(p));

  const byId = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const titleKey = pages
    .map((p) => p.title.toLowerCase())
    .sort()
    .join("\n");
  const titles = useMemo(
    () => new Set(titleKey ? titleKey.split("\n") : []),
    [titleKey],
  );
  const iconKey = pages
    .filter((p) => p.icon)
    .map((p) => p.title.toLowerCase() + "\t" + p.icon)
    .sort()
    .join("\n");
  const icons = useMemo(
    () =>
      new Map(
        iconKey
          ? iconKey.split("\n").map((l) => l.split("\t") as [string, string])
          : [],
      ),
    [iconKey],
  );
  const [iconFor, pickIcon] = useState<WikiSummary>();
  async function saveIcon(p: WikiSummary, icon: string) {
    pickIcon(undefined);
    try {
      await request("wiki/pages/" + p.id + "/icon", "POST", {
        icon,
        base_icon: p.icon ?? "",
      });
      say("아이콘을 바꿨습니다.");
    } catch (e) {
      warn(message(e));
    }
    refresh();
    if (page?.id === p.id)
      setPage({ ...page, ...(await request("wiki/pages/" + p.id)) });
  }
  // Templates hold text only: body files become plain notes first.
  function asTemplate(p: WikiPage) {
    const format = p.content_format ?? 0;
    const draft = {
      name: Array.from(p.title).slice(0, 80).join(""),
      description: "",
      title_template: "",
      content: p.content,
      content_format: format,
      tags: p.tags,
    };
    if (!bodyFiles(p.content, format).all.size) return compose(draft);
    ask({
      title: "본문 파일은 빼고 저장합니다",
      detail:
        "템플릿에는 본문 이미지나 첨부 링크를 포함할 수 없어, 그 자리를 안내 글자로 바꿉니다.",
      accept: "바꿔서 계속",
      safe: true,
      action: () =>
        compose({
          ...draft,
          content: dropImages(p.content, "이미지", "첨부"),
        }),
    });
  }
  function ancestors(id: string) {
    const out: WikiSummary[] = [];
    for (let p = byId.get(id); p && !out.includes(p); p = byId.get(p.parent_id))
      out.unshift(p);
    return out;
  }
  const path = (id: string) =>
    ancestors(id)
      .map((p) => p.title)
      .join(" / ");

  // Every (re)connection announces itself, which refreshes the wiki below.
  const offline = useSync(exit, () => {});
  useState(() => adoptDrafts(user.Id));
  useEffect(() => {
    let stale = false;
    request("wiki/templates")
      .then((rows: WikiTemplate[]) => {
        if (!stale) setTemplates(rows);
      })
      .catch((e) => {
        if (!stale) warn(message(e));
      });
    return () => {
      stale = true;
    };
  }, [rev]);
  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => bump((n) => n + 1), 120);
    };
    window.addEventListener("lm-wiki", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("lm-wiki", refresh);
    };
  }, []);
  useEffect(() => {
    let stale = false;
    request("wiki/pages")
      .then((rows: WikiSummary[]) => {
        if (stale) return;
        setPages(rows);
        prepare(true);
      })
      .catch((e) => {
        if (!stale) warn(message(e));
      });
    // Refresh the open document in place. Its editor keeps its own snapshot.
    const id = current.current;
    if (id) {
      const n = ticket.current;
      request("wiki/pages/" + id)
        .then((p: WikiPage) => {
          if (!stale && n === ticket.current && current.current === id)
            setPage(p);
        })
        .catch((e) => {
          if (stale || current.current !== id || !(e instanceof Failure))
            return;
          if (e.status === 404 || e.status === 403) {
            setPage(undefined);
            current.current = "";
            show((v) => (v === "page" ? "all" : v));
            say("문서가 휴지통으로 이동했거나 삭제되었습니다.");
          }
        });
    }
    return () => {
      stale = true;
    };
  }, [rev]);
  useEffect(() => {
    if (view !== "trash") return;
    let stale = false;
    request("wiki/pages?trashed=1")
      .then((rows: WikiSummary[]) => {
        if (!stale) setTrash(rows);
      })
      .catch((e) => {
        if (!stale) warn(message(e));
      });
    return () => {
      stale = true;
    };
  }, [view, rev]);
  const term = normal(query);
  useEffect(() => {
    if (view !== "search" || !term || term[0] === "#") return;
    let stale = false;
    const timer = setTimeout(
      () =>
        request("wiki/pages?q=" + encodeURIComponent(term))
          .then((rows: WikiSummary[]) => {
            if (!stale) setFound(rows);
          })
          .catch((e) => {
            if (!stale) warn(message(e));
          }),
      180,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [view, term, rev]);

  // Moving away from changed text always asks. Automatic drafts remain a
  // safety net for closed windows and ended sessions.
  function depart(next: () => void) {
    const now = guard.current;
    if (now.busy) return;
    const go = () => {
      setEditing(undefined);
      drafted((n) => n + 1);
      next();
    };
    const left = editing && (now.check?.() ?? now);
    if (left && (left.changed || left.files))
      confirmLeave({ files: left.files, go });
    else go();
  }
  // The listener below outlives many renders; it must see the open editor.
  const openRef = useRef<(id: string) => void>(() => {});
  useEffect(() => {
    function consume() {
      try {
        const raw = localStorage.getItem("lm:nav:wiki");
        if (!raw) return;
        const nav = JSON.parse(raw);
        localStorage.removeItem("lm:nav:wiki");
        if (
          !nav ||
          !nav.id ||
          typeof nav.ts !== "number" ||
          Date.now() - nav.ts > 30000
        )
          return;
        openRef.current(nav.id);
      } catch {}
    }
    if (ready) consume();
    window.addEventListener("storage", consume);
    window.addEventListener("focus", consume);
    return () => {
      window.removeEventListener("storage", consume);
      window.removeEventListener("focus", consume);
    };
  }, [ready]);
  function remember() {
    if (!current.current) return;
    trail.current = [...trail.current.slice(-29), current.current];
    deepen(trail.current.length);
  }
  function visit(id: string) {
    const n = ++ticket.current;
    current.current = id;
    float(false);
    warn("");
    wait(true);
    show("page");
    setPage((p) => (p?.id === id ? p : undefined));
    request("wiki/pages/" + id)
      .then((p: WikiPage) => {
        if (n === ticket.current) setPage(p);
      })
      .catch((e) => {
        if (n !== ticket.current) return;
        current.current = "";
        show("all");
        warn(message(e));
      })
      .finally(() => {
        if (n === ticket.current) wait(false);
      });
  }
  function open(id: string) {
    if (id === current.current && view === "page" && !editing)
      return float(false);
    depart(() => {
      if (current.current !== id) remember();
      visit(id);
    });
  }
  openRef.current = open;
  function browse(next: View) {
    depart(() => {
      ticket.current++;
      current.current = "";
      setPage(undefined);
      wait(false);
      if (next !== "search") search("");
      show(next);
      float(false);
      warn("");
    });
  }
  function back() {
    const id = trail.current.at(-1);
    if (!id) return;
    depart(() => {
      trail.current = trail.current.slice(0, -1);
      deepen(trail.current.length);
      visit(id);
    });
  }
  function find(value: string) {
    if (value && view !== "search") {
      if (editing) return depart(() => begin(value));
      begin(value);
    } else {
      search(value);
      if (!value && view === "search") show("all");
    }
  }
  function begin(value: string) {
    ticket.current++;
    current.current = "";
    setPage(undefined);
    wait(false);
    setFound([]);
    search(value);
    show("search");
  }
  function edit(initial: Values, target?: WikiPage, draft?: string) {
    popup("");
    warn("");
    if (!target) {
      ticket.current++;
      remember();
      current.current = "";
      setPage(undefined);
    }
    setEditing({
      page: target,
      initial,
      draft: target?.id || draft || crypto.randomUUID(),
      key: Date.now(),
    });
  }
  const valuesOf = (p: WikiPage): Values => ({
    title: p.title,
    content: p.content,
    tags: p.tags,
    parent_id: p.parent_id,
    summary: "",
    format: p.content_format ?? 0,
    icon: p.icon ?? "",
  });
  function create(parent = "") {
    depart(() => {
      under(parent);
      popup("new");
      float(false);
    });
  }
  const follow = useRef<(title: string) => void>(() => {});
  follow.current = (raw) => {
    const title = normal(raw);
    let rows = pages.filter((p) => p.title === title);
    if (!rows.length)
      rows = pages.filter((p) => p.title.toLowerCase() === title.toLowerCase());
    if (rows.length === 1) return open(rows[0].id);
    if (rows.length) {
      offer(rows);
      popup("titles");
      return;
    }
    if (editing) return say("‘" + title + "’ 문서는 아직 없습니다.");
    ask({
      title: "없는 문서입니다",
      detail: "‘" + title + "’ 문서를 새로 만들까요?",
      accept: "새 문서 만들기",
      safe: true,
      action: () =>
        edit({
          ...blank,
          title,
          parent_id: page && !page.deleted_at ? page.parent_id : "",
        }),
    });
  };
  const follows = useCallback((title: string) => follow.current(title), []);
  const blank: Values = {
    title: "",
    content: "",
    tags: [],
    parent_id: "",
    summary: "",
    format: 1,
    icon: "",
  };
  const fromTemplate = (t: TemplateDraft) =>
    edit({
      ...blank,
      title: t.title_template,
      content: t.content,
      format: t.content ? (t.content_format ?? 0) : 1,
      tags: t.tags,
      parent_id: parentId,
    });
  // A draft whose original is gone continues as a new document.
  function resume(info: DraftInfo) {
    depart(() => {
      if (!info.page) return edit(blank, undefined, info.key);
      void act(async () => {
        let target: WikiPage | undefined;
        try {
          target = await request("wiki/pages/" + info.page);
        } catch (e) {
          if (!(e instanceof Failure) || (e.status !== 404 && e.status !== 403))
            throw e;
        }
        if (target && !target.deleted_at) {
          remember();
          ticket.current++;
          current.current = target.id;
          setPage(target);
          show("page");
          edit(valuesOf(target), target);
          return;
        }
        ask({
          title: "원본 문서를 찾을 수 없습니다",
          detail:
            "휴지통으로 이동했거나 삭제된 문서입니다. 임시저장한 내용을 새 문서로 이어서 쓸까요?",
          accept: "새 문서로 이어쓰기",
          safe: true,
          action: () => {
            const draft = readDraft(user.Id, info.key);
            if (!draft) return;
            const key = crypto.randomUUID();
            if (writeDraft(user.Id, key, "", { ...draft, base_version: 0 }))
              dropDraft(user.Id, info.key);
            edit(blank, undefined, key);
          },
        });
      });
    });
  }
  function removeDrafts(rows: DraftInfo[]) {
    ask({
      title: rows.length > 1 ? "임시저장 전체 삭제" : "임시저장 삭제",
      detail:
        rows.length > 1
          ? "임시저장 " +
            rows.length +
            "건을 모두 삭제합니다. 저장된 문서는 그대로입니다."
          : "‘" +
            (rows[0].title || "제목 없음") +
            "’ 임시저장을 삭제합니다. 저장된 문서는 그대로입니다.",
      accept: "삭제",
      action: () => {
        rows.forEach((r) => dropDraft(user.Id, r.key));
        drafted((n) => n + 1);
      },
    });
  }
  async function act(run: () => Promise<void>) {
    if (busy) return;
    work(true);
    warn("");
    try {
      await run();
    } catch (e) {
      warn(message(e));
    } finally {
      work(false);
    }
  }
  const refresh = () => bump((n) => n + 1);
  const star = (p: WikiSummary) =>
    act(async () => {
      const starred = !p.starred;
      await request("wiki/pages/" + p.id + "/star", "POST", { starred });
      setPage((v) => (v?.id === p.id ? { ...v, starred } : v));
      setPages((rows) =>
        rows.map((r) => (r.id === p.id ? { ...r, starred } : r)),
      );
    });
  const lock = (p: WikiPage) =>
    ask({
      title: p.is_locked ? "문서 잠금 해제" : "문서 잠금",
      detail: p.is_locked
        ? "모든 사용자가 이 문서를 편집할 수 있게 됩니다."
        : "작성자와 관리자만 이 문서를 편집할 수 있게 됩니다.",
      accept: p.is_locked ? "잠금 해제" : "잠금",
      safe: true,
      action: () =>
        void act(async () => {
          const locked = !p.is_locked;
          await request("wiki/pages/" + p.id + "/lock", "POST", { locked });
          say(locked ? "문서를 잠갔습니다." : "잠금을 해제했습니다.");
          refresh();
        }),
    });
  const discard = (p: WikiSummary) => {
    const nested = pages.filter((c) => c.parent_id === p.id).length;
    ask({
      title: "휴지통으로 이동",
      detail:
        "‘" +
        p.title +
        "’ 문서를 휴지통으로 옮깁니다." +
        (nested
          ? " 하위 문서 " + nested + "개는 삭제되지 않고 최상위에 표시됩니다."
          : ""),
      accept: "휴지통 이동",
      action: () =>
        void act(async () => {
          const shown = current.current === p.id;
          if (shown) {
            ticket.current++;
            current.current = "";
          }
          try {
            await request("wiki/pages/" + p.id, "DELETE");
          } catch (e) {
            if (shown) current.current = p.id;
            throw e;
          }
          if (shown) {
            setPage(undefined);
            show("all");
          }
          say("휴지통으로 옮겼습니다.");
          refresh();
        }),
    });
  };
  // Levels are saved one by one. Whatever happens, show the server's order.
  async function reorder(levels: [string, string[]][]) {
    warn("");
    try {
      for (const [parent_id, ordered_ids] of levels)
        await request("wiki/pages/reorder", "POST", { parent_id, ordered_ids });
      say("문서 순서를 저장했습니다.");
    } catch (e) {
      warn(message(e));
      throw e;
    } finally {
      const rows = await request("wiki/pages").catch(() => undefined);
      if (rows) setPages(rows);
    }
  }
  const recover = (p: WikiSummary) =>
    void act(async () => {
      const restored: WikiPage = await request(
        "wiki/pages/" + p.id + "/restore",
        "POST",
        {},
      );
      say("문서를 복구했습니다.");
      setTrash((rows) => rows.filter((r) => r.id !== p.id));
      ticket.current++;
      current.current = restored.id;
      setPage(restored);
      show("page");
      refresh();
    });
  const purge = (p: WikiSummary) =>
    ask({
      title: "영구 삭제",
      detail:
        "‘" +
        p.title +
        "’ 문서와 버전 이력, 첨부파일을 모두 삭제합니다. 되돌릴 수 없습니다.",
      accept: "영구 삭제",
      action: () =>
        void act(async () => {
          const shown = current.current;
          ticket.current++;
          current.current = "";
          try {
            await request("wiki/pages/" + p.id + "?purge=1", "DELETE");
          } catch (e) {
            current.current = shown;
            throw e;
          }
          dropDraft(user.Id, p.id);
          setPage(undefined);
          setTrash((rows) => rows.filter((r) => r.id !== p.id));
          show("trash");
          say("영구 삭제했습니다.");
          refresh();
        }),
    });
  const detach = (p: WikiPage, file?: FileMeta) =>
    ask({
      title: file ? "첨부만 삭제" : "첨부 전체 삭제",
      detail:
        "문서는 유지하고 " +
        (file ? "‘" + file.name + "’ 파일을" : "모든 첨부파일을") +
        " 삭제합니다. 되돌릴 수 없습니다.",
      accept: "삭제",
      action: () =>
        void act(async () => {
          await request(
            "wiki/pages/" + p.id + "/files" + (file ? "/" + file.id : ""),
            "DELETE",
          );
          say("첨부를 삭제했습니다.");
          refresh();
        }),
    });

  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape" && overlay) {
        e.preventDefault();
        float(false);
      }
      if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [overlay]);

  const recent = useMemo(
    () => [...pages].sort((a, b) => b.updated_at - a.updated_at),
    [pages],
  );
  const named = useMemo(
    () =>
      [...pages].sort((a, b) =>
        a.title.localeCompare(b.title, "ko", { numeric: true }),
      ),
    [pages],
  );
  const stars = recent.filter((p) => p.starred);
  const tagged = term[0] === "#" ? term.slice(1).trim().toLowerCase() : "";
  const listed =
    view === "trash"
      ? trash
      : view === "starred"
        ? stars
        : view !== "search"
          ? view === "all"
            ? named
            : recent
          : term[0] === "#"
            ? recent.filter((p) =>
                p.tags.some((t) => t.toLowerCase().includes(tagged)),
              )
            : found;
  const drafts = useMemo(
    () => listDrafts(user.Id),
    [editing, draftRev, view, modal],
  );
  const pageDraft = useMemo(
    () => (page && !editing ? readDraft(user.Id, page.id) : undefined),
    [page, editing, draftRev],
  );
  const toggleSide = () => {
    if (matchMedia("(max-width: 720px)").matches) return float(!overlay);
    slide(!side);
    keep("wikiSidebar", side ? "closed" : "open");
  };
  return (
    <div className="workspace wiki">
      <div className="wikiBar">
        <button
          aria-label="문서 목록"
          title="문서 목록 접기 / 펼치기"
          onClick={toggleSide}
        >
          {side ? <PanelLeftClose /> : <PanelLeftOpen />}
        </button>
        <strong>
          <BookOpen aria-hidden="true" />공용 위키
        </strong>
        <button
          aria-label="이전 문서"
          title="이전 문서"
          disabled={!depth}
          onClick={back}
        >
          <ArrowLeft />
        </button>
        <div className="quickBox wikiSearch">
          <input
            ref={input}
            className="quick"
            aria-label="위키 검색"
            placeholder="제목 · 본문 · #태그 검색 (Ctrl+K)"
            maxLength={100}
            value={query}
            onChange={(e) => find(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                find("");
              }
            }}
          />
          {query && (
            <button
              aria-label="검색 지우기"
              onClick={() => {
                find("");
                input.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <SyncState offline={offline} />
        <ThemeToggle />
        <button className="solid" onClick={() => create()}>
          <Plus />새 문서
        </button>
      </div>
      <OfflineBar offline={offline} />
      {err && (
        <button role="alert" className="warning" onClick={() => warn("")}>
          {err} <X aria-hidden="true" className="noticeX" />
        </button>
      )}
      <div
        className={
          "wikiBody" + (side ? "" : " folded") + (overlay ? " overlay" : "")
        }
      >
        {overlay && <div className="wikiShade" onClick={() => float(false)} />}
        <div className="wikiSide">
          <div className="wikiQuick">
            {(
              [
                ["all", <FileText />, pages.length],
                ["recent", <Clock3 />, 0],
                ["starred", <Star />, stars.length],
                ["drafts", <FilePenLine />, drafts.length],
                ["trash", <Trash2 />, 0],
              ] as [Exclude<View, "page">, React.ReactNode, number][]
            ).map(([key, icon, count]) => (
              <button
                key={key}
                aria-pressed={view === key && !editing}
                onClick={() => browse(key)}
              >
                {icon}
                <span>{names[key]}</span>
                {count > 0 && <small>{count}</small>}
              </button>
            ))}
          </div>
          <Tree
            pages={pages}
            selected={editing?.page?.id || page?.id || ""}
            trail={ancestors(page?.parent_id || "")}
            open={open}
            add={create}
            menu={(page, x, y) => aim({ page, x, y })}
            save={reorder}
          />
        </div>
        {editing ? (
          <div className="wikiMain">
            <WikiEditor
              key={editing.key}
              me={user.Id}
              draftKey={editing.draft}
              stored={() => drafted((n) => n + 1)}
              page={editing.page}
              initial={editing.initial}
              pages={pages}
              titles={titles}
              path={path}
              openTitle={follows}
              guard={guard}
              cancel={() =>
                depart(() => {
                  if (!editing.page) show("all");
                  refresh();
                })
              }
              done={(saved) => {
                setEditing(undefined);
                drafted((n) => n + 1);
                ticket.current++;
                current.current = saved.id;
                setPage(saved);
                show("page");
                say("저장했습니다 (v" + saved.version + ").");
                refresh();
              }}
              reload={(fresh) => {
                setPage(fresh);
                edit(valuesOf(fresh), fresh);
              }}
            />
          </div>
        ) : view === "page" ? (
          page ? (
            <Reader
              key={page.id}
              page={page}
              trail={ancestors(page.parent_id)}
              titles={titles}
              icons={icons}
              busy={busy}
              canEdit={writable(page)}
              canManage={owner(page)}
              draft={pageDraft?.at}
              follow={follows}
              open={open}
              home={() => browse("all")}
              tag={(t) => find("#" + t)}
              edit={() => edit(valuesOf(page), page)}
              star={() => void star(page)}
              lock={() => lock(page)}
              discard={() => discard(page)}
              recover={() => recover(page)}
              purge={() => purge(page)}
              detach={(f) => detach(page, f)}
              history={() => popup("history")}
              share={() => popup("share")}
              more={(x, y) => aim({ page, x, y, reading: true })}
              say={say}
            />
          ) : (
            <div className="wikiMain">
              {loading ? (
                lateLoading ? (
                  <DocSkeleton />
                ) : null
              ) : (
                <p className="wikiEmpty" role="status">
                  문서를 선택하세요.
                </p>
              )}
            </div>
          )
        ) : view === "drafts" ? (
          <Drafts
            rows={drafts}
            path={path}
            busy={busy}
            resume={resume}
            remove={removeDrafts}
          />
        ) : (
          <div className="wikiMain wikiScroll" key={view}>
            <div className="stretchBody wikiList">
              <h2>
                {names[view]}
                <small>{listed.length}개</small>
              </h2>
              {listed.map((p) => (
                <div className="wikiCard" key={p.id}>
                  <button className="wikiCardOpen" onClick={() => open(p.id)}>
                    <strong>
                      <DocIcon id={p.icon} />
                      {p.title}
                      {p.is_locked && <Lock aria-label="잠긴 문서" />}
                    </strong>
                    {p.snippet && <span>{plain(p.snippet)}</span>}
                    <small>
                      {p.deleted_at
                        ? when(p.deleted_at) + " 삭제"
                        : p.editor_name + " · " + when(p.updated_at)}
                      {p.tags.length > 0 &&
                        " · " + p.tags.map((t) => "#" + t).join(" ")}
                    </small>
                  </button>
                  {view === "trash" ? (
                    owner(p) && (
                      <div>
                        <button disabled={busy} onClick={() => recover(p)}>
                          <Undo2 />
                          복구
                        </button>
                        <button
                          className="danger"
                          disabled={busy}
                          onClick={() => purge(p)}
                        >
                          영구 삭제
                        </button>
                      </div>
                    )
                  ) : (
                    <button
                      className="wikiStar"
                      disabled={busy}
                      aria-pressed={p.starred}
                      aria-label={p.title + " 즐겨찾기"}
                      onClick={() => void star(p)}
                    >
                      <Star />
                    </button>
                  )}
                </div>
              ))}
              {!listed.length && (
                <div className="wikiEmpty">
                  {!ready
                    ? "문서를 불러오는 중"
                    : view === "trash"
                      ? "휴지통이 비어 있습니다."
                      : view === "starred"
                        ? "문서의 ★ 버튼을 누르면 여기에 모입니다."
                        : view === "search"
                          ? "검색 결과가 없습니다."
                          : "아직 문서가 없습니다. 첫 문서를 만들어 보세요."}
                  {ready && view === "all" && (
                    <button className="solid" onClick={() => create()}>
                      <Plus />새 문서
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {modal === "new" && (
        <NewDocument
          parent={path(parentId)}
          drafts={drafts.filter((d) => !d.page)}
          templates={templates}
          start={fromTemplate}
          resume={(d) => {
            popup("");
            resume(d);
          }}
          manage={() => popup("templates")}
          close={() => popup("")}
        />
      )}
      {modal === "templates" && (
        <TemplateManager
          me={user.Id}
          admin={admin}
          templates={templates}
          edit={compose}
          changed={(text) => {
            say(text);
            refresh();
          }}
          close={() => popup("")}
        />
      )}
      {form && (
        <TemplateForm
          initial={form}
          close={() => compose(undefined)}
          done={(text) => {
            compose(undefined);
            say(text);
            refresh();
          }}
        />
      )}
      {target && (
        <TreeMenu
          target={target}
          owner={owner(target.page)}
          locked={target.page.is_locked && !owner(target.page)}
          close={() => aim(undefined)}
          children={descendants(pages, target.page.id).size - 1}
          download={(p, format, tree) => void download(p, format, tree)}
          act={(kind, p) => {
            if (kind === "add") create(p.id);
            else if (kind === "star") void star(p);
            else if (kind === "template" && page) asTemplate(page);
            else if (kind === "print") setTimeout(() => window.print(), 50);
            else if (kind === "icon") pickIcon(p);
            else if (kind === "trash")
              if (editing?.page?.id === p.id) depart(() => discard(p));
              else discard(p);
            else if (kind !== "template") relocate({ kind, page: p });
          }}
        />
      )}
      {iconFor && (
        <IconPicker
          value={iconFor.icon ?? ""}
          pick={(icon) => void saveIcon(iconFor, icon)}
          close={() => pickIcon(undefined)}
        />
      )}
      {relocating && (
        <Relocate
          {...relocating}
          pages={pages}
          path={path}
          close={() => relocate(undefined)}
          submit={async (body) => {
            const { kind, page: p } = relocating;
            const result: WikiPage = await request(
              "wiki/pages/" + p.id + "/" + kind,
              "POST",
              body,
            );
            relocate(undefined);
            refresh();
            if (kind === "move") {
              say(
                "‘" +
                  p.title +
                  "’ 문서를 " +
                  (byId.get(result.parent_id)?.title || "최상위") +
                  " 아래로 옮겼습니다.",
              );
            } else {
              say("‘" + result.title + "’ 문서를 만들었습니다.");
              if (!editing) {
                remember();
                visit(result.id);
              }
            }
          }}
        />
      )}
      {leaving && (
        <Modal
          label="편집 중인 내용"
          className="panel confirmDialog wikiLeave"
          close={() => confirmLeave(undefined)}
        >
          <h3>저장하지 않은 변경 내용이 있습니다</h3>
          <p>
            임시저장하면 이 PC에 남아 나중에 이어서 쓸 수 있습니다.
            {leaving.files > 0 &&
              " 추가한 첨부 " +
                leaving.files +
                "개는 임시저장되지 않고 제거됩니다."}
          </p>
          <div>
            <button type="button" data-focus data-dismiss>
              계속 편집
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                confirmLeave(undefined);
                guard.current.discard?.();
                leaving.go();
              }}
            >
              저장하지 않고 나가기
            </button>
            <button
              type="button"
              className="solid"
              onClick={() => {
                confirmLeave(undefined);
                guard.current.flush?.();
                leaving.go();
              }}
            >
              임시저장 후 나가기
            </button>
          </div>
        </Modal>
      )}
      {modal === "titles" && (
        <Modal
          label="같은 제목의 문서"
          className="panel wikiPicker"
          close={() => popup("")}
        >
          <header>
            <strong>같은 제목의 문서가 여러 개입니다</strong>
            <button data-dismiss aria-label="닫기">
              <X />
            </button>
          </header>
          {choices.map((p) => (
            <button
              key={p.id}
              className="choice"
              onClick={() => {
                popup("");
                open(p.id);
              }}
            >
              <span>
                <DocIcon id={p.icon} /> {p.title}
                <small>
                  {path(p.parent_id) || "최상위"} · {p.editor_name} ·{" "}
                  {when(p.updated_at)}
                </small>
              </span>
            </button>
          ))}
        </Modal>
      )}
      {modal === "history" && page && (
        <Revisions
          page={page}
          titles={titles}
          canEdit={writable(page)}
          close={() => popup("")}
          done={(restored) => {
            popup("");
            ticket.current++;
            setPage(restored);
            say("복원했습니다 (v" + restored.version + ").");
            refresh();
          }}
        />
      )}
      {modal === "share" && page && (
        <Share
          page={page}
          close={() => popup("")}
          done={(name) => {
            popup("");
            say("‘" + name + "’에 문서를 공유했습니다.");
          }}
        />
      )}
      {dialog}
      {bar && (
        <ExportBar
          key={bar.id}
          bar={bar}
          cancel={() => {
            exporter.current?.abort();
            closeBar();
          }}
          close={closeBar}
          gone={() => setBar((b) => (b?.id === bar.id ? undefined : b))}
        />
      )}
      {note.text && <Toast key={note.key} text={note.text} />}
    </div>
  );
}

type ExportBarState = {
  id: number;
  title: string;
  label: string;
  phase: "run" | "done" | "error";
  progress: ExportProgress;
  error?: string;
  leaving?: boolean;
};
// Rises from the bottom of the wiki while a document is being saved. A bar
// that is leaving is removed when its exit ends, or at once without motion.
function ExportBar({
  bar,
  cancel,
  close,
  gone,
}: {
  bar: ExportBarState;
  cancel: () => void;
  close: () => void;
  gone: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!bar.leaving) return;
    if (!motionEnabled()) return gone();
    const el = ref.current;
    el?.addEventListener("animationend", gone, { once: true });
    el?.addEventListener("animationcancel", gone, { once: true });
    const timer = setTimeout(gone, 400);
    return () => {
      clearTimeout(timer);
      el?.removeEventListener("animationend", gone);
      el?.removeEventListener("animationcancel", gone);
    };
  }, [bar.leaving]);
  const { percent } = bar.progress;
  return (
    <div
      ref={ref}
      className="wikiExportBar wikiExporting"
      data-phase={bar.phase}
      data-leaving={bar.leaving || undefined}
      role={bar.phase === "error" ? "alert" : "status"}
    >
      <div className="wikiExportHead">
        <b title={bar.title}>{bar.title}</b>
        <small>{bar.label}</small>
      </div>
      <span className="wikiExportText">
        {bar.phase === "error" ? bar.error : bar.progress.text}
      </span>
      {bar.phase !== "error" && (
        <span
          className="wikiExportMeter"
          role="progressbar"
          aria-label="내보내기 진행률"
          aria-valuenow={percent}
          data-indeterminate={percent === undefined || undefined}
        >
          <i
            style={
              percent === undefined
                ? undefined
                : { transform: "scaleX(" + Math.min(1, percent / 100) + ")" }
            }
          />
        </span>
      )}
      {bar.phase === "run" ? (
        <button onClick={cancel}>취소</button>
      ) : (
        <button aria-label="알림 닫기" onClick={close}>
          <X />
        </button>
      )}
    </div>
  );
}

function Drafts({
  rows,
  path,
  busy,
  resume,
  remove,
}: {
  rows: DraftInfo[];
  path: (id: string) => string;
  busy: boolean;
  resume: (info: DraftInfo) => void;
  remove: (rows: DraftInfo[]) => void;
}) {
  return (
    <div className="wikiMain wikiScroll">
      <div className="stretchBody wikiList">
        <h2>
          임시저장
          <small>{rows.length}개 · 이 PC에만 보관됩니다</small>
          {rows.length > 0 && (
            <button className="danger" onClick={() => remove(rows)}>
              전체 삭제
            </button>
          )}
        </h2>
        {rows.map((d) => (
          <div className="wikiCard" key={d.key}>
            <button
              className="wikiCardOpen"
              disabled={busy}
              onClick={() => resume(d)}
            >
              <strong>
                <small className="wikiBadge" data-new={!d.page || undefined}>
                  {d.page ? "수정 중" : "새 문서"}
                </small>
                {d.title || "제목 없음"}
              </strong>
              {d.excerpt && <span>{plain(d.excerpt)}</span>}
              <small>
                {path(d.parent_id) || "최상위"} · {when(d.at)} 임시저장
              </small>
            </button>
            <div>
              <button disabled={busy} onClick={() => resume(d)}>
                <Pencil />
                이어서 편집
              </button>
              <button
                className="danger"
                aria-label={(d.title || "제목 없음") + " 임시저장 삭제"}
                onClick={() => remove([d])}
              >
                삭제
              </button>
            </div>
          </div>
        ))}
        {!rows.length && (
          <div className="wikiEmpty">임시저장한 글이 없습니다.</div>
        )}
      </div>
    </div>
  );
}

function Reader({
  page: p,
  trail,
  titles,
  icons,
  busy,
  canEdit,
  canManage,
  draft,
  follow,
  open,
  home,
  tag,
  edit,
  star,
  lock,
  discard,
  recover,
  purge,
  detach,
  history,
  share,
  more,
  say,
}: {
  page: WikiPage;
  trail: WikiSummary[];
  titles: Set<string>;
  icons: Map<string, string>;
  busy: boolean;
  canEdit: boolean;
  canManage: boolean;
  draft?: number;
  follow: (title: string) => void;
  open: (id: string) => void;
  home: () => void;
  tag: (value: string) => void;
  edit: () => void;
  star: () => void;
  lock: () => void;
  discard: () => void;
  recover: () => void;
  purge: () => void;
  detach: (file?: FileMeta) => void;
  history: () => void;
  share: () => void;
  more: (x: number, y: number) => void;
  say: (text: string) => void;
}) {
  const [toc, outline] = useState<{ text: string; level: number }[]>([]),
    [manage, handle] = useState(false),
    [aside, reveal] = useState(() => load("wikiAside", "open") === "open");
  const text = useRef<HTMLDivElement>(null);
  // 인쇄 / PDF, and the browser's own print command.
  useEffect(
    () =>
      printable(() => ({
        title: p.title,
        meta:
          "작성 " +
          p.author_name +
          " · 수정 " +
          p.editor_name +
          " " +
          when(p.updated_at) +
          " · v" +
          p.version,
        body: text.current,
      })),
    [p],
  );
  const headings = () =>
    Array.from(
      text.current?.querySelectorAll<HTMLElement>(
        ".wikiText > :is(h1, h2, h3)",
      ) || [],
    );
  useLayoutEffect(() => {
    outline(
      headings().map((h) => ({
        text: h.innerText,
        level: Number(h.tagName[1]),
      })),
    );
  }, [p.content]);
  const files = p.files.filter((f) => !f.deleted);
  const inBody = useMemo(() => {
    const refs = bodyFiles(p.content, p.content_format ?? 0);
    return { images: refs.images, links: refs.links };
  }, [p.content, p.content_format]);
  const gone = !!p.deleted_at;
  const top = Math.min(...toc.map((h) => h.level));
  return (
    <div className={"wikiRead" + (aside ? "" : " narrow")}>
      <div className="wikiMain wikiScroll">
        <div className="stretchBody">
          <div className="wikiCrumbs">
            <button onClick={home}>공용 위키</button>
            {trail.map((a) => (
              <React.Fragment key={a.id}>
                <span aria-hidden="true">/</span>
                <button onClick={() => open(a.id)}>
                  {a.icon && <DocIcon id={a.icon} />}
                  {a.title}
                </button>
              </React.Fragment>
            ))}
          </div>
          <div className="wikiHead">
            <h1>
              <DocIcon id={p.icon} />
              {p.title}
            </h1>
            {p.is_locked && (
              <small className="wikiBadge">
                <Lock />
                잠긴 문서
              </small>
            )}
          </div>
          <div className="wikiMeta">
            {p.tags.map((t) => (
              <button key={t} className="wikiTag" onClick={() => tag(t)}>
                #{t}
              </button>
            ))}
            <span>
              {p.author_name} 작성 · {p.editor_name} {when(p.updated_at)} 수정 ·
              v{p.version}
            </span>
          </div>
          <div className="wikiActions">
            {gone ? (
              canManage && (
                <>
                  <button disabled={busy} onClick={recover}>
                    <Undo2 />
                    복구
                  </button>
                  <button className="danger" disabled={busy} onClick={purge}>
                    <Trash2 />
                    영구 삭제
                  </button>
                </>
              )
            ) : (
              <>
                {canEdit && (
                  <button className="solid" onClick={edit}>
                    <Pencil />
                    편집
                  </button>
                )}
                <button
                  className="wikiStar"
                  disabled={busy}
                  aria-pressed={p.starred}
                  onClick={star}
                >
                  <Star />
                  즐겨찾기
                </button>
                {canManage && (
                  <button disabled={busy} onClick={lock}>
                    {p.is_locked ? <LockOpen /> : <Lock />}
                    {p.is_locked ? "잠금 해제" : "잠금"}
                  </button>
                )}
                <button onClick={history}>
                  <History />
                  버전 이력
                </button>
                <button
                  aria-label="북마크 저장"
                  title="개인 보관함에 북마크 저장"
                  onClick={() => void saveBookmark("wiki", p.id).then(say)}
                >
                  <Bookmark />
                </button>
                <button onClick={share}>
                  <MessageSquare aria-hidden="true" />채팅 공유
                </button>
                <button
                  aria-label="문서 메뉴"
                  title="이동 · 복사 · 템플릿으로 저장"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    more(r.left, r.bottom + 4);
                  }}
                >
                  <Ellipsis />
                </button>
                {canManage && (
                  <button className="danger" disabled={busy} onClick={discard}>
                    <Trash2 />
                    휴지통 이동
                  </button>
                )}
              </>
            )}
            <button
              className="wikiInfo"
              aria-pressed={aside}
              aria-label="문서 정보 패널"
              title="문서 정보 접기 / 펼치기"
              onClick={() => {
                reveal(!aside);
                keep("wikiAside", aside ? "closed" : "open");
              }}
            >
              <Info />
            </button>
          </div>
          {gone && (
            <div className="wikiNote">
              휴지통에 있는 문서입니다. 복구하면 다시 편집할 수 있습니다.
            </div>
          )}
          {!gone && !canEdit && (
            <div className="wikiNote">
              작성자와 관리자만 편집할 수 있도록 잠긴 문서입니다.
            </div>
          )}
          {draft && canEdit && (
            <div className="wikiNote">
              저장하지 않은 편집 내용이 있습니다 ({when(draft)}).
              <button onClick={edit}>이어서 편집</button>
            </div>
          )}
          <div ref={text}>
            {p.content.trim() ? (
              <WikiText
                text={p.content}
                format={p.content_format}
                files={p.files}
                page={p.id}
                titles={titles}
                icons={icons}
                open={follow}
              />
            ) : (
              <p className="wikiEmpty">아직 작성된 내용이 없습니다.</p>
            )}
          </div>
          {p.files.length > 0 && (
            <section className="wikiFiles">
              <h2>
                <Paperclip />
                첨부파일 <small>{files.length}개</small>
                {canEdit && files.length > 0 && (
                  <button
                    aria-expanded={manage}
                    onClick={() => handle(!manage)}
                  >
                    {manage ? "관리 닫기" : "첨부 관리"}
                  </button>
                )}
              </h2>
              <BodyFiles files={p.files} {...inBody} page={p.id} />
              {manage && canEdit && files.length > 0 && (
                <div className="wikiManage">
                  {files.map((f) => (
                    <div key={f.id}>
                      <span>{f.name}</span>
                      <small>{bytes(f.size)}</small>
                      <button
                        className="danger"
                        disabled={busy}
                        aria-label={f.name + " 첨부만 삭제"}
                        onClick={() => detach(f)}
                      >
                        첨부만 삭제
                      </button>
                    </div>
                  ))}
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() => detach()}
                  >
                    첨부 전체 삭제
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      {aside && (
        <div className="wikiAside wikiScroll">
          <div className="stretchBody">
            {toc.length > 0 && (
              <section>
                <h3>목차</h3>
                {toc.map((h, i) => (
                  <button
                    key={i}
                    className="wikiToc"
                    title={h.text}
                    style={{ paddingLeft: 8 + (h.level - top) * 12 }}
                    onClick={() =>
                      headings()[i]?.scrollIntoView({
                        block: "start",
                        behavior: motionEnabled() ? "smooth" : "auto",
                      })
                    }
                  >
                    {h.text}
                  </button>
                ))}
              </section>
            )}
            <section>
              <h3>문서 정보</h3>
              <dl>
                <dt>작성</dt>
                <dd>
                  {p.author_name}
                  <br />
                  {when(p.created_at)}
                </dd>
                <dt>수정</dt>
                <dd>
                  {p.editor_name}
                  <br />
                  {when(p.updated_at)}
                </dd>
                <dt>버전</dt>
                <dd>v{p.version}</dd>
                <dt>편집</dt>
                <dd>{p.is_locked ? "작성자·관리자만" : "모든 사용자"}</dd>
              </dl>
            </section>
            <section>
              <h3>이 문서를 참조하는 문서</h3>
              {p.backlinks.map((b) => (
                <button
                  key={b.id}
                  className="wikiBack"
                  onClick={() => open(b.id)}
                >
                  <Link2 />
                  <span>{b.title}</span>
                </button>
              ))}
              {!p.backlinks.length && <p>아직 없습니다.</p>}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

type Line = { kind: "same" | "add" | "del"; text: string };
// Compare whole lines after removing the common head and tail. Very large
// rewrites are shown as one replacement instead of building a huge table.
export function compare(before: string, after: string): Line[] {
  const a = before.split("\n"),
    b = after.split("\n");
  let head = 0,
    tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const x = a.slice(head, a.length - tail),
    y = b.slice(head, b.length - tail);
  const same = (rows: string[]): Line[] =>
    rows.map((text) => ({ kind: "same", text }));
  const middle: Line[] = [];
  if (x.length * y.length > 2000000) {
    x.forEach((text) => middle.push({ kind: "del", text }));
    y.forEach((text) => middle.push({ kind: "add", text }));
  } else {
    const w = y.length + 1,
      best = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        best[i * w + j] =
          x[i] === y[j]
            ? best[(i + 1) * w + j + 1] + 1
            : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
    let i = 0,
      j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        middle.push({ kind: "same", text: x[i++] });
        j++;
      } else if (
        j >= y.length ||
        (i < x.length && best[(i + 1) * w + j] >= best[i * w + j + 1])
      )
        middle.push({ kind: "del", text: x[i++] });
      else middle.push({ kind: "add", text: y[j++] });
    }
  }
  return [
    ...same(a.slice(0, head)),
    ...middle,
    ...same(tail ? a.slice(-tail) : []),
  ];
}
// The words a reader sees on one line. Lines that only open or set up a block
// show none.
const shown = (line: string) =>
  /^\s*(:::(lt-.*)?|\{lt-table.*)\s*$/.test(line)
    ? ""
    : inspectWiki(line.replace(/:?-{3,}:?/g, "---"), 1).search.trim();
// Within one changed stretch, a line whose words stayed the same is a change of
// format only. Those lines are listed together.
function regroup(changed: Line[]) {
  const old = new Map<string, number[]>();
  changed.forEach((row, i) => {
    const words = row.kind === "del" && shown(row.text);
    if (words) old.set(words, [...(old.get(words) || []), i]);
  });
  const paired = new Set<number>(),
    format: Line[] = [],
    rest: number[] = [];
  changed.forEach((row, i) => {
    if (row.kind !== "add") return;
    const words = row.text.trim() && shown(row.text);
    const from = words ? old.get(words)?.shift() : undefined;
    if (from !== undefined) paired.add(from);
    if (from !== undefined || (words === "" && row.text.trim()))
      format.push(row);
    else rest.push(i);
  });
  changed.forEach((row, i) => {
    if (row.kind !== "del" || paired.has(i)) return;
    if (row.text.trim() && !shown(row.text)) format.push(row);
    else rest.push(i);
  });
  return { rest: rest.sort((a, b) => a - b).map((i) => changed[i]), format };
}
function Diff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => compare(before, after), [before, after]);
  const out: React.ReactNode[] = [];
  for (let i = 0; i < rows.length;) {
    let end = i;
    while (end < rows.length && rows[end].kind === "same") end++;
    if (end - i > 8) {
      const from = i ? i + 3 : i,
        to = end < rows.length ? end - 3 : end;
      for (; i < from; i++) out.push(<Row key={i} row={rows[i]} />);
      if (to > from)
        out.push(
          <div key={"gap" + i} className="wikiGap">
            같은 내용 {to - from}줄
          </div>,
        );
      i = to;
    }
    for (; i < end; i++) out.push(<Row key={i} row={rows[i]} />);
    const start = i;
    while (i < rows.length && rows[i].kind !== "same") i++;
    const { rest, format } = regroup(rows.slice(start, i));
    rest.forEach((row, j) => out.push(<Row key={start + "-" + j} row={row} />));
    if (format.length)
      out.push(
        <details key={"format" + start} className="wikiFormat">
          <summary>서식 변경 {format.length}줄</summary>
          {format.map((row, j) => (
            <Row key={j} row={row} />
          ))}
        </details>,
      );
  }
  if (rows.every((r) => r.kind === "same"))
    return <p className="wikiEmpty">현재 본문과 내용이 같습니다.</p>;
  return <div className="wikiDiff">{out}</div>;
}
const Row = ({ row }: { row: Line }) => (
  <div data-kind={row.kind}>
    <b aria-label={{ same: "", add: "추가", del: "삭제" }[row.kind]}>
      {{ same: " ", add: "+", del: "−" }[row.kind]}
    </b>
    <span>{row.text || " "}</span>
  </div>
);

function Revisions({
  page,
  titles,
  canEdit,
  close,
  done,
}: {
  page: WikiPage;
  titles: Set<string>;
  canEdit: boolean;
  close: () => void;
  done: (page: WikiPage) => void;
}) {
  const [rows, set] = useState<Revision[]>(),
    [version, pick] = useState(page.version),
    [tab, turn] = useState("diff"),
    [busy, work] = useState(false),
    [err, warn] = useState("");
  const { ask, dialog } = useConfirm();
  useEffect(() => {
    let stale = false;
    request("wiki/pages/" + page.id + "/revisions")
      .then((list: Revision[]) => {
        if (stale) return;
        set(list);
        pick((v) =>
          v === page.version ? (list[1] || list[0])?.version || v : v,
        );
      })
      .catch((e) => {
        if (!stale) warn(message(e));
      });
    return () => {
      stale = true;
    };
  }, [page.id, page.version]);
  const chosen = rows?.find((r) => r.version === version);
  const noop = useCallback(() => {}, []);
  async function apply(r: Revision, allow: boolean) {
    work(true);
    warn("");
    try {
      done(
        await request(
          "wiki/pages/" + page.id + "/revisions/" + r.version + "/restore",
          "POST",
          allow ? { allow_missing_images: true } : {},
        ),
      );
    } catch (e) {
      work(false);
      if (!allow && e instanceof Failure && e.data?.missing_file_ids)
        return ask({
          title: "삭제된 파일이 있습니다",
          detail: e.message + " 그 자리를 안내 글자로 바꿔 복원할까요?",
          accept: "바꿔서 복원",
          action: () => void apply(r, true),
        });
      warn(message(e));
    }
  }
  function restore(r: Revision) {
    ask({
      title: "v" + r.version + " 복원",
      detail:
        "제목, 본문, 태그를 v" +
        r.version +
        " 내용으로 되돌려 새 버전으로 저장합니다. 현재 내용은 이력에 남고 첨부는 바뀌지 않습니다.",
      accept: "복원",
      safe: true,
      action: () => void apply(r, false),
    });
  }
  return (
    <Modal label="버전 이력" className="wikiHistory" close={close}>
      <div className="wikiBarLite">
        <strong>버전 이력</strong>
        <Segments
          label="보기 방식"
          choices={{ diff: "현재 본문과 비교", view: "미리보기" }}
          value={tab}
          onChange={turn}
        />
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div className="wikiVersions">
        <div className="wikiScroll">
          <div className="stretchBody">
            {!rows && !err && <p className="wikiEmpty">불러오는 중</p>}
            {rows?.map((r) => (
              <button
                key={r.id}
                aria-pressed={version === r.version}
                onClick={() => pick(r.version)}
              >
                <b>
                  v{r.version}
                  {r.version === page.version && " · 현재"}
                </b>
                <small>
                  {r.editor_name} · {when(r.created_at)}
                </small>
                {r.summary && <span>{r.summary}</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="wikiScroll" key={version + tab}>
          <div className="stretchBody">
            {chosen && (
              <>
                <h2>
                  {chosen.title}
                  {chosen.title !== page.title && (
                    <small>현재 제목: {page.title}</small>
                  )}
                </h2>
                {chosen.tags.length > 0 && (
                  <small>{chosen.tags.map((t) => "#" + t).join(" ")}</small>
                )}
                {tab === "diff" ? (
                  <Diff before={chosen.content} after={page.content} />
                ) : (
                  <WikiText
                    text={chosen.content}
                    format={chosen.content_format}
                    files={page.files}
                    page={page.id}
                    titles={titles}
                    open={noop}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="wikiFoot">
        <small>
          {tab === "diff" && chosen
            ? "− 는 v" +
              chosen.version +
              "에만, + 는 현재 본문에만 있는 줄입니다."
            : "최근 100개 버전을 표시합니다."}
        </small>
        {canEdit && chosen && chosen.version !== page.version && (
          <button
            className="solid"
            disabled={busy}
            onClick={() => restore(chosen)}
          >
            <Undo2 />
            {busy ? "복원 중…" : "v" + chosen.version + " 복원"}
          </button>
        )}
      </div>
      {dialog}
    </Modal>
  );
}

function Share({
  page,
  close,
  done,
}: {
  page: WikiPage;
  close: () => void;
  done: (name: string) => void;
}) {
  const [rows, set] = useState<Channel[]>([]),
    [query, search] = useState(""),
    [chosen, pick] = useState(""),
    [busy, work] = useState(false),
    [err, warn] = useState("");
  useEffect(() => {
    let stale = false;
    request("channels")
      .then((list: Channel[]) => {
        if (!stale) set(list.filter((c) => c.joined_seq !== null));
      })
      .catch((e) => {
        if (!stale) warn(message(e));
      });
    return () => {
      stale = true;
    };
  }, []);
  const key = normal(query).toLowerCase();
  const target = rows.find((c) => c.id === chosen);
  const matching = rows.filter((c) =>
    c.name.normalize().toLowerCase().includes(key),
  );
  async function send() {
    if (!target || busy) return;
    work(true);
    warn("");
    try {
      await request("wiki/pages/" + page.id + "/share", "POST", {
        channel_id: target.id,
      });
      done(target.name);
    } catch (e) {
      warn(message(e));
      work(false);
    }
  }
  return (
    <Modal label="채팅 공유" className="panel wikiPicker" close={close}>
      <header>
        <strong>채팅 공유</strong>
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </header>
      <p>‘{page.title}’의 제목과 요약을 대화에 보냅니다.</p>
      <input
        aria-label="대화 찾기"
        placeholder="채널 · 사용자 이름으로 찾기"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="wikiTargets">
        {matching.map((c) => (
          <button
            key={c.id}
            className="choice"
            aria-pressed={chosen === c.id}
            onClick={() => pick(c.id)}
          >
            {c.type === "D" ? (
              <UserRound aria-hidden="true" />
            ) : c.type === "P" ? (
              <LockKeyhole aria-hidden="true" />
            ) : (
              <Hash aria-hidden="true" />
            )}
            {c.name}
          </button>
        ))}
        {!rows.length ? (
          <p>참여 중인 대화가 없습니다.</p>
        ) : (
          !matching.length && <p>찾는 대화가 없습니다.</p>
        )}
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div className="wikiFoot">
        <button data-dismiss>취소</button>
        <button
          className="solid"
          disabled={!target || busy}
          onClick={() => void send()}
        >
          {busy ? "공유 중…" : "공유"}
        </button>
      </div>
    </Modal>
  );
}
