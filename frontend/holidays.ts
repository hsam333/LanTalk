// Built-in Korean calendar data. Nothing is requested from the network.
// Only dates that fall on the same day every year are built in. Lunar holidays,
// substitute and temporary holidays and election days change from year to year,
// so an administrator registers them (공휴일 관리).
export type DayName = { name: string; off: boolean };
export type CustomHoliday = {
  id: string;
  date: string;
  name: string;
  kind: "holiday" | "observance";
  annual: boolean;
};
export const baseHolidays: readonly (readonly [string, string])[] = [
  ["01-01", "신정"],
  ["03-01", "삼일절"],
  ["05-05", "어린이날"],
  ["06-06", "현충일"],
  ["08-15", "광복절"],
  ["10-03", "개천절"],
  ["10-09", "한글날"],
  ["12-25", "성탄절"],
];
export const baseObservances: readonly (readonly [string, string])[] = [
  ["04-05", "식목일"],
  ["05-01", "노동절"],
  ["05-08", "어버이날"],
  ["05-15", "스승의 날"],
  ["07-17", "제헌절"],
  ["10-01", "국군의 날"],
];
// date: YYYY-MM-DD in Korean time. Public holidays come first.
export function dayNames(
  date: string,
  custom: readonly CustomHoliday[] = [],
): DayName[] {
  const at = date.slice(5);
  const names: DayName[] = [];
  for (const [day, name] of baseHolidays)
    if (day === at) names.push({ name, off: true });
  for (const [day, name] of baseObservances)
    if (day === at) names.push({ name, off: false });
  for (const c of custom)
    if (c.annual ? c.date.slice(5) === at : c.date === date)
      names.push({ name: c.name, off: c.kind === "holiday" });
  return names.sort((a, b) => Number(b.off) - Number(a.off));
}
