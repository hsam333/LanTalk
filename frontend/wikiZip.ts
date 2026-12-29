// A ZIP writer for already-compressed entries (PNG): method STORE, UTF-8 names.
export type ZipEntry = { path: string; data: Uint8Array; mtime?: Date };

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++)
    c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Fields are [value, byte width], all little-endian.
function record(...fields: [number, number][]) {
  const out = new Uint8Array(fields.reduce((a, f) => a + f[1], 0));
  let at = 0;
  for (const [value, width] of fields)
    for (let i = 0; i < width; i++) out[at++] = (value >>> (8 * i)) & 0xff;
  return out;
}

export function buildZip(entries: ZipEntry[]) {
  const text = new TextEncoder(),
    parts: Uint8Array[] = [],
    central: Uint8Array[] = [];
  let offset = 0;
  if (entries.length > 0xffff) throw new Error("ZIP 항목이 너무 많습니다.");
  for (const { path, data, mtime = new Date() } of entries) {
    const clean = path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.split("/").includes(".."))
      throw new Error("ZIP 경로 오류");
    const name = text.encode(clean),
      year = Math.min(2107, Math.max(1980, mtime.getFullYear())),
      time =
        (mtime.getHours() << 11) |
        (mtime.getMinutes() << 5) |
        (mtime.getSeconds() >> 1),
      date =
        ((year - 1980) << 9) | ((mtime.getMonth() + 1) << 5) | mtime.getDate();
    // version, flags (UTF-8), method, time, date, crc, sizes, name, extra
    const common: [number, number][] = [
      [20, 2],
      [0x0800, 2],
      [0, 2],
      [time, 2],
      [date, 2],
      [crc32(data), 4],
      [data.length, 4],
      [data.length, 4],
      [name.length, 2],
      [0, 2],
    ];
    const local = record([0x04034b50, 4], ...common);
    parts.push(local, name, data);
    central.push(
      record(
        [0x02014b50, 4],
        [20, 2],
        ...common,
        [0, 2],
        [0, 2],
        [0, 2],
        [0, 4],
        [offset, 4],
      ),
      name,
    );
    offset += local.length + name.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = record(
    [0x06054b50, 4],
    [0, 4],
    [entries.length, 2],
    [entries.length, 2],
    [size, 4],
    [offset, 4],
    [0, 2],
  );
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
