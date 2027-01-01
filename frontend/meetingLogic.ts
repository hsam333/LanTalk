// What the meeting page edits, apart from the page itself: the fields that one
// save sends, and how they meet what someone else saved in the meantime.
import type { Meeting, MeetingAgenda, MeetingDecision } from "./transport";

export type Fields = {
  title: string;
  meeting_date: string;
  start_time: string;
  end_time: string;
  status: Meeting["status"];
  // User ids, in order.
  attendees: string[];
  agenda: MeetingAgenda[];
  decisions: MeetingDecision[];
  notes: string;
};
export type FieldName = keyof Fields;
export const fieldNames: Record<FieldName, string> = {
  title: "제목",
  meeting_date: "날짜",
  start_time: "시작 시간",
  end_time: "종료 시간",
  status: "상태",
  attendees: "참석자",
  agenda: "안건",
  decisions: "결정 사항",
  notes: "회의 메모",
};
const names = Object.keys(fieldNames) as FieldName[];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const fieldsOf = (m: Meeting): Fields => ({
  title: m.title,
  meeting_date: m.meeting_date,
  start_time: m.start_time,
  end_time: m.end_time,
  status: m.status,
  attendees: m.attendees.map((u) => u.id),
  // The same keys in the same order, so that they can be compared as text.
  agenda: m.agenda.map(({ id, title, done, notes }) => ({ id, title, done, notes })),
  decisions: m.decisions.map(({ id, text, owner_id }) => ({ id, text, owner_id })),
  notes: m.notes,
});

// Only what differs is sent, so a save never rewrites the other fields.
export function changes(base: Fields, mine: Fields): Partial<Fields> {
  return Object.fromEntries(
    names.filter((k) => !same(base[k], mine[k])).map((k) => [k, mine[k]]),
  );
}

// Items are followed by their id: additions and removals of both sides stay,
// and only an item that both sides wrote differently is a clash (mine is kept).
function mergeItems<T>(base: T[], mine: T[], theirs: T[], id: (x: T) => string) {
  const before = new Map(base.map((x) => [id(x), x])),
    other = new Map(theirs.map((x) => [id(x), x])),
    here = new Set(mine.map(id));
  let clash = false;
  const items: T[] = [];
  for (const x of mine) {
    const was = before.get(id(x)),
      now = other.get(id(x));
    if (was === undefined) items.push(x);
    else if (now === undefined) {
      // Removed there. What was rewritten here is not thrown away.
      if (!same(was, x)) items.push(x);
    } else if (same(was, x)) items.push(now);
    else {
      if (!same(was, now) && !same(x, now)) clash = true;
      items.push(x);
    }
  }
  for (const x of theirs)
    if (!here.has(id(x)) && !before.has(id(x))) items.push(x);
  return { items, clash };
}

// Puts unsaved edits on top of a newer version of the same meeting.
export function rebase(base: Fields, mine: Fields, theirs: Fields) {
  const fields = { ...theirs },
    clash: FieldName[] = [];
  const list = <K extends "attendees" | "agenda" | "decisions">(
    k: K,
    id: (x: Fields[K][number]) => string,
  ) => {
    const r = mergeItems<Fields[K][number]>(base[k], mine[k], theirs[k], id);
    fields[k] = r.items as Fields[K];
    if (r.clash) clash.push(k);
  };
  for (const k of names) {
    if (k === "attendees") list(k, (x) => x);
    else if (k === "agenda" || k === "decisions")
      list(k, (x) => (x as { id: string }).id);
    else if (!same(base[k], mine[k])) {
      (fields as Record<string, unknown>)[k] = mine[k];
      if (!same(base[k], theirs[k]) && !same(mine[k], theirs[k])) clash.push(k);
    }
  }
  return { fields, clash };
}

// The server takes titles of one line only, and no empty items.
const line = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
export const tidy = (f: Fields): Fields => ({
  ...f,
  title: line(f.title),
  agenda: f.agenda
    .map((a) => ({ ...a, title: line(a.title) }))
    .filter((a) => a.title || a.notes.trim()),
  decisions: f.decisions.filter((d) => d.text.trim()),
});
export function problem(f: Fields): string {
  if (!f.title) return "회의 제목을 입력하세요.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.meeting_date)) return "회의 날짜를 입력하세요.";
  const year = Number(f.meeting_date.slice(0, 4));
  if (year < 1970 || year > 2100) return "회의 날짜는 1970~2100년으로 입력하세요.";
  if (f.start_time && f.end_time && f.end_time <= f.start_time)
    return "종료 시간은 시작 시간보다 늦어야 합니다.";
  if (f.agenda.some((a) => !a.title)) return "제목이 없는 안건이 있습니다.";
  if (f.agenda.length > 100) return "안건은 100개까지 등록할 수 있습니다.";
  if (f.decisions.length > 100) return "결정 사항은 100개까지 등록할 수 있습니다.";
  if (f.attendees.length > 100) return "참석자는 100명까지 등록할 수 있습니다.";
  return "";
}

// MM:SS, with minutes that run on past the hour.
export function stopwatch(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return two(Math.floor(s / 60)) + ":" + two(s % 60);
}
