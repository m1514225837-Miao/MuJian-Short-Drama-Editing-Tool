import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'resources', 'icons');
const SOURCE_PNG = path.join(OUT_DIR, 'icon-source.png');
const RENDERER_BRAND_PNG = path.join(ROOT, 'src', 'renderer', 'assets', 'brand-icon.png');

const SIZE = 1024;
const TILE_SIZE = 824;
const TILE_INSET = 100;
const TILE_RADIUS_RATIO = 186 / 824;

// Pure Node PNG decoder (supports 8-bit RGB & RGBA non-interlaced PNGs, all 5 filter modes)
function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePNG(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error(`Not a valid PNG: ${filePath}`);
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const raw = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = inflated[rowIn + i];
      const a = i >= bpp ? raw[rowOut + i - bpp] : 0;
      const b = y > 0 ? raw[rowOut - stride + i] : 0;
      const c = y > 0 && i >= bpp ? raw[rowOut - stride + i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      raw[rowOut + i] = val;
    }
  }

  if (bpp === 4) return { width, height, rgba: raw };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = raw[i * 3];
    rgba[i * 4 + 1] = raw[i * 3 + 1];
    rgba[i * 4 + 2] = raw[i * 3 + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

// High-quality area-weighted resampling for arbitrary square sizes
function resampleRGBA(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return src;
  const dst = new Uint8Array(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const fy0 = dy * scaleY;
    const fy1 = (dy + 1) * scaleY;
    const sy0 = Math.max(0, Math.floor(fy0));
    const sy1 = Math.min(srcH - 1, Math.floor(fy1 - 1e-6));

    for (let dx = 0; dx < dstW; dx++) {
      const fx0 = dx * scaleX;
      const fx1 = (dx + 1) * scaleX;
      const sx0 = Math.max(0, Math.floor(fx0));
      const sx1 = Math.min(srcW - 1, Math.floor(fx1 - 1e-6));

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let wTotal = 0;

      for (let sy = sy0; sy <= sy1; sy++) {
        const wy = Math.min(fy1, sy + 1) - Math.max(fy0, sy);
        for (let sx = sx0; sx <= sx1; sx++) {
          const wx = Math.min(fx1, sx + 1) - Math.max(fx0, sx);
          const w = wx * wy;
          const idx = (sy * srcW + sx) * 4;
          const alpha = src[idx + 3] / 255;
          r += src[idx] * alpha * w;
          g += src[idx + 1] * alpha * w;
          b += src[idx + 2] * alpha * w;
          a += alpha * w;
          wTotal += w;
        }
      }

      const dIdx = (dy * dstW + dx) * 4;
      const avgA = wTotal > 0 ? a / wTotal : 0;
      dst[dIdx + 3] = Math.round(Math.max(0, Math.min(1, avgA)) * 255);
      if (a > 1e-6) {
        dst[dIdx] = Math.round(Math.max(0, Math.min(255, r / a)));
        dst[dIdx + 1] = Math.round(Math.max(0, Math.min(255, g / a)));
        dst[dIdx + 2] = Math.round(Math.max(0, Math.min(255, b / a)));
      }
    }
  }
  return dst;
}

function sdfRoundRect(px, py, x, y, w, h, r) {
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const hw = w * 0.5 - r;
  const hh = h * 0.5 - r;
  const dx = Math.abs(px - cx) - hw;
  const dy = Math.abs(py - cy) - hh;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function boxBlur3x(alphaMap, w, h, radius) {
  const sigma = Math.max(1, Math.round(radius * 0.5));
  let src = alphaMap;
  const tmp = new Float32Array(w * h);
  for (let pass = 0; pass < 3; pass++) {
    const r = Math.max(1, Math.round(sigma / Math.sqrt(3)));
    const inv = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[row + Math.max(0, Math.min(w - 1, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum * inv;
        sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    const dst = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[Math.max(0, Math.min(h - 1, y)) * w + x];
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum * inv;
        sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    src = dst;
  }
  return src;
}

function normalizeFramedTileSource(source) {
  const { width, height, rgba } = source;
  const isNearWhite = (r, g, b, a) => a >= 250 && r >= 246 && g >= 246 && b >= 246;

  // 1. Check whether the outer 4px frame is predominantly solid near-white canvas padding
  let borderTotal = 0;
  let borderWhite = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= 4 && x < width - 4 && y >= 4 && y < height - 4) continue;
      const p = (y * width + x) * 4;
      borderTotal++;
      if (isNearWhite(rgba[p], rgba[p + 1], rgba[p + 2], rgba[p + 3])) borderWhite++;
    }
  }
  if (borderTotal === 0 || borderWhite / borderTotal < 0.98) {
    return source;
  }

  // 2. Find tight bounding box of non-white artwork
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      if (!isNearWhite(rgba[p], rgba[p + 1], rgba[p + 2], rgba[p + 3])) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return source;

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const aspect = boxW / boxH;
  const marginL = minX / width;
  const marginR = (width - 1 - maxX) / width;
  const marginT = minY / height;
  const marginB = (height - 1 - maxY) / height;

  // Only normalize when a nearly-square centered tile sits inside generous outer white margins
  if (
    marginL < 0.1 ||
    marginR < 0.1 ||
    marginT < 0.1 ||
    marginB < 0.1 ||
    aspect < 0.88 ||
    aspect > 1.14
  ) {
    return source;
  }

  // 3. Verify the centered tile has a uniform non-white background near all 4 mid-edges
  const inset = Math.max(8, Math.round(Math.min(boxW, boxH) * 0.045));
  const midX = Math.round((minX + maxX) * 0.5);
  const midY = Math.round((minY + maxY) * 0.5);
  const sampleCoords = [
    [midX, Math.min(maxY, minY + inset)],
    [midX, Math.max(minY, maxY - inset)],
    [Math.min(maxX, minX + inset), midY],
    [Math.max(minX, maxX - inset), midY]
  ];
  const samples = sampleCoords.map(([sx, sy]) => {
    const p = (sy * width + sx) * 4;
    return [rgba[p], rgba[p + 1], rgba[p + 2]];
  });
  const bgR = Math.round(samples.reduce((s, c) => s + c[0], 0) / samples.length);
  const bgG = Math.round(samples.reduce((s, c) => s + c[1], 0) / samples.length);
  const bgB = Math.round(samples.reduce((s, c) => s + c[2], 0) / samples.length);

  if (Math.hypot(255 - bgR, 255 - bgG, 255 - bgB) < 24) {
    return source;
  }
  for (const [sr, sg, sb] of samples) {
    if (Math.hypot(sr - bgR, sg - bgG, sb - bgB) > 14) {
      return source;
    }
  }

  // 4. Flood-fill exterior white canvas (including outer anti-aliased rounded-corner fringe)
  const N = width * height;
  const ext = new Uint8Array(N);
  const queue = new Int32Array(N);
  let head = 0;
  let tail = 0;

  const isExteriorCandidate = (idx) => {
    const p = idx * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const distBg = Math.hypot(r - bgR, g - bgG, b - bgB);
    if (distBg <= 10) return false;
    const distWhite = Math.hypot(255 - r, 255 - g, 255 - b);
    return r >= bgR - 6 && g >= bgG - 6 && b >= bgB - 6 && distWhite < distBg + 28;
  };

  const enqueue = (x, y) => {
    const idx = y * width + x;
    if (ext[idx] || !isExteriorCandidate(idx)) return;
    ext[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < width) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < height) enqueue(x, y + 1);
  }

  // Dilate exterior mask slightly (3px) on light/background-like pixels to eliminate faint AA rings
  let dilated = ext;
  for (let step = 0; step < 3; step++) {
    const next = new Uint8Array(dilated);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        if (dilated[idx]) continue;
        if (
          dilated[idx - 1] ||
          dilated[idx + 1] ||
          dilated[idx - width] ||
          dilated[idx + width]
        ) {
          const p = idx * 4;
          if (rgba[p] >= bgR - 10 && rgba[p + 1] >= bgG - 10 && rgba[p + 2] >= bgB - 10) {
            next[idx] = 1;
          }
        }
      }
    }
    dilated = next;
  }

  // 5. Center crop on inner foreground mark so visual weight is optically centered
  let eMinX = width;
  let eMaxX = -1;
  let eMinY = height;
  let eMaxY = -1;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const idx = y * width + x;
      if (dilated[idx]) continue;
      const p = idx * 4;
      if (Math.hypot(rgba[p] - bgR, rgba[p + 1] - bgG, rgba[p + 2] - bgB) > 28) {
        if (x < eMinX) eMinX = x;
        if (x > eMaxX) eMaxX = x;
        if (y < eMinY) eMinY = y;
        if (y > eMaxY) eMaxY = y;
      }
    }
  }

  const cx = eMaxX > eMinX ? Math.round((eMinX + eMaxX) * 0.5) : midX;
  const cy = eMaxY > eMinY ? Math.round((eMinY + eMaxY) * 0.5) : midY;
  const side = Math.max(boxW, boxH);
  const x0 = cx - Math.floor(side / 2);
  const y0 = cy - Math.floor(side / 2);

  const cropped = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    const sy = y0 + y;
    for (let x = 0; x < side; x++) {
      const sx = x0 + x;
      const di = (y * side + x) * 4;
      if (sx < 0 || sx >= width || sy < 0 || sy >= height || dilated[sy * width + sx]) {
        cropped[di] = bgR;
        cropped[di + 1] = bgG;
        cropped[di + 2] = bgB;
        cropped[di + 3] = 255;
      } else {
        const si = (sy * width + sx) * 4;
        cropped[di] = rgba[si];
        cropped[di + 1] = rgba[si + 1];
        cropped[di + 2] = rgba[si + 2];
        cropped[di + 3] = 255;
      }
    }
  }

  return { width: side, height: side, rgba: cropped };
}

