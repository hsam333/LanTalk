import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileStack,
  FolderInput,
  Lock,
  Plus,
  Star,
  Trash2,
  X,
  Printer,
} from "lucide-react";
import { Combo } from "./combo";
import { motionEnabled } from "./motion";
import { Modal } from "./ui";
import { normal } from "./wikiText";
import { DocIcon } from "./wikiParts";
import type { WikiSummary } from "./wiki";
import { exportFormats, type ExportFormat } from "./wikiExport";

const collate = (a: WikiSummary, b: WikiSummary) =>
  a.sort_order - b.sort_order ||
  a.title.localeCompare(b.title, "ko", { numeric: true });
function readFolds(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem("wikiFolded") || "[]"));
  } catch {
    return new Set();
  }
}
type Held = {
  rows: { el: HTMLElement; id: string; top: number; height: number }[];
  from: number;
  to: number;
  gap: number;
  parent: string;
  level: HTMLElement;
  pointer: number;
  y: number;
  start: number;
  scroll: number;
  settling?: boolean;
};

export function Tree({
  pages: incoming,
  selected,
  trail,
  open,
  add,
  menu,
  save,
}: {
  pages: WikiSummary[];
  selected: string;
  trail: WikiSummary[];
  open: (id: string) => void;
  add: (parent: string) => void;
  menu: (page: WikiSummary, x: number, y: number) => void;
  save: (levels: [string, string[]][]) => Promise<void>;
}) {
  const [folded, fold] = useState(readFolds);
  const [order, arrange] = useState<Record<string, string[]>>(),
    [busy, wait] = useState(false);
  const box = useRef<HTMLDivElement>(null),
    held = useRef<Held | undefined>(undefined),
    frame = useRef(0),
    timer = useRef(0);
  // Rows measured for a drag must stay put until it ends.
  const steady = useRef(incoming);
  if (!held.current) steady.current = incoming;
  const pages = steady.current;
  function put(next: Set<string>) {
    fold(next);
    try {
      localStorage.setItem("wikiFolded", JSON.stringify([...next].slice(-500)));
    } catch {}
  }
  // Reveal the current document even when one of its parents was folded.
  const route = trail.map((p) => p.id).join();
  useEffect(() => {
    if (!route.split(",").some((id) => folded.has(id))) return;
    const next = new Set(folded);
    route.split(",").forEach((id) => next.delete(id));
    put(next);
  }, [route, selected]);
  useLayoutEffect(() => {
    box.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  // Children of a trashed parent are shown at the end of the top level. They
  // belong to another level on the server, so they cannot be sorted there.
  const { base, orphans } = useMemo(() => {
    const ids = new Set(pages.map((p) => p.id)),
      base = new Map<string, WikiSummary[]>(),
      orphans: WikiSummary[] = [];
    for (const p of pages) {
      if (p.parent_id && !ids.has(p.parent_id)) orphans.push(p);
      else base.set(p.parent_id, [...(base.get(p.parent_id) || []), p]);
    }
    for (const rows of base.values()) rows.sort(collate);
    return { base, orphans: orphans.sort(collate) };
  }, [pages]);
  function level(parent: string) {
    const rows = base.get(parent) || [],
      ids = order?.[parent];
    if (!ids) return rows;
    const at = new Map(ids.map((id, i) => [id, i]));
    return [...rows].sort(
      (a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9),
    );
  }
  function move(parent: string, from: number, to: number) {
    const ids = level(parent).map((p) => p.id);
    if (to < 0 || to >= ids.length || from === to) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    arrange((v) => v && { ...v, [parent]: ids });
  }

  function clear() {
    cancelAnimationFrame(frame.current);
    clearTimeout(timer.current);
    const now = held.current;
    held.current = undefined;
    delete box.current?.dataset.drag;
    if (!now) return;
    delete now.level.dataset.active;
    for (const r of now.rows) {
      delete r.el.dataset.held;
      r.el.style.transform = "";
    }
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) clear();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      clear();
    };
  }, []);
  function grab(e: React.PointerEvent<HTMLElement>, parent: string) {
    if (e.button !== 0 || held.current || busy) return;
    e.preventDefault();
    const grip = e.currentTarget,
      level = grip.closest<HTMLElement>(".wikiLevel")!,
      group = grip.closest<HTMLElement>(".wikiGroup")!;
    grip.focus({ preventScroll: true });
    grip.setPointerCapture(e.pointerId);
    const rows = Array.from(
      level.children as HTMLCollectionOf<HTMLElement>,
    ).map((el) => ({
      el,
      id: el.dataset.id!,
      top: el.offsetTop,
      height: el.offsetHeight,
    }));
    const from = rows.findIndex((r) => r.el === group);
    held.current = {
      rows,
      from,
      to: from,
      gap: rows[1].top - rows[0].top - rows[0].height,
      parent,
      level,
      pointer: e.pointerId,
      y: e.clientY,
      start: e.clientY,
      scroll: box.current!.scrollTop,
    };
    box.current!.dataset.drag = "yes";
    level.dataset.active = "yes";
    group.dataset.held = "yes";
  }
  function place() {
    const now = held.current,
      view = box.current;
    if (!now || !view) return;
    const { rows, from } = now,
      own = rows[from],
      last = rows.at(-1)!;
    const travel = now.y - now.start + view.scrollTop - now.scroll;
    const dy = Math.max(
      rows[0].top - own.top,
      Math.min(last.top + last.height - own.top - own.height, travel),
    );
    // A neighbour gives way once the leading edge passes its middle.
    const upper = own.top + dy,
      lower = upper + own.height;
    let to = from;
    while (to > 0 && upper < rows[to - 1].top + rows[to - 1].height / 2) to--;
    while (
      to < rows.length - 1 &&
      lower > rows[to + 1].top + rows[to + 1].height / 2
    )
      to++;
    now.to = to;
    const shift = own.height + now.gap;
    rows.forEach((r, i) => {
      const y =
        i === from
          ? dy
          : i >= to && i < from
            ? shift
            : i <= to && i > from
              ? -shift
              : 0;
      r.el.style.transform = y ? "translateY(" + y + "px)" : "";
    });
  }
  // Scroll only while the pointer rests near an edge of the tree.
  function edge() {
    cancelAnimationFrame(frame.current);
    const now = held.current,
      view = box.current;
    if (!now || now.settling || !view) return;
    const r = view.getBoundingClientRect();
    const speed = now.y < r.top + 26 ? -5 : now.y > r.bottom - 26 ? 5 : 0;
    const before = view.scrollTop;
    if (speed) view.scrollTop += speed;
    if (view.scrollTop === before) return;
    place();
    frame.current = requestAnimationFrame(edge);
  }
  function drag(e: React.PointerEvent) {
    const now = held.current;
    if (!now || now.settling || now.pointer !== e.pointerId) return;
    now.y = e.clientY;
    place();
    edge();
  }
  function release(commit: boolean) {
    const now = held.current;
    if (!now || now.settling) return;
    now.settling = true;
    cancelAnimationFrame(frame.current);
    const { rows, from, parent } = now,
      own = rows[from],
      to = commit ? now.to : from;
    const finish = () => {
      clear();
      if (to !== from) flushSync(() => move(parent, from, to));
      else arrange((v) => v && { ...v });
    };
    if (!commit)
      rows.forEach((r) => {
        r.el.style.transform = "";
      });
    if (!motionEnabled()) return finish();
    own.el.dataset.held = "drop";
    const y =
      to > from
        ? rows[to].top + rows[to].height - own.top - own.height
        : rows[to].top - own.top;
    own.el.style.transform = "translateY(" + y + "px)";
    timer.current = window.setTimeout(finish, 180);
  }
  async function complete() {
    if (!order || busy) return;
    const changed = Object.keys(order)
      .map((parent): [string, string[]] => [
        parent,
        level(parent).map((p) => p.id),
      ])
      .filter(
        ([parent, ids]) =>
          ids.join() !== (base.get(parent) || []).map((p) => p.id).join(),
      );
    wait(true);
    try {
      if (changed.length) await save(changed);
      arrange(undefined);
    } catch {
      // The caller reports it. Keep the arrangement so it can be retried.
    } finally {
      wait(false);
    }
  }

  function row(
    p: WikiSummary,
    parent: string,
    at: number,
    count: number,
    depth: number,
  ) {
    const nested = base.has(p.id),
      shut = folded.has(p.id);
    return (
      <div className="wikiGroup" key={p.id} data-id={p.id}>
        <div
          className="wikiNode"
          style={{ paddingLeft: Math.min(depth, 8) * 12 }}
          onContextMenu={(e) => {
            e.preventDefault();
            if (!order) menu(p, e.clientX, e.clientY);
          }}
        >
          {nested ? (
            <button
              className="wikiFold"
              aria-label={p.title + (shut ? " 펼치기" : " 접기")}
              aria-expanded={!shut}
              onClick={() => {
                const next = new Set(folded);
                if (!next.delete(p.id)) next.add(p.id);
                put(next);
              }}
            >
              {shut ? <ChevronRight /> : <ChevronDown />}
            </button>
          ) : (
            <i />
          )}
          <button
            className="wikiOpen"
            title={p.title}
            aria-current={selected === p.id ? "page" : undefined}
            onClick={() => {
              if (!order) open(p.id);
            }}
          >
            <DocIcon id={p.icon} />
            <span>{p.title}</span>
            {p.is_locked && <Lock aria-label="잠긴 문서" />}
          </button>
          {order ? (
            count > 1 && (
              <button
                className="wikiGrip"
                title="끌어서 순서 변경 · 위아래 화살표 키"
                aria-label={p.title + " 순서 변경"}
                disabled={busy}
                onPointerDown={(e) => grab(e, parent)}
                onPointerMove={drag}
                onPointerUp={() => release(true)}
                onPointerCancel={() => release(false)}
                onLostPointerCapture={() => release(false)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && held.current) {
                    e.preventDefault();
                    e.stopPropagation();
                    release(false);
                  }
                  if (
                    !held.current &&
                    (e.key === "ArrowUp" || e.key === "ArrowDown")
                  ) {
                    e.preventDefault();
                    move(parent, at, at + (e.key === "ArrowUp" ? -1 : 1));
                  }
                }}
              >
                ≡
              </button>
            )
          ) : (
            <button
              className="wikiAdd"
              title="하위 문서 추가"
              aria-label={p.title + "에 하위 문서 추가"}
              onClick={() => add(p.id)}
            >
              <Plus />
            </button>
          )}
        </div>
        {nested && !shut && rows(p.id, depth + 1)}
      </div>
    );
  }
  function rows(parent: string, depth: number): React.ReactNode {
    const list = level(parent);
    return (
      <div className="wikiLevel">
        {list.map((p, i) => row(p, parent, i, list.length, depth))}
      </div>
    );
  }
  return (
    <div className="wikiTree" data-sorting={order ? "yes" : undefined}>
      <div className="wikiTreeHead">
        <span>{order ? "≡를 끌어 순서 변경" : "문서"}</span>
        {order ? (
          <>
            <button disabled={busy} onClick={() => arrange(undefined)}>
              취소
            </button>
            <button
              className="solid"
              disabled={busy}
              onClick={() => void complete()}
            >
              {busy ? "저장 중…" : "완료"}
            </button>
          </>
        ) : (
          pages.length > 1 && (
            <button onClick={() => arrange({})}>≡ 순서 변경</button>
          )
        )}
      </div>
      <div className="wikiScroll wikiNodes" ref={box}>
        <div className="stretchBody">
          {rows("", 0)}
          {orphans.length > 0 && (
            <div className="wikiLevel">
              {orphans.map((p) => row(p, p.parent_id, 0, 1, 0))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export type MenuTarget = {
  page: WikiSummary;
  x: number;
  y: number;
  reading?: boolean;
};
export function TreeMenu({
  target: { page: p, x, y, reading },
  locked,
  owner,
  close,
  act,
  children,
  download,
}: {
  target: MenuTarget;
  // Pages below this one; a tree entry with any downloads the whole subtree.
  children: number;
  download: (page: WikiSummary, format: ExportFormat, tree: boolean) => void;
  locked: boolean;
  owner: boolean;
  close: () => void;
  act: (
    kind:
      | "add"
      | "move"
      | "copy"
      | "star"
      | "template"
      | "trash"
      | "icon"
      | "print",
    page: WikiSummary,
  ) => void;
}) {
  const run = (kind: Parameters<typeof act>[0]) => () => {
    close();
    act(kind, p);
  };
  return (
    <Modal
      label={p.title + " 메뉴"}
      className="contextMenu"
      close={close}
      style={{
        left: Math.max(5, Math.min(x, innerWidth - 200)),
        top: Math.max(5, Math.min(y, innerHeight - 310)),
      }}
    >
      <button data-focus onClick={run("add")}>
        <Plus />
        하위 문서 추가
      </button>
      <button
        disabled={locked}
        title={locked ? "작성자와 관리자만 옮길 수 있습니다." : undefined}
        onClick={run("move")}
      >
        <FolderInput />
        다른 위치로 이동
      </button>
      <button
        disabled={locked}
        title={locked ? "작성자와 관리자만 바꿀 수 있습니다." : undefined}
        onClick={run("icon")}
      >
        <DocIcon id={p.icon} />
        아이콘 변경
      </button>
      <button onClick={run("copy")}>
        <Copy />
        복사하여 붙여넣기
      </button>
      <Downloads
        children={reading ? 0 : children}
        pick={(format) => {
          close();
          download(p, format, !reading && children > 0);
        }}
      />
      {reading && (
        <>
          <button onClick={run("template")}>
            <FileStack />
            템플릿으로 저장
          </button>
          <button onClick={run("print")}>
            <Printer />
            인쇄 / PDF
          </button>
        </>
      )}
      <button onClick={run("star")}>
        <Star />
        {p.starred ? "즐겨찾기 해제" : "즐겨찾기"}
      </button>
      {owner && (
        <button className="danger" onClick={run("trash")}>
          <Trash2 />
          휴지통 이동
        </button>
      )}
    </Modal>
  );
}

// The formats open beside the menu, the same way notification levels do.
function Downloads({
  children,
  pick,
}: {
  children: number;
  pick: (format: ExportFormat) => void;
}) {
  const [open, show] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null),
    box = useRef<HTMLDivElement>(null),
    enter = useRef(false),
    timer = useRef(0);
  const choices = () => [...box.current!.querySelectorAll("button")];
  function reveal(focus: boolean) {
    clearTimeout(timer.current);
    if (focus && open) choices()[0].focus({ preventScroll: true });
    else enter.current = focus;
    show(true);
  }
  function hide() {
    clearTimeout(timer.current);
    if (box.current?.contains(document.activeElement)) trigger.current?.focus();
    show(false);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const el = box.current,
      menu = el?.closest("dialog");
    if (!open || !el || !menu) return;
    el.showPopover();
    // Offsets, unlike client rects, ignore the menu's opening animation.
    const right = menu.offsetLeft + menu.offsetWidth - 3,
      left = menu.offsetLeft - el.offsetWidth + 3,
      top = menu.offsetTop + trigger.current!.offsetTop - menu.scrollTop - 4;
    el.style.left =
      Math.max(5, right + el.offsetWidth + 5 > innerWidth ? left : right) +
      "px";
    el.style.top =
      Math.max(5, Math.min(top, innerHeight - el.offsetHeight - 5)) + "px";
    if (enter.current) choices()[0].focus({ preventScroll: true });
  }, [open]);
  return (
    <div
      onMouseEnter={() => reveal(false)}
      onMouseLeave={() => {
        timer.current = window.setTimeout(hide, 250);
      }}
    >
      <button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => reveal(e.detail === 0)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight") return;
          e.preventDefault();
          reveal(true);
        }}
      >
        <Download />
        다운로드
        <ChevronRight className="more" />
      </button>
      {open && (
        <div
          ref={box}
          popover="manual"
          role="menu"
          aria-label="다운로드"
          className="subMenu"
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "ArrowLeft") {
              e.preventDefault();
              e.stopPropagation();
              hide();
              return;
            }
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (!step) return;
            e.preventDefault();
            const all = choices(),
              at = all.indexOf(document.activeElement as HTMLButtonElement);
            all[(at + step + all.length) % all.length].focus();
          }}
        >
          {exportFormats.map(([format, label]) => (
            <button key={format} role="menuitem" onClick={() => pick(format)}>
              {label}
            </button>
          ))}
          {children > 0 && (
            <small>하위 문서 {children}개 포함 · 폴더 구조 ZIP</small>
          )}
        </div>
      )}
    </div>
  );
}

