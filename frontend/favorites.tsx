import React, { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Modal, menuPoint } from "./ui";
import { request, type Channel, type Profile } from "./transport";

export type RowDrag = {
  "data-fav": string;
  "data-drop"?: "before" | "after";
  "data-dragging"?: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: () => void;
  // True when the click only ended a drag.
  onClick: (e: React.MouseEvent) => boolean;
};

type Shown = { users: boolean; channels: boolean };
const KEY = "lm:fav:filter";
function stored(): Shown {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { users: v.users !== false, channels: v.channels !== false };
  } catch {
    return { users: true, channels: true };
  }
}

// Shortcuts to rooms and people, in one order of the user's own. They stay in
// their usual places below as well.
export function Favorites({
  channels,
  users,
  fold,
  toggle,
  row,
  refresh,
  report,
}: {
  channels: Channel[];
  users: Map<string, Profile>;
  fold: boolean;
  toggle: () => void;
  row: (c?: Channel, p?: Profile, drag?: RowDrag) => React.ReactNode;
  refresh: () => void;
  report: (e: unknown) => void;
}) {
  const [shown, choose] = useState(stored);
  const [menu, open] = useState<{ x: number; y: number }>();
  const [fresh, reveal] = useState(false);
  // The order just dropped, until the server's list says the same.
  const [moved, move] = useState<string[]>();
  const [drag, set] = useState<{ id: string; over: string; after: boolean }>();
  const press = useRef<{ id: string; y: number; moving: boolean } | undefined>(
    undefined,
  );
  const swallow = useRef(false);
  const list = useRef<HTMLDivElement>(null);

  const saved = channels
    .filter((c) => c.joined_seq !== null && c.is_favorite)
    .sort(
      (a, b) =>
        (a.favorite_order || 0) - (b.favorite_order || 0) ||
        a.id.localeCompare(b.id),
    );
  const order = saved.map((c) => c.id).join();
  const all =
    moved && moved.length === saved.length
      ? [...saved].sort((a, b) => moved.indexOf(a.id) - moved.indexOf(b.id))
      : saved;
  useEffect(() => {
    if (!moved) return;
    const ids = order.split(",");
    if (order === moved.join() || ids.length !== moved.length) move(undefined);
  }, [order, moved]);
  const visible = all.filter((c) =>
    c.peer_id ? shown.users && users.has(c.peer_id) : shown.channels,
  );
  if (!all.length) return null;

  function show(next: Shown) {
    choose(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* this window keeps the choice */
    }
  }
  function cancel() {
    press.current = undefined;
    set(undefined);
  }
  function target(y: number) {
    const rows = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-fav]") || []),
    ];
    for (const el of rows) {
      const box = el.getBoundingClientRect();
      if (y < box.bottom)
        return { over: el.dataset.fav!, after: y > box.top + box.height / 2 };
    }
    const last = rows.at(-1);
    return last && { over: last.dataset.fav!, after: true };
  }
  // Rows hidden by the filter keep their places; the shown ones trade theirs.
  async function drop(id: string, over: string, after: boolean) {
    if (id === over) return;
    const seen = visible.map((c) => c.id).filter((v) => v !== id);
    seen.splice(seen.indexOf(over) + Number(after), 0, id);
    const here = new Set(seen);
    let next = 0;
    const ids = all.map((c) => (here.has(c.id) ? seen[next++] : c.id));
    if (ids.join() === all.map((c) => c.id).join()) return;
    move(ids);
    try {
      await request("channels/favorites/reorder", "POST", {
        ordered_ids: ids,
      });
    } catch (e) {
      move(undefined);
      report(e);
    } finally {
      refresh();
    }
  }
  const handlers = (id: string): RowDrag => ({
    "data-fav": id,
    "data-drop":
      drag && drag.over === id && drag.id !== id
        ? drag.after
          ? "after"
          : "before"
        : undefined,
    "data-dragging": drag?.id === id || undefined,
    onPointerDown(e) {
      swallow.current = false;
      if (e.button === 0) press.current = { id, y: e.clientY, moving: false };
    },
    onPointerMove(e) {
      const p = press.current;
      if (!p || p.id !== id) return;
      if (!(e.buttons & 1)) return cancel();
      if (!p.moving) {
        if (Math.abs(e.clientY - p.y) < 5) return;
        p.moving = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      const to = target(e.clientY);
      if (to) set({ id, ...to });
    },
    onPointerUp(e) {
      const p = press.current;
      cancel();
      if (!p?.moving) return;
      swallow.current = true;
      const to = target(e.clientY);
      if (to) void drop(p.id, to.over, to.after);
    },
    onPointerCancel: cancel,
    onClick() {
      const was = swallow.current;
      swallow.current = false;
      return was;
    },
  });

  return (
    <div
      className="channelGroup favorites"
      ref={list}
      data-reveal={fresh || undefined}
      onAnimationEnd={() => reveal(false)}
    >
      <button
        className="groupHead"
        aria-expanded={!fold}
        title="오른쪽 클릭: 표시할 항목"
        onClick={() => {
          reveal(fold);
          toggle();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.currentTarget.focus();
          open(menuPoint(e));
        }}
      >
        <ChevronDown />
        즐겨찾기 ({visible.length})
      </button>
      {!fold &&
        visible.map((c) =>
          row(c, c.peer_id ? users.get(c.peer_id) : undefined, handlers(c.id)),
        )}
      {!fold && !shown.users && !shown.channels && (
        <p className="favEmpty">표시할 항목이 선택되지 않았습니다.</p>
      )}
      {menu && (
        <Modal
          label="즐겨찾기 표시"
          className="contextMenu favFilter"
          close={() => open(undefined)}
          at={menu}
        >
          <label className="remember">
            <input
              type="checkbox"
              data-focus
              checked={shown.users}
              onChange={(e) => show({ ...shown, users: e.target.checked })}
            />
            사용자
          </label>
          <label className="remember">
            <input
              type="checkbox"
              checked={shown.channels}
              onChange={(e) => show({ ...shown, channels: e.target.checked })}
            />
            채널
          </label>
        </Modal>
      )}
    </div>
  );
}
