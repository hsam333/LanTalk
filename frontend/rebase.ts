// Unsaved edits against a newer version of the same thing that someone else
// saved in the meantime. Used by the editors of the work hub.
export const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

// Only what differs is sent, so a save never rewrites the other fields.
export function changedFields<T extends object>(base: T, mine: T): Partial<T> {
  return Object.fromEntries(
    Object.keys(base)
      .filter((k) => !same(base[k as keyof T], mine[k as keyof T]))
      .map((k) => [k, mine[k as keyof T]]),
  ) as Partial<T>;
}

// Items are followed by their id: additions and removals of both sides stay,
// and only an item that both sides wrote differently is a clash (mine is kept).
function mergeItems<T>(base: T[], mine: T[], theirs: T[], id: (x: T) => string) {
  // One side alone also decides the order.
  if (same(base, mine)) return { items: theirs, clash: false };
  if (same(base, theirs)) return { items: mine, clash: false };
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

// Puts unsaved edits on top of theirs. ids names the fields that are lists,
// with the id of one item; every other field is taken whole.
export function rebaseFields<T extends object>(
  base: T,
  mine: T,
  theirs: T,
  ids: Partial<Record<keyof T, (item: any) => string>>,
) {
  const fields = { ...theirs },
    clash: (keyof T)[] = [];
  for (const k of Object.keys(theirs) as (keyof T)[]) {
    const id = ids[k];
    if (id) {
      const r = mergeItems(
        base[k] as unknown[],
        mine[k] as unknown[],
        theirs[k] as unknown[],
        id,
      );
      fields[k] = r.items as T[keyof T];
      if (r.clash) clash.push(k);
    } else if (!same(base[k], mine[k])) {
      fields[k] = mine[k];
      if (!same(base[k], theirs[k]) && !same(mine[k], theirs[k])) clash.push(k);
    }
  }
  return { fields, clash };
}
