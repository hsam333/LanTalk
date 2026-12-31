import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChevronDown } from "lucide-react";
import "./combo.css";

export type Option = {
  id: string;
  name: string;
  hint?: string;
  tint?: string;
  find?: string;
};
const plain = (s: string) => s.trim().normalize("NFC").toLowerCase();

// Searchable select. The list lives in the top layer, so a scrolling dialog
// cannot clip it, while its wheel events still belong to that dialog.
export function Combo({
  label,
  items,
  value,
  onChange,
  disabled,
  empty = "찾는 항목이 없습니다.",
}: {
  label: string;
  items: Option[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  empty?: string;
}) {
  const id = useId();
  const [open, show] = useState(false),
    [query, search] = useState<string>(),
    [index, focus] = useState(0);
  const box = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null);
  const chosen = items.find((i) => i.id === value);
  const key = plain(query || "");
  const found = key
    ? items.filter((i) =>
        plain([i.name, i.hint, i.find].join(" ")).includes(key),
      )
    : items;
  const at = Math.min(index, found.length - 1);
  function expand() {
    if (disabled || open) return;
    focus(Math.max(0, items.indexOf(chosen!)));
    show(true);
  }
  function close() {
    show(false);
    search(undefined);
  }
  function pick(option?: Option) {
    if (!option) return;
    close();
    onChange(option.id);
  }
  useLayoutEffect(() => {
    const el = list.current,
      field = box.current;
    if (!open || !el || !field) return;
    el.showPopover?.();
    function place() {
      const r = field!.getBoundingClientRect();
      // Scrolled out of sight, in the window or in the dialog around it.
      const view = field!.closest("dialog")?.getBoundingClientRect();
      if (
        r.bottom <= Math.max(0, view?.top ?? 0) ||
        r.top >= Math.min(innerHeight, view?.bottom ?? innerHeight)
      )
        return close();
      const below = innerHeight - r.bottom - 10,
        above = r.top - 10;
      const up = below < 170 && above > below;
      const height = Math.min(260, Math.max(90, up ? above : below));
      el!.style.width = r.width + "px";
      el!.style.left = r.left + "px";
      el!.style.maxHeight = height + "px";
      el!.style.top = up ? "auto" : r.bottom + 4 + "px";
      el!.style.bottom = up ? innerHeight - r.top + 4 + "px" : "auto";
    }
    function scrolled(e: Event) {
      if (e.target !== el) place();
    }
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", scrolled, true);
      if (el.isConnected) el.hidePopover?.();
    };
  }, [open]);
  useEffect(() => {
    if (open)
      list.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [open, at, key]);
  return (
    <div className="combo">
      <span id={id + "l"}>{label}</span>
      <div ref={box}>
        {chosen?.tint && query === undefined && (
          <i style={{ background: chosen.tint }} />
        )}
        <input
          ref={input}
          role="combobox"
          aria-labelledby={id + "l"}
          aria-expanded={open}
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={open && at >= 0 ? id + "-" + at : undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          data-tint={(chosen?.tint && query === undefined) || undefined}
          placeholder={chosen?.name || "검색"}
          value={query ?? chosen?.name ?? ""}
          onFocus={(e) => e.target.select()}
          // Clicking into the words being typed only moves the caret.
          onMouseDown={() => {
            if (!open) expand();
            else if (query === undefined) close();
          }}
          onBlur={close}
          onChange={(e) => {
            search(e.target.value);
            focus(0);
            show(true);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) expand();
              else if (found.length)
                focus(
                  (at + (e.key === "ArrowDown" ? 1 : -1) + found.length) %
                    found.length,
                );
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (open) pick(found[at]);
              else expand();
            } else if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        />
        <ChevronDown aria-hidden="true" />
        {open && (
          <div
            ref={list}
            id={id}
            role="listbox"
            aria-labelledby={id + "l"}
            popover="manual"
            className="comboList"
            onMouseDown={(e) => e.preventDefault()}
          >
            {found.map((i, n) => (
              <div
                key={i.id}
                id={id + "-" + n}
                role="option"
                aria-selected={n === at}
                data-chosen={i.id === value || undefined}
                onMouseMove={() => n !== at && focus(n)}
                onClick={() => pick(i)}
              >
                {i.tint && <i style={{ background: i.tint }} />}
                <span>
                  {i.name}
                  {i.hint && <small>{i.hint}</small>}
                </span>
              </div>
            ))}
            {!found.length && <p>{empty}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