export function descendants(pages: WikiSummary[], id: string) {
  const out = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of pages)
      if (out.has(p.parent_id) && !out.has(p.id)) {
        out.add(p.id);
        grew = true;
      }
  }
  return out;
}
// Move and copy share one destination dialog.
export function Relocate({
  kind,
  page,
  pages,
  path,
  close,
  submit,
}: {
  kind: "move" | "copy";
  page: WikiSummary;
  pages: WikiSummary[];
  path: (id: string) => string;
  close: () => void;
  submit: (body: object) => Promise<void>;
}) {
  const own = useMemo(() => descendants(pages, page.id), [pages, page.id]);
  const nested = own.size - 1,
    copying = kind === "copy";
  const start = pages.some((p) => p.id === page.parent_id)
    ? page.parent_id
    : "";
  const [parent_id, choose] = useState(start),
    [title, name] = useState(() =>
      copying
        ? Array.from(page.title).slice(0, 192).join("") + " (복사본)"
        : page.title,
    ),
    [files, withFiles] = useState(true),
    [children, withChildren] = useState(false),
    [busy, wait] = useState(false),
    [err, warn] = useState("");
  const items = useMemo(
    () => [
      { id: "", name: "최상위" },
      ...pages
        .filter((p) => copying || !own.has(p.id))
        .map((p) => ({ id: p.id, name: p.title, hint: path(p.parent_id) })),
    ],
    [pages, own],
  );
  const label = copying ? "복사하여 붙여넣기" : "다른 위치로 이동";
  const same = !copying && parent_id === page.parent_id;
  async function send() {
    if (busy) return;
    if (copying && !normal(title)) return warn("제목을 입력하세요.");
    if (!items.some((i) => i.id === parent_id))
      return warn("대상 위치를 다시 선택하세요.");
    wait(true);
    warn("");
    try {
      await submit(
        copying
          ? {
              parent_id,
              title: normal(title),
              copy_files: files,
              copy_children: children && nested > 0,
            }
          : { parent_id },
      );
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
      wait(false);
    }
  }
  return (
    <Modal label={label} className="panel wikiPicker" close={close}>
      <header>
        <strong>{label}</strong>
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </header>
      <p>
        ‘{page.title}’
        {!copying &&
          nested > 0 &&
          " 문서와 하위 문서 " + nested + "개를 옮깁니다."}
      </p>
      <Combo
        label="대상 위치"
        items={items}
        value={parent_id}
        onChange={choose}
        disabled={busy}
        empty="찾는 문서가 없습니다."
      />
      {copying && (
        <>
          <label>
            새 제목
            <input
              name="copy_title"
              maxLength={200}
              value={title}
              onChange={(e) => name(e.target.value)}
            />
          </label>
          <label className="remember">
            <input
              type="checkbox"
              checked={files}
              onChange={(e) => withFiles(e.target.checked)}
            />
            첨부파일 독립 복사
          </label>
          {nested > 0 && (
            <label className="remember">
              <input
                type="checkbox"
                checked={children}
                onChange={(e) => withChildren(e.target.checked)}
              />
              하위 문서 {nested}개 함께 복사
            </label>
          )}
          {children && nested > 99 && (
            <small>한 번에 최대 100개 문서까지 복사할 수 있습니다.</small>
          )}
        </>
      )}
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div className="wikiFoot">
        <button data-dismiss>취소</button>
        <button
          className="solid"
          disabled={busy || same}
          onClick={() => void send()}
        >
          {busy ? "처리 중…" : copying ? "붙여넣기" : "이동"}
        </button>
      </div>
    </Modal>
  );
}
