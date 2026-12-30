import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const assetsDir = path.resolve('desktop/assets');
fs.mkdirSync(assetsDir, { recursive: true });

// CRC32 helper for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;

  function setPixel(x, y, r, g, b, a) {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    const srcA = a / 255;
    const dstA = rgba[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
    rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
    rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
    rgba[idx + 3] = Math.round(outA * 255);
  }

  function inRoundedRect(px, py) {
    const pad = size * 0.04;
    const x0 = pad;
    const y0 = pad;
    const x1 = size - pad;
    const y1 = size - pad;
    if (px < x0 || px > x1 || py < y0 || py > y1) return false;
    const cx = Math.max(x0 + radius, Math.min(x1 - radius, px));
    const cy = Math.max(y0 + radius, Math.min(y1 - radius, py));
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy <= radius * radius;
  }

  // Draw rounded blue gradient square
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!inRoundedRect(x + 0.5, y + 0.5)) continue;
      const t = (x + y) / (2 * size);
      const r = Math.round(11 + t * 8);
      const g = Math.round(99 + (1 - t) * 32);
      const b = Math.round(206 + (1 - t) * 30);
      setPixel(x, y, r, g, b, 255);
    }
  }

  // Draw crisp white bell + notification dot (symbolic of NotiAfterClass)
  const cx = size * 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;

      // Bell dome
      const dx = nx - 0.5;
      const inDome = ny >= 0.25 && ny <= 0.48 && dx * dx / (0.19 * 0.19) + (ny - 0.46) * (ny - 0.46) / (0.21 * 0.21) <= 1;
      // Bell body trapezoid
      const bodyHalfW = 0.18 + Math.max(0, (ny - 0.42) * 0.34);
      const inBody = ny >= 0.42 && ny <= 0.65 && Math.abs(dx) <= bodyHalfW;
      // Bell rim
      const inRim = ny >= 0.63 && ny <= 0.69 && Math.abs(dx) <= 0.28;
      // Bell top knob
      const inKnob = (nx - 0.5) ** 2 + (ny - 0.235) ** 2 <= 0.045 ** 2;
      // Clapper
      const inClapper = (nx - 0.5) ** 2 + (ny - 0.725) ** 2 <= 0.068 ** 2;

      if (inDome || inBody || inRim || inKnob || inClapper) {
        setPixel(x, y, 255, 255, 255, 255);
      }

      // Green live indicator dot (top right)
      const dotDist = Math.hypot(nx - 0.74, ny - 0.26);
      if (dotDist <= 0.115) {
        if (dotDist <= 0.088) {
          setPixel(x, y, 16, 185, 129, 255);
        } else {
          setPixel(x, y, 255, 255, 255, 255);
        }
      }
    }
  }

  return rgba;
}

function encodePng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    scanlines[rowStart] = 0; // filter None
    rgba.copy(scanlines, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(scanlines, { level: 9 });
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function encodeIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngEntries.length, 4);

  const dirEntries = [];
  let offset = 6 + pngEntries.length * 16;
  for (const entry of pngEntries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0; // colors
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += entry.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

const sizes = [16, 32, 48, 64, 256];
const entries = sizes.map((size) => ({
  size,
  png: encodePng(size, renderIconRgba(size)),
}));

const iconPng = entries.find((e) => e.size === 256).png;
const trayPng = entries.find((e) => e.size === 32).png;
const iconIco = encodeIco(entries);

fs.writeFileSync(path.join(assetsDir, 'icon.png'), iconPng);
fs.writeFileSync(path.join(assetsDir, 'tray.png'), trayPng);
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), iconIco);

console.log(`Generated icons: icon.ico (${iconIco.length}B), icon.png (${iconPng.length}B), tray.png (${trayPng.length}B)`);
