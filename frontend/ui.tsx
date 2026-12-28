import React, { useState, useLayoutEffect, useRef, useEffect } from "react";
import { motionEnabled, trackModal } from "./motion";
import { createPortal } from "react-dom";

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
            message = "서버 주소 형식을 확인하세요.";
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
  return (
    <fieldset className="segments" disabled={disabled}>
      <legend>{label}</legend>
      {name && <input type="hidden" name={name} value={value} />}
      <div>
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

export function Modal({
  label,
  close,
  children,
  className = "panel",
  style,
  guard,
}: {
  label: string;
  close: () => void;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  // Return false to keep the dialog open, for example with unsaved input.
  guard?: () => boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const latest = useRef(close);
  latest.current = close;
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
        (a) => a instanceof CSSAnimation && a.animationName === "dialogOut",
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
  return (
    <dialog
      ref={ref}
      role="dialog"
      className={className}
      style={style}
      aria-label={label}
      onClickCapture={(e) => {
        const btn = (e.target as Element).closest("button[data-dismiss]");
        if (btn?.closest("dialog") === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
      }}
      onCancel={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          dismiss();
        }
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          dismiss();
      }}
    >
      {className.includes("panel") && label !== "설정" ? (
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
export function Toast({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showPopover?.();
    const hide = () => {
      el.hidePopover?.();
      clearTimeout(timer);
    };
    const timer = setTimeout(hide, 2600);
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      clearTimeout(timer);
      el.hidePopover?.();
    };
  }, [text]);
  return (
    <div ref={ref} popover="manual" role="status" className="toast">
      {text}
    </div>
  );
}
