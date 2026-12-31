import React, { useState } from "react";
import { Trash2, X } from "lucide-react";
import { request } from "./transport";
import { Modal, Segments, useConfirm } from "./ui";
import { baseHolidays, baseObservances, type CustomHoliday } from "./holidays";

const kinds = { holiday: "공휴일 (빨간색)", observance: "기념일 (회색)" };

// The administrator's list of holidays and observances. The server refuses
// everyone else, whatever this window shows.
export function HolidayAdmin({
  items,
  selected,
  changed,
  close,
}: {
  items: CustomHoliday[];
  selected: string;
  changed: () => void;
  close: () => void;
}) {
  const [editing, edit] = useState(""),
    [date, setDate] = useState(selected),
    [name, setName] = useState(""),
    [kind, setKind] = useState<CustomHoliday["kind"]>("holiday"),
    [annual, setAnnual] = useState(false),
    [busy, work] = useState(false),
    [error, warn] = useState("");
  const { ask, dialog } = useConfirm();
  function reset() {
    edit("");
    setName("");
    setKind("holiday");
    setAnnual(false);
  }
  async function run(path: string, method: string, input?: unknown) {
    if (busy) return;
    work(true);
    warn("");
    try {
      await request(path, method, input);
      reset();
      changed();
    } catch (e) {
      warn(String(e));
    } finally {
      work(false);
    }
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!date) return warn("날짜를 선택하세요.");
    if (!name.trim()) return warn("이름을 입력하세요.");
    void run(
      editing ? "holidays/" + editing : "holidays",
      editing ? "PATCH" : "POST",
      { date, name: name.trim(), kind, annual },
    );
  }
  const base = [
    ...baseHolidays.map(([day, label]) => ({ day, label, off: true })),
    ...baseObservances.map(([day, label]) => ({ day, label, off: false })),
  ];
  return (
    <Modal className="panel holidayAdmin" label="공휴일 관리" close={close}>
      <div className="calHead">
        <strong>공휴일 관리</strong>
        <button data-dismiss aria-label="공휴일 관리 닫기">
          <X />
        </button>
      </div>
      <h4>기초 공휴일 · 기념일 (수정/삭제 불가)</h4>
      <ul className="holidayBase">
        {base.map((b) => (
          <li key={b.day + b.label} data-off={b.off || undefined}>
            <span>{b.day}</span>
            <b>{b.label}</b>
          </li>
        ))}
      </ul>
      <h4>관리자 등록 공휴일 · 기념일</h4>
      <small>
        설날·추석·부처님오신날, 대체·임시공휴일, 선거일은 해마다 날짜가 달라
        여기에 등록합니다.
      </small>
      <form className="holidayForm" onSubmit={submit}>
        <label>
          날짜
          <input
            type="date"
            name="holiday_date"
            min="1900-01-01"
            max="2100-12-31"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label>
          이름
          <input
            data-focus
            name="holiday_name"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 대체공휴일, 창립기념일"
          />
        </label>
        <Segments
          label="구분"
          choices={kinds}
          value={kind}
          onChange={(v) => setKind(v as CustomHoliday["kind"])}
        />
        <label className="remember">
          <input
            type="checkbox"
            checked={annual}
            onChange={(e) => setAnnual(e.target.checked)}
          />
          매년 반복
        </label>
        <div className="calSubmit">
          {editing && (
            <button type="button" className="outline" onClick={reset}>
              수정 취소
            </button>
          )}
          <button className="solid" disabled={busy}>
            {editing ? "수정 저장" : "추가"}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <ul className="holidayList">
        {!items.length && <li>등록한 날짜가 없습니다.</li>}
        {items.map((item) => (
          <li
            key={item.id}
            data-off={item.kind === "holiday" || undefined}
            data-editing={editing === item.id || undefined}
          >
            <span>
              {item.annual ? "매년 " + item.date.slice(5) : item.date}
            </span>
            <b title={item.name}>{item.name}</b>
            <button
              disabled={busy}
              onClick={() => {
                edit(item.id);
                setDate(item.date);
                setName(item.name);
                setKind(item.kind);
                setAnnual(item.annual);
                warn("");
              }}
            >
              수정
            </button>
            <button
              className="danger"
              disabled={busy}
              aria-label={item.name + " 삭제"}
              onClick={() =>
                ask({
                  title: "공휴일·기념일 삭제",
                  detail:
                    "‘" + item.name + "’ 항목을 모두의 달력에서 지웁니다.",
                  accept: "삭제",
                  action: () => void run("holidays/" + item.id, "DELETE"),
                })
              }
            >
              <Trash2 /> 삭제
            </button>
          </li>
        ))}
      </ul>
      {dialog}
    </Modal>
  );
}
