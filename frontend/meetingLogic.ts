// What the meeting page edits, apart from the page itself: the fields that one
// save sends, and how they meet what someone else saved in the meantime.
import { changedFields, rebaseFields } from "./rebase.ts";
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

export const changes = (base: Fields, mine: Fields) => changedFields(base, mine);
export const rebase = (base: Fields, mine: Fields, theirs: Fields) =>
  rebaseFields(base, mine, theirs, {
    attendees: (id: string) => id,
    agenda: (x: MeetingAgenda) => x.id,
    decisions: (x: MeetingDecision) => x.id,
  });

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
