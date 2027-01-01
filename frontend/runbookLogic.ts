// What the runbook pages decide without the page itself: a template's fields,
// what is wrong with them, and what still keeps a run from being completed.
import { changedFields, rebaseFields } from "./rebase.ts";
import type {
  RunbookRun,
  RunbookStep,
  RunbookTemplate,
  RunbookTemplateStep,
} from "./transport";

export const MAX_STEPS = 50;
export const MAX_FILES = 10;
export type TemplateFields = {
  title: string;
  category: string;
  description: string;
  steps: RunbookTemplateStep[];
};
export const templateFields = (t: RunbookTemplate): TemplateFields => ({
  title: t.title,
  category: t.category,
  description: t.description,
  // The same keys in the same order, so that they can be compared as text.
  steps: t.steps.map(({ id, title, guide, require_evidence, require_signoff }) => ({
    id,
    title,
    guide,
    require_evidence,
    require_signoff,
  })),
});
export const changes = (base: TemplateFields, mine: TemplateFields) =>
  changedFields(base, mine);
export const rebase = (
  base: TemplateFields,
  mine: TemplateFields,
  theirs: TemplateFields,
) => rebaseFields(base, mine, theirs, { steps: (s: RunbookTemplateStep) => s.id });

// The server takes titles of one line only, and no empty steps.
const line = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
export const tidy = (f: TemplateFields): TemplateFields => ({
  title: line(f.title),
  category: line(f.category),
  description: f.description.trim(),
  steps: f.steps
    .map((s) => ({ ...s, title: line(s.title) }))
    .filter((s) => s.title || s.guide.trim()),
});
export function problem(f: TemplateFields): string {
  if (!f.title) return "템플릿 제목을 입력하세요.";
  if (!f.steps.length) return "단계를 하나 이상 추가하세요.";
  if (f.steps.some((s) => !s.title)) return "제목이 없는 단계가 있습니다.";
  if (f.steps.length > MAX_STEPS) return `단계는 ${MAX_STEPS}개까지 추가할 수 있습니다.`;
  return "";
}

// Moves one item by one place; the ends stay where they are.
export function move<T>(items: T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export const awaiting = (s: RunbookStep) =>
  s.require_signoff && s.status === "done" && !s.signoff_by;
// Why a run cannot be completed yet, and the first step to look at.
export function blocked(run: RunbookRun): { text: string; step: string } | undefined {
  const open = run.steps.filter((s) => s.status === "pending"),
    signs = run.steps.filter(awaiting);
  if (!open.length && !signs.length) return;
  const parts = [
    open.length && `남은 단계 ${open.length}개`,
    signs.length && `승인 대기 ${signs.length}건`,
  ].filter(Boolean);
  return {
    text: parts.join(", ") + (signs.length ? "이" : "가") + " 있어 완료할 수 없습니다.",
    step: run.steps.find((s) => s.status === "pending" || awaiting(s))!.id,
  };
}
