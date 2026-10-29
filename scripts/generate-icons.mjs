import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const ACCENT = [154, 52, 18];
const CREAM = [244, 240, 230];

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (width * 4 + 1);
    raw[start] = 0;
    rgba.copy(raw, start + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function coverRoundRect(px, py, cx, cy, w, h, radius) {
  const dx = Math.abs(px - cx) - (w / 2 - radius);
  const dy = Math.abs(py - cy) - (h / 2 - radius);
  const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;
  return Math.max(0, Math.min(1, 0.5 - dist));
}

function coverCircle(px, py, cx, cy, radius) {
  return Math.max(0, Math.min(1, 0.5 - (Math.hypot(px - cx, py - cy) - radius)));
}

function drawIcon(size, { bleed = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 32;
  const center = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const tile = bleed ? 1 : coverRoundRect(px, py, center, center, size, size, 8 * scale);
      if (tile <= 0) continue;
      const dumbbell = Math.max(
        coverCircle(px, py, 11 * scale, 16 * scale, 3.4 * scale),
        coverCircle(px, py, 21 * scale, 16 * scale, 3.4 * scale),
        coverRoundRect(px, py, 16 * scale, 16 * scale, 10 * scale, 3.4 * scale, 1.7 * scale),
      );
      const blend = Math.max(0, Math.min(1, dumbbell));
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(ACCENT[0] * (1 - blend) + CREAM[0] * blend);
      rgba[i + 1] = Math.round(ACCENT[1] * (1 - blend) + CREAM[1] * blend);
      rgba[i + 2] = Math.round(ACCENT[2] * (1 - blend) + CREAM[2] * blend);
      rgba[i + 3] = Math.round(tile * 255);
    }
  }
  return rgba;
}

function ico(images) {
  const count = images.length;
  const headerSize = 6 + count * 16;
  let offset = headerSize;
  const entries = [];
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size >= 256 ? 0 : image.size;
    entry[1] = image.size >= 256 ? 0 : image.size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += image.png.length;
    entries.push(entry);
  }
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(count, 4);
  return Buffer.concat([dir, ...entries, ...images.map((image) => image.png)]);
}

const png32 = encodePng(32, 32, drawIcon(32));
const png16 = encodePng(16, 16, drawIcon(16));
const apple = encodePng(180, 180, drawIcon(180, { bleed: true }));

writeFileSync("src/app/icon.png", png32);
writeFileSync("src/app/apple-icon.png", apple);
writeFileSync("src/app/favicon.ico", ico([
  { size: 16, png: png16 },
  { size: 32, png: png32 },
]));
