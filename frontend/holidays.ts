// Built-in Korean calendar data. Nothing is requested from the network.
// Lunar dates, substitute holidays and statutory election days cover
// 2024-2035 under the Public Holidays Act as amended in 2026. Other years
// fall back to fixed solar dates. A new act or a one-off holiday needs an
// app update.
export type DayName = { name: string; off: boolean };
type Year = {
  seollal: string;
  buddha: string;
  chuseok: string;
  extra: Record<string, string>;
};
const years: Record<number, Year> = {
  2024: {
    seollal: "0210",
    buddha: "0515",
    chuseok: "0917",
    extra: {
      "0212": "설날 대체공휴일",
      "0410": "국회의원 선거일",
      "0506": "어린이날 대체공휴일",
      "1001": "임시공휴일",
    },
  },
  2025: {
    seollal: "0129",
    buddha: "0505",
    chuseok: "1006",
    extra: {
      "0127": "임시공휴일",
      "0303": "삼일절 대체공휴일",
      "0506": "어린이날 대체공휴일",
      "0603": "대통령 선거일",
      "1008": "추석 대체공휴일",
    },
  },
  2026: {
    seollal: "0217",
    buddha: "0524",
    chuseok: "0925",
    extra: {
      "0302": "삼일절 대체공휴일",
      "0525": "부처님오신날 대체공휴일",
      "0603": "지방선거일",
      "0817": "광복절 대체공휴일",
      "1005": "개천절 대체공휴일",
    },
  },
  2027: {
    seollal: "0207",
    buddha: "0513",
    chuseok: "0915",
    extra: {
      "0209": "설날 대체공휴일",
      "0503": "노동절 대체공휴일",
      "0719": "제헌절 대체공휴일",
      "0816": "광복절 대체공휴일",
      "1004": "개천절 대체공휴일",
      "1011": "한글날 대체공휴일",
      "1227": "성탄절 대체공휴일",
    },
  },
  2028: {
    seollal: "0127",
    buddha: "0502",
    chuseok: "1003",
    extra: {
      "0412": "국회의원 선거일",
      "1005": "추석 대체공휴일",
    },
  },
  2029: {
    seollal: "0213",
    buddha: "0520",
    chuseok: "0922",
    extra: {
      "0507": "어린이날 대체공휴일",
      "0521": "부처님오신날 대체공휴일",
      "0924": "추석 대체공휴일",
    },
  },
  2030: {
    seollal: "0203",
    buddha: "0509",
    chuseok: "0912",
    extra: {
      "0205": "설날 대체공휴일",
      "0327": "대통령 선거일",
      "0506": "어린이날 대체공휴일",
      "0612": "지방선거일",
    },
  },
  2031: {
    seollal: "0123",
    buddha: "0528",
    chuseok: "1001",
    extra: {
      "0303": "삼일절 대체공휴일",
    },
  },
  2032: {
    seollal: "0211",
    buddha: "0516",
    chuseok: "0919",
    extra: {
      "0414": "국회의원 선거일",
      "0503": "노동절 대체공휴일",
      "0517": "부처님오신날 대체공휴일",
      "0719": "제헌절 대체공휴일",
      "0816": "광복절 대체공휴일",
      "0921": "추석 대체공휴일",
      "1004": "개천절 대체공휴일",
      "1011": "한글날 대체공휴일",
      "1227": "성탄절 대체공휴일",
    },
  },
  2033: {
    seollal: "0131",
    buddha: "0506",
    chuseok: "0908",
    extra: {
      "0202": "설날 대체공휴일",
      "0502": "노동절 대체공휴일",
      "0718": "제헌절 대체공휴일",
      "1010": "한글날 대체공휴일",
      "1226": "성탄절 대체공휴일",
    },
  },
  2034: {
    seollal: "0219",
    buddha: "0525",
    chuseok: "0927",
    extra: {
      "0221": "설날 대체공휴일",
      "0531": "지방선거일",
    },
  },
  2035: {
    seollal: "0208",
    buddha: "0515",
    chuseok: "0916",
    extra: {
      "0328": "대통령 선거일",
      "0507": "어린이날 대체공휴일",
      "0918": "추석 대체공휴일",
    },
  },
};
const fixed: Record<string, string> = {
  "0101": "신정",
  "0301": "삼일절",
  "0505": "어린이날",
  "0606": "현충일",
  "0815": "광복절",
  "1003": "개천절",
  "1009": "한글날",
  "1225": "성탄절",
};
const observances: Record<string, string> = {
  "0405": "식목일",
  "0508": "어버이날",
  "0515": "스승의 날",
  "1001": "국군의 날",
};
const key = (utc: number) =>
  new Date(utc).toISOString().slice(5, 10).replace("-", "");
const cache = new Map<number, Map<string, DayName[]>>();
function build(year: number) {
  const days = new Map<string, DayName[]>();
  const add = (at: string, name: string, off = true) =>
    days.set(at, [...(days.get(at) || []), { name, off }]);
  for (const [at, name] of Object.entries(fixed)) add(at, name);
  // Labour Day and Constitution Day became public holidays in 2026.
  add("0501", year < 2026 ? "근로자의 날" : "노동절", year >= 2026);
  add("0717", "제헌절", year >= 2026);
  const data = years[year];
  if (data) {
    for (const [at, name] of [
      [data.seollal, "설날"],
      [data.chuseok, "추석"],
    ]) {
      const day = Date.UTC(
        year,
        Number(at.slice(0, 2)) - 1,
        Number(at.slice(2)),
      );
      add(key(day - 86400000), name + " 연휴");
      add(at, name);
      add(key(day + 86400000), name + " 연휴");
    }
    add(data.buddha, "부처님오신날");
    for (const [at, name] of Object.entries(data.extra)) add(at, name);
  }
  for (const [at, name] of Object.entries(observances)) add(at, name, false);
  for (const list of days.values())
    list.sort((a, b) => Number(b.off) - Number(a.off));
  return days;
}
// date: YYYY-MM-DD in Korean time. Public holidays come first.
export function dayNames(date: string): DayName[] {
  const year = Number(date.slice(0, 4));
  let days = cache.get(year);
  if (!days) {
    days = build(year);
    cache.set(year, days);
  }
  return days.get(date.slice(5, 7) + date.slice(8, 10)) || [];
}
