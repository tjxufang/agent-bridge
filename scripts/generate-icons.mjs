import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const CREAM = [244, 240, 230];
const INK = [28, 25, 21];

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

function coverCircle(px, py, cx, cy, radius) {
  return Math.max(0, Math.min(1, 0.5 - (Math.hypot(px - cx, py - cy) - radius)));
}

function mix(a, b, t) {
  return a * (1 - t) + b * t;
}

/**
 * Cream disc, near-black arc, two nodes.
 * Geometry matches the 64 viewBox in icon.svg and BrandMark. The ink box
 * (arc crest to the bottom of the dots, outer edge of the left dot to the
 * outer edge of the right dot) is centered on the disc. Tiny sizes thicken
 * the ink so the bridge still reads at 16px, then that box is recentered.
 */
function drawIcon(size, { bleed = false, bold = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 64;
  const weight = bold ? 1.28 : 1;
  const left = 20.5 * scale;
  const right = 43.5 * scale;
  const arcR = 11.5 * scale;
  const stroke = 6.4 * scale * weight;
  const dot = 6.2 * scale * weight;
  const midX = (left + right) / 2;
  const baseY = size / 2 + (arcR + stroke / 2 - dot) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const disc = coverCircle(px, py, size / 2, size / 2, size / 2);
      const plate = bleed ? 1 : disc;
      if (plate <= 0) continue;

      let ink = Math.max(coverCircle(px, py, left, baseY, dot), coverCircle(px, py, right, baseY, dot));
      const dx = px - midX;
      const dy = baseY - py;
      const dist = Math.hypot(dx, dy);
      if (dy >= -0.75) {
        ink = Math.max(ink, Math.max(0, Math.min(1, 0.5 - Math.abs(dist - arcR) + stroke / 2)));
      }

      const i = (y * size + x) * 4;
      rgba[i] = Math.round(mix(CREAM[0], INK[0], ink));
      rgba[i + 1] = Math.round(mix(CREAM[1], INK[1], ink));
      rgba[i + 2] = Math.round(mix(CREAM[2], INK[2], ink));
      rgba[i + 3] = Math.round(plate * 255);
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
const png16 = encodePng(16, 16, drawIcon(16, { bold: true }));
const apple = encodePng(180, 180, drawIcon(180, { bleed: true }));

writeFileSync("src/app/icon.png", png32);
writeFileSync("src/app/apple-icon.png", apple);
writeFileSync("src/app/favicon.ico", ico([
  { size: 16, png: png16 },
  { size: 32, png: png32 },
]));
