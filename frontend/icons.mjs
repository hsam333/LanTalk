// Regenerate only when the approved SVG changes. Normal builds use the saved ICO.
import { chromium } from "playwright-core";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const svg = await readFile(
  new URL("../docs/brand/lantalk_icon.svg", import.meta.url),
);
const out = new URL("./public/", import.meta.url);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  const sizes = [16, 24, 32, 48, 64, 256];
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  const images = [];
  let offset = header.length;
  for (const [i, size] of sizes.entries()) {
    const png = await page.evaluate(
      async ([source, n]) => {
        const img = new Image();
        img.src = source;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = n;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, n, n);
        if (
          ctx.getImageData(0, 0, 1, 1).data[3] ||
          ctx.getImageData(n / 2, n / 2, 1, 1).data[3] !== 255
        )
          throw Error("alpha");
        return canvas.toDataURL().split(",")[1];
      },
      ["data:image/svg+xml;base64," + svg.toString("base64"), size],
    );
    const data = Buffer.from(png, "base64");
    const pos = 6 + i * 16;
    header[pos] = header[pos + 1] = size % 256;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(data.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    images.push(data);
    offset += data.length;
  }
  await writeFile(
    new URL("favicon.ico", out),
    Buffer.concat([header, ...images]),
  );
  await writeFile(new URL("favicon.svg", out), svg);
} finally {
  await browser.close();
}