function renderSquircleFromSource(source, canvasSize, tileSize, withShadow) {
  const inset = Math.round((canvasSize - tileSize) / 2);
  const tileRadius = tileSize * TILE_RADIUS_RATIO;
  const scaledTile = resampleRGBA(source.rgba, source.width, source.height, tileSize, tileSize);
  const N = canvasSize * canvasSize;
  const mask = new Float32Array(N);
  const dist = new Float32Array(N);

  for (let y = 0; y < canvasSize; y++) {
    for (let x = 0; x < canvasSize; x++) {
      const idx = y * canvasSize + x;
      const d = sdfRoundRect(x + 0.5, y + 0.5, inset, inset, tileSize, tileSize, tileRadius);
      dist[idx] = d;
      mask[idx] = 1 - smoothstep(-0.75, 0.75, d);
    }
  }

  const shadowBlur = withShadow
    ? boxBlur3x(mask, canvasSize, canvasSize, Math.round(canvasSize * 0.036))
    : null;
  const shadowOffsetY = Math.round(canvasSize * 0.015);
  const rimWidth = canvasSize >= 512 ? 3.0 : 1.6;
  const out = new Uint8Array(N * 4);

  for (let y = 0; y < canvasSize; y++) {
    for (let x = 0; x < canvasSize; x++) {
      const idx = y * canvasSize + x;
      const p = idx * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (shadowBlur) {
        const sy = y - shadowOffsetY;
        if (sy >= 0 && sy < canvasSize) {
          const sa = shadowBlur[sy * canvasSize + x] * 0.24;
          if (sa > 0.0005) a = sa;
        }
      }

      const m = mask[idx];
      if (m > 0.0005) {
        const sx = Math.max(0, Math.min(tileSize - 1, x - inset));
        const sy = Math.max(0, Math.min(tileSize - 1, y - inset));
        const sp = (sy * tileSize + sx) * 4;
        let fr = scaledTile[sp] / 255;
        let fg = scaledTile[sp + 1] / 255;
        let fb = scaledTile[sp + 2] / 255;

        // Subtle crisp graphite hairline for clean edge definition on light backgrounds too
        const d = dist[idx];
        const rim = smoothstep(-(rimWidth + 1.1), -rimWidth, d) * (1 - smoothstep(-0.75, 0.75, d));
        if (rim > 0) {
          const vRatio = Math.max(0, Math.min(1, (y - inset) / tileSize));
          const rimA = rim * (0.09 + 0.05 * vRatio);
          fr = 0.06 * rimA + fr * (1 - rimA);
          fg = 0.1 * rimA + fg * (1 - rimA);
          fb = 0.18 * rimA + fb * (1 - rimA);
        }

        const outA = m + a * (1 - m);
        if (outA > 1e-6) {
          r = (fr * m + r * a * (1 - m)) / outA;
          g = (fg * m + g * a * (1 - m)) / outA;
          b = (fb * m + b * a * (1 - m)) / outA;
          a = outA;
        }
      }

      if (a > 0) {
        out[p] = Math.round(Math.max(0, Math.min(1, r)) * 255);
        out[p + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
        out[p + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
        out[p + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
      }
    }
  }
  return out;
}

// Pure Node CRC32 + PNG encoder
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePNG(rgba, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowStart + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function buildICO(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(count * 16);
  let offset = 6 + dir.length;
  for (let i = 0; i < count; i++) {
    const { size, png } = pngEntries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...pngEntries.map((e) => e.png)]);
}

function buildICNS(chunks) {
  const body = [];
  let totalLen = 8;
  for (const { type, png } of chunks) {
    const h = Buffer.alloc(8);
    h.write(type, 0, 4, 'ascii');
    h.writeUInt32BE(8 + png.length, 4);
    body.push(h, png);
    totalLen += 8 + png.length;
  }
  const head = Buffer.alloc(8);
  head.write('icns', 0, 4, 'ascii');
  head.writeUInt32BE(totalLen, 4);
  return Buffer.concat([head, ...body]);
}

export function generateAllIcons() {
  if (!fs.existsSync(SOURCE_PNG)) {
    throw new Error(`Missing master icon artwork: ${SOURCE_PNG}`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(RENDERER_BRAND_PNG), { recursive: true });

  const source = normalizeFramedTileSource(decodePNG(SOURCE_PNG));
  const master = renderSquircleFromSource(source, SIZE, TILE_SIZE, true);
  const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
  const pngBySize = new Map();
  for (const s of sizes) {
    const down = resampleRGBA(master, SIZE, SIZE, s, s);
    pngBySize.set(s, encodePNG(down, s, s));
  }

  // Zero-padding tight squircle for crisp Retina rendering inside TopBar & Splash UI
  const tightUI = renderSquircleFromSource(source, 256, 252, false);
  fs.writeFileSync(RENDERER_BRAND_PNG, encodePNG(tightUI, 256, 256));

  fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), pngBySize.get(1024));
  fs.writeFileSync(
    path.join(OUT_DIR, 'icon.ico'),
    buildICO([16, 32, 48, 64, 128, 256].map((size) => ({ size, png: pngBySize.get(size) })))
  );
  fs.writeFileSync(
    path.join(OUT_DIR, 'icon.icns'),
    buildICNS([
      { type: 'icp4', png: pngBySize.get(16) },
      { type: 'icp5', png: pngBySize.get(32) },
      { type: 'ic11', png: pngBySize.get(32) },
      { type: 'ic12', png: pngBySize.get(64) },
      { type: 'ic07', png: pngBySize.get(128) },
      { type: 'ic13', png: pngBySize.get(256) },
      { type: 'ic08', png: pngBySize.get(256) },
      { type: 'ic14', png: pngBySize.get(512) },
      { type: 'ic09', png: pngBySize.get(512) },
      { type: 'ic10', png: pngBySize.get(1024) }
    ])
  );
  return OUT_DIR;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = generateAllIcons();
  console.log('Generated icons in:', dir);
  console.log('Updated UI brand icon:', RENDERER_BRAND_PNG);
}
