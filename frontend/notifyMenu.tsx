import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AtSign, Bell, BellOff, Check, ChevronRight } from "lucide-react";
import { effectiveNotify } from "./phase4";
import { pref } from "./settings";
import { roomLevel, type Channel, type NotifyLevel } from "./transport";

const names: Record<NotifyLevel, string> = {
  all: "켜기",
  off: "끄기",
  direct: "DM 및 @멘션만",
};
const order: NotifyLevel[] = ["all", "off", "direct"];

// The room's own state beside its name. "all" is the default and shows nothing.
export function NotifyIcon({ channel }: { channel?: Channel }) {
  const level = roomLevel(channel);
  if (level === "off") return <BellOff aria-label="알림 꺼짐" />;
  if (level === "direct")
    return (
      <AtSign aria-label="DM 및 @멘션만 알림">
        <title>알림: DM 및 @멘션만</title>
      </AtSign>
    );
  return null;
}

// One entry of a context menu. Its choices open beside the menu, as a popover,
// so the menu's own scrolling never clips them.
export function NotifySetting({
  channel,
  direct,
  pick,
}: {
  channel?: Channel;
  direct: boolean;
  pick: (level: NotifyLevel) => void;
}) {
  const [open, show] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null),
    box = useRef<HTMLDivElement>(null),
    enter = useRef(false),
    timer = useRef(0);
  const level = roomLevel(channel),
    scope = pref("scope") as NotifyLevel;
  // A direct chat counts as "direct" already, so only "off" limits it.
  const limited =
    scope === "off" || (!direct && effectiveNotify(scope, level) !== level);

  function reveal(focus: boolean) {
    clearTimeout(timer.current);
    if (focus && open) focusChoice();
    else enter.current = focus;
    show(true);
  }
  function hide() {
    clearTimeout(timer.current);
    if (box.current?.contains(document.activeElement)) trigger.current?.focus();
    show(false);
  }
  function choices() {
    return [...box.current!.querySelectorAll<HTMLElement>("button")];
  }
  function focusChoice() {
    box.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true });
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
    const at = Math.max(5, Math.min(top, innerHeight - el.offsetHeight - 5));
    el.style.top = at + "px";
    // Open from the entry that revealed it: its near edge, its own height.
    const side = parseFloat(el.style.left) < menu.offsetLeft ? "100% " : "0 ";
    el.style.transformOrigin =
      side +
      Math.round(
        Math.min(
          Math.max(top - at + trigger.current!.offsetHeight / 2 + 4, 0),
          el.offsetHeight,
        ),
      ) +
      "px";
    if (enter.current) focusChoice();
  }, [open]);

  return (
    <div
      onBlur={(e) => {
        // Keyboard focus leaving the entry and its choices closes them.
        const to = e.relatedTarget;
        if (open && !(to instanceof Node && e.currentTarget.contains(to))) {
          clearTimeout(timer.current);
          show(false);
        }
      }}
      onMouseEnter={() => reveal(false)}
      onMouseLeave={() => {
        // Time to cross a neighbouring entry on the way to the choices.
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
        {level === "off" ? (
          <BellOff />
        ) : level === "direct" ? (
          <AtSign />
        ) : (
          <Bell />
        )}
        알림 설정
        <ChevronRight className="more" />
      </button>
      {open && (
        <div
          ref={box}
          popover="manual"
          role="menu"
          aria-label="알림 설정"
          className="subMenu"
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "ArrowLeft") {
              // Only this level closes; the menu behind it stays.
              e.preventDefault();
              e.stopPropagation();
              hide();
              return;
            }
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (!step) return;
            e.preventDefault();
            const all = choices(),
              at = all.indexOf(document.activeElement as HTMLElement);
            all[(at + step + all.length) % all.length].focus();
          }}
        >
          {order.map((v) => (
            <button
              key={v}
              role="menuitemradio"
              aria-checked={v === level}
              onClick={() => pick(v)}
            >
              <Check aria-hidden="true" />
              {names[v]}
            </button>
          ))}
          {limited && <small>전역 설정({names[scope]})이 우선 적용 중</small>}
        </div>
      )}
    </div>
  );
}
