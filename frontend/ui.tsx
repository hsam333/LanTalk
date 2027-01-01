import React, { useState, useLayoutEffect, useRef, useEffect } from "react";
import { motionEnabled, trackModal, usePill } from "./motion";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export function Form({
  onSubmit,
  children,
  ...props
}: React.ComponentProps<"form">) {
  const [error, set] = useState<{ target: HTMLElement; message: string }>();
  return (
    <form
      {...props}
      noValidate
      onInput={() => set(undefined)}
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        for (const field of form.querySelectorAll<HTMLInputElement>(
          "input:enabled",
        )) {
          let message = "";
          if (
            field.required &&
            (field.autocomplete.includes("password")
              ? !field.value
              : !field.value.trim())
          )
            message = "필수 항목입니다.";
          else if (field.validity.patternMismatch)
            message =
              field.name === "Code"
                ? "설정 코드 8자리를 확인하세요."
                : "아이디는 영문, 숫자, _, ., - 조합으로 48자까지 입력하세요.";
          else if (field.validity.typeMismatch)
            message =
              field.type === "email"
                ? "이메일 형식을 확인하세요."
                : "서버 주소 형식을 확인하세요.";
          else if (
            field.name === "Confirm" &&
            field.value !== new FormData(form).get("Password")
          )
            message = "비밀번호가 일치하지 않습니다.";
          else if (
            field.minLength > 1 &&
            Array.from(field.value).length < field.minLength
          )
            message = "비밀번호는 4자 이상 입력하세요.";
          if (message) {
            field.focus();
            set({ target: field.closest("label") || form, message });
            return;
          }
        }
        set(undefined);
        onSubmit?.(e);
      }}
    >
      {children}
      {error &&
        createPortal(
          <small className="fieldError" role="alert">
            {error.message}
          </small>,
          error.target,
        )}
    </form>
  );
}

