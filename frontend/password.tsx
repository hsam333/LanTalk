import React, { useState } from "react";
import { Check, Eye, EyeOff, X } from "lucide-react";
export function Password({
  name = "Password",
  label,
  current = false,
}: {
  name?: string;
  label: string;
  current?: boolean;
}) {
  const [visible, set] = useState(false);
  return (
    <label>
      {label}
      <span className="passwordField">
        <input
          required
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={current ? "current-password" : "new-password"}
          minLength={current ? 1 : 4}
          placeholder={current ? "비밀번호 입력" : "4자 이상"}
        />
        <button
          type="button"
          aria-label={label + (visible ? " 숨기기" : " 표시")}
          aria-pressed={visible}
          onClick={() => set(!visible)}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </span>
    </label>
  );
}
export function NewPassword({ label = "새 비밀번호" }: { label?: string }) {
  return (
    <>
      <Password label={label} />
      <Password name="Confirm" label="비밀번호 확인" />
    </>
  );
}
export function fields(form: FormData) {
  if (form.has("Confirm")) {
    if (form.get("Password") !== form.get("Confirm"))
      throw Error("비밀번호가 일치하지 않습니다.");
    if (Array.from(String(form.get("Password"))).length < 4)
      throw Error("비밀번호는 4자 이상 입력하세요.");
    form.delete("Confirm");
  }
  return Object.fromEntries(form);
}
export function Fingerprint({ fp }: { fp: string }) {
  const [value, set] = useState("");
  const candidates = value.split(/SHA-256/i).map((x) =>
    x
      .split(/https?:|외부망|외부 SHA|내부망/i)[0]
      .replace(/[\s:\-]/g, "")
      .toLowerCase(),
  );
  const match = candidates.some(
    (x) => x.length === 64 && x === fp.toLowerCase(),
  );
  return (
    <label className="mt-3">
      서버 지문 붙여넣기
      <textarea
        rows={2}
        className="block w-full p-2 rounded-lg"
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder="복사한 주소와 지문 또는 64자리 지문"
      />
      {value.trim() && (
        <span role="status" className={match ? "accent" : "refused"}>
          {match ? (
            <>
              일치함 <Check aria-hidden="true" />
            </>
          ) : (
            <>
              불일치 <X aria-hidden="true" />
            </>
          )}
        </span>
      )}
    </label>
  );
}