export function Segments({
  label,
  choices,
  value,
  onChange,
  disabled,
  name,
}: {
  label: string;
  choices: Record<string, string>;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  name?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  usePill(row);
  return (
    <fieldset className="segments" disabled={disabled}>
      <legend>{label}</legend>
      {name && <input type="hidden" name={name} value={value} />}
      <div ref={row}>
        {Object.entries(choices).map(([v, text]) => (
          <button
            type="button"
            key={v}
            aria-pressed={value === v}
            onClick={() => onChange(v)}
          >
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

// Arrow keys, Home and End walk a group of role=radio or role=tab buttons, as
// they do in a native group; only the chosen one is a Tab stop.
export function walkChoices(e: React.KeyboardEvent<HTMLElement>, pick = true) {
  const step = (
    { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<
      string,
      number
    >
  )[e.key];
  if (!step && e.key !== "Home" && e.key !== "End") return;
  const all = [
    ...e.currentTarget.querySelectorAll<HTMLElement>(
      ":is([role=radio],[role=tab]):not(:disabled)",
    ),
  ];
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  const to =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? all.length - 1
        : (at + step + all.length) % all.length;
  all[to].focus();
  if (pick) all[to].click();
}

// One choice out of a list too long or too changeable for Segments.
export function RadioChips({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: [string, React.ReactNode][];
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const known = options.some(([id]) => id === value);
  return (
    <div
      className="chipList"
      role="radiogroup"
      aria-label={label}
      onKeyDown={walkChoices}
    >
      {options.map(([id, text], i) => (
        <button
          type="button"
          role="radio"
          key={id}
          aria-checked={value === id}
          tabIndex={(known ? value === id : !i) ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export type Point = { x: number; y: number };
// Where a context menu belongs. Opened from the keyboard it has no pointer
// position, so it goes under what has the focus.
export function menuPoint(e: {
  clientX: number;
  clientY: number;
  currentTarget: EventTarget;
}): Point {
  if (e.clientX || e.clientY || !(e.currentTarget instanceof Element))
    return { x: e.clientX, y: e.clientY };
  const r = e.currentTarget.getBoundingClientRect();
  return { x: r.left + 12, y: r.bottom };
}
const beside = (el: Element, e: { clientX: number; clientY: number }) => {
  const r = el.getBoundingClientRect();
  return (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom
  );
};
export function Modal({
  label,
  close,
  children,
  className = "panel",
  title,
  bar,
  foot,
  at,
  guard,
}: {
  label: string;
  close: () => void;
  children: React.ReactNode;
  className?: string;
  // With a title the panel gets the shared frame: a header with a close button,
  // a body that is the only part to scroll, and the actions below it.
  title?: React.ReactNode;
  // Tabs and filters that stay put above the scrolling body.
  bar?: React.ReactNode;
  foot?: React.ReactNode;
  // The pointer position a menu opens at; it is then kept on screen.
  at?: Point;
  // Return false to keep the dialog open, for example with unsaved input.
  guard?: () => boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const latest = useRef(close);
  latest.current = close;
  // A press that began inside, such as selecting text, never closes it.
  const pressed = useRef(false);
  function dismiss() {
    const el = ref.current;
    if (!el || el.dataset.leaving || (guard && !guard())) return;
    if (!motionEnabled()) {
      latest.current();
      return;
    }
    el.dataset.leaving = "yes";
    // The native dialog retains its focus trap until its own animation ends.
    const finish = () => {
      if (ref.current === el && el.open) latest.current();
    };
    const exit = el
      .getAnimations()
      .find(
        (a) =>
          a instanceof CSSAnimation && /^(dialog|menu)Out$/.test(a.animationName),
      );
    if (exit) void exit.finished.then(finish, finish);
    else finish();
  }
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    const release = trackModal(el);
    const field = el.querySelector<HTMLElement>(
      "[data-focus],input:not([type=hidden]):not([type=checkbox]):not(:disabled),textarea:not(:disabled)",
    );
    (field || el).focus({ preventScroll: true });
    return () => {
      release();
      el.close();
    };
  }, []);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (!at) return;
    // Offsets, unlike client rects, ignore the opening animation.
    const place = () => {
      const fit = (v: number, size: number, room: number) =>
        Math.max(5, Math.min(v, room - size - 5));
      const w = el.offsetWidth,
        h = el.offsetHeight,
        x = fit(at.x, w, innerWidth),
        y = fit(at.y, h, innerHeight);
      el.style.left = x + "px";
      el.style.top = y + "px";
      // Bloom from the pointer, even where the box was clamped away from it.
      const near = (v: number, size: number) =>
        Math.round(Math.min(Math.max(v, 0), size));
      el.style.transformOrigin =
        near(at.x - x, w) + "px " + near(at.y - y, h) + "px";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [at?.x, at?.y]);
  return (
    <dialog
      ref={ref}
      role="dialog"
      className={className + (title !== undefined ? " framed" : "")}
      aria-label={label}
      onClickCapture={(e) => {
        const btn = (e.target as Element).closest("button[data-dismiss]");
        if (btn?.closest("dialog") === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
      }}
      onKeyDown={(e) => {
        // A menu is walked with the arrow keys, wrapping at both ends.
        if (
          e.defaultPrevented ||
          !className.includes("contextMenu") ||
          !/^(ArrowDown|ArrowUp|Home|End)$/.test(e.key)
        )
          return;
        const items = [
          ...e.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled)",
          ),
        ].filter((b) => !b.closest(".subMenu") && !b.matches(".pinTool"));
        if (!items.length) return;
        e.preventDefault();
        // From a row's pin the arrows go on from that row.
        const held = document.activeElement as HTMLElement;
        const at = items.indexOf(
          held.matches(".pinTool")
            ? (held.previousElementSibling as HTMLElement)
            : held,
        );
        const to =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
        items[at < 0 && e.key === "ArrowUp" ? items.length - 1 : to].focus();
      }}
      onCancel={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          dismiss();
        }
      }}
      onClose={(e) => {
        // A second Esc makes the browser close the dialog by itself, without
        // asking and without waiting for the exit animation.
        const el = e.currentTarget;
        if (e.target !== el || el.open) return;
        if (!el.dataset.leaving && guard && !guard()) el.showModal();
        else latest.current();
      }}
      onPointerDown={(e) => {
        pressed.current =
          e.target === e.currentTarget && beside(e.currentTarget, e);
      }}
      onClick={(e) => {
        const began = pressed.current;
        pressed.current = false;
        if (began && e.target === e.currentTarget && beside(e.currentTarget, e))
          dismiss();
      }}
    >
      {title !== undefined ? (
        <>
          <header className="modalHead">
            <h3>{title}</h3>
            <button type="button" data-dismiss aria-label="창 닫기">
              <X />
            </button>
          </header>
          {bar && <div className="modalBar">{bar}</div>}
          <div className="modalBody">
            <div className="stretchBody">{children}</div>
          </div>
          {foot && <div className="modalFoot">{foot}</div>}
        </>
      ) : className.includes("panel") && label !== "설정" ? (
        <div className="stretchBody">{children}</div>
      ) : (
        children
      )}
    </dialog>
  );
}

type Question = {
  title: string;
  detail: string;
  action: (checked: boolean) => void;
  option?: string;
  accept?: string;
  safe?: boolean;
};
function ConfirmDialog({
  question: q,
  close,
}: {
  question: Question;
  close: () => void;
}) {
  const [checked, set] = useState(false);
  return (
    <Modal label={q.title} className="panel confirmDialog" close={close}>
      <h3>{q.title}</h3>
      <p>{q.detail}</p>
      {q.option && (
        <label className="remember">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => set(e.target.checked)}
          />
          {q.option}
        </label>
      )}
      <div>
        <button type="button" data-focus data-dismiss onClick={close}>
          취소
        </button>
        <button
          type="button"
          className={q.safe ? "solid" : "destructive"}
          onClick={() => {
            close();
            q.action(checked);
          }}
        >
          {q.accept || "확인"}
        </button>
      </div>
    </Modal>
  );
}
export function useConfirm() {
  const [question, ask] = useState<Question>();
  return {
    ask,
    dialog: question && (
      <ConfirmDialog question={question} close={() => ask(undefined)} />
    ),
  };
}
// A toast that goes away leaves a ghost behind for its exit animation, so
// every owner may drop it at once without a presence wrapper.
function ghost(el: HTMLElement) {
  if (
    !motionEnabled() ||
    el.dataset.leaving ||
    !el.isConnected ||
    !el.matches(":popover-open")
  )
    return;
  const g = el.cloneNode(true) as HTMLElement;
  g.className = "toastGhost";
  g.removeAttribute("role");
  g.setAttribute("aria-hidden", "true");
  g.dataset.leaving = "yes";
  const done = () => g.remove();
  g.addEventListener("animationend", done);
  g.addEventListener("animationcancel", done);
  document.body.append(g);
  try {
    g.showPopover();
  } catch {
    return done();
  }
  setTimeout(done, 400);
}
export function Toast({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setGone(false);
  }, [text]);
  useEffect(() => {
    if (gone) return;
    const el = ref.current;
    if (!el) return;
    // Clear of the message box, whatever its height.
    const box = document
      .querySelector(".stage .composer")
      ?.getBoundingClientRect();
    el.style.marginBottom =
      box && box.height ? Math.round(innerHeight - box.top + 6) + "px" : "";
    el.showPopover?.();
    let exitTimer = 0;
    const finish = () => {
      clearTimeout(exitTimer);
      el.hidePopover?.();
      setGone(true);
    };
    const hide = () => {
      clearTimeout(timer);
      if (!motionEnabled() || !el.matches(":popover-open")) {
        finish();
        return;
      }
      el.dataset.leaving = "yes";
      el.addEventListener("animationend", finish, { once: true });
      el.addEventListener("animationcancel", finish, { once: true });
      exitTimer = window.setTimeout(finish, 400);
    };
    const timer = window.setTimeout(hide, 2600);
    const hideNow = () => {
      clearTimeout(timer);
      finish();
    };
    document.addEventListener("visibilitychange", hideNow);
    return () => {
      document.removeEventListener("visibilitychange", hideNow);
      clearTimeout(timer);
      clearTimeout(exitTimer);
      el.hidePopover?.();
    };
  }, [text, gone]);
  // A layout cleanup still sees the toast in the page; a passive one would not.
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (el) ghost(el);
    };
  }, []);
  if (gone) return null;
  return (
    <div ref={ref} popover="manual" role="status" className="toast">
      {text}
    </div>
  );
}
