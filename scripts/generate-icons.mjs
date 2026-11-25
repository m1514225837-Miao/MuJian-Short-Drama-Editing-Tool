import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'resources', 'icons');

const SIZE = 1024;

// Convert CoreGraphics bottom-left Y to top-left Y
const tl = (x, yCG) => ({ x, y: SIZE - yCG });

function filletPolyline(points, radius) {
  const segs = [];
  let current = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];

    const v1x = p0.x - p1.x;
    const v1y = p0.y - p1.y;
    const v2x = p2.x - p1.x;
    const v2y = p2.y - p1.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    const u1x = v1x / len1;
    const u1y = v1y / len1;
    const u2x = v2x / len2;
    const u2y = v2y / len2;

    const dot = Math.max(-0.9999, Math.min(0.9999, u1x * u2x + u1y * u2y));
    const theta = Math.acos(dot);
    const tanDist = radius / Math.tan(theta / 2);
    const tStart = { x: p1.x + u1x * tanDist, y: p1.y + u1y * tanDist };
    const tEnd = { x: p1.x + u2x * tanDist, y: p1.y + u2y * tanDist };

    if (Math.hypot(tStart.x - current.x, tStart.y - current.y) > 0.01) {
      segs.push({ kind: 'line', x1: current.x, y1: current.y, x2: tStart.x, y2: tStart.y });
    }

    // Arc center along bisector
    const bx = u1x + u2x;
    const by = u1y + u2y;
    const bLen = Math.hypot(bx, by);
    const distToCenter = radius / Math.sin(theta / 2);
    const cx = p1.x + (bx / bLen) * distToCenter;
    const cy = p1.y + (by / bLen) * distToCenter;
    const a1 = Math.atan2(tStart.y - cy, tStart.x - cx);
    const a2 = Math.atan2(tEnd.y - cy, tEnd.x - cx);
    const cross = u1x * u2y - u1y * u2x; // > 0 means CCW in TL? Let's compute shortest angle sweep
    let delta = a2 - a1;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    segs.push({ kind: 'arc', cx, cy, r: radius, a1, delta, cross });
    current = tEnd;
  }
  const last = points[points.length - 1];
  if (Math.hypot(last.x - current.x, last.y - current.y) > 0.01) {
    segs.push({ kind: 'line', x1: current.x, y1: current.y, x2: last.x, y2: last.y });
  }
  return segs;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function normalizeAngleDiff(a, aStart, delta) {
  let d = a - aStart;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  if (delta >= 0) {
    if (d < 0) d += Math.PI * 2;
    return d <= delta + 1e-6;
  } else {
    if (d > 0) d -= Math.PI * 2;
    return d >= delta - 1e-6;
  }
}

function distToCurve(px, py, segs) {
  let minD = 1e9;
  for (const s of segs) {
    if (s.kind === 'line') {
      const d = distToSegment(px, py, s.x1, s.y1, s.x2, s.y2);
      if (d < minD) minD = d;
    } else {
      const ang = Math.atan2(py - s.cy, px - s.cx);
      if (normalizeAngleDiff(ang, s.a1, s.delta)) {
        const d = Math.abs(Math.hypot(px - s.cx, py - s.cy) - s.r);
        if (d < minD) minD = d;
      } else {
        const pStartX = s.cx + Math.cos(s.a1) * s.r;
        const pStartY = s.cy + Math.sin(s.a1) * s.r;
        const pEndX = s.cx + Math.cos(s.a1 + s.delta) * s.r;
        const pEndY = s.cy + Math.sin(s.a1 + s.delta) * s.r;
        const d1 = Math.hypot(px - pStartX, py - pStartY);
        const d2 = Math.hypot(px - pEndX, py - pEndY);
        const d = Math.min(d1, d2);
        if (d < minD) minD = d;
      }
    }
  }
  return minD;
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

function sampleLinearGrad(px, py, start, end, stops) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lenSq = dx * dx + dy * dy;
  const t = ((px - start.x) * dx + (py - start.y) * dy) / lenSq;
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (clamped >= a.loc && clamped <= b.loc) {
      const f = (clamped - a.loc) / Math.max(1e-6, b.loc - a.loc);
      return [
        a.c[0] + (b.c[0] - a.c[0]) * f,
        a.c[1] + (b.c[1] - a.c[1]) * f,
        a.c[2] + (b.c[2] - a.c[2]) * f,
        a.c[3] + (b.c[3] - a.c[3]) * f
      ];
    }
  }
  return stops[stops.length - 1].c;
}

function boxBlur3x(alphaMap, w, h, radius) {
  // 3 passes of box blur approximate a Gaussian blur cleanly
  const sigma = Math.max(1, Math.round(radius * 0.5));
  let src = alphaMap;
  let tmp = new Float32Array(w * h);
  for (let pass = 0; pass < 3; pass++) {
    const r = Math.max(1, Math.round(sigma / Math.sqrt(3)));
    const inv = 1 / (2 * r + 1);
    // Horizontal
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -r; x <= r; x++) {
        sum += src[row + Math.max(0, Math.min(w - 1, x))];
      }
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum * inv;
        const addX = Math.min(w - 1, x + r + 1);
        const remX = Math.max(0, x - r);
        sum += src[row + addX] - src[row + remX];
      }
    }
    // Vertical
    const dst = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) {
        sum += tmp[Math.max(0, Math.min(h - 1, y)) * w + x];
      }
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum * inv;
        const addY = Math.min(h - 1, y + r + 1);
        const remY = Math.max(0, y - r);
        sum += tmp[addY * w + x] - tmp[remY * w + x];
      }
    }
    src = dst;
  }
  return src;
}

function blendOver(dst, idx, r, g, b, a) {
  if (a <= 0.0005) return;
  const invA = 1 - a;
  dst[idx] = r * a + dst[idx] * invA;
  dst[idx + 1] = g * a + dst[idx + 1] * invA;
  dst[idx + 2] = b * a + dst[idx + 2] * invA;
  dst[idx + 3] = a + dst[idx + 3] * invA;
}

function renderMasterIcon1024() {
  const N = SIZE * SIZE;
  const buf = new Float32Array(N * 4); // premultiplied-ready straight floats [0..1]

  const tileMask = new Float32Array(N);
  const backMask = new Float32Array(N);
  const frontMask = new Float32Array(N);

  const backCurve = filletPolyline(
    [tl(474, 716), tl(310, 716), tl(310, 308), tl(632, 614)],
    68
  );
  const frontCurve = filletPolyline(
    [tl(550, 308), tl(714, 308), tl(714, 716), tl(392, 410)],
    68
  );

  // Pass 1: Compute exact analytical SDF masks
  const backDist = new Float32Array(N);
  const frontDist = new Float32Array(N);
  const tileDist = new Float32Array(N);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const idx = y * SIZE + x;
      const td = sdfRoundRect(x + 0.5, y + 0.5, 100, 100, 824, 824, 186);
      tileDist[idx] = td;
      tileMask[idx] = 1 - smoothstep(-0.75, 0.75, td);

      const bd = distToCurve(x + 0.5, y + 0.5, backCurve) - 42;
      backDist[idx] = bd;
      backMask[idx] = 1 - smoothstep(-0.75, 0.75, bd);

      const fd = distToCurve(x + 0.5, y + 0.5, frontCurve) - 42;
      frontDist[idx] = fd;
      frontMask[idx] = 1 - smoothstep(-0.75, 0.75, fd);
    }
  }

  // Pass 2: Blur drop shadows
  const tileShadowBlur = boxBlur3x(tileMask, SIZE, SIZE, 36);
  const backShadowBlur = boxBlur3x(backMask, SIZE, SIZE, 24);
  const frontShadowBlur = boxBlur3x(frontMask, SIZE, SIZE, 28);

  const tileGradStart = tl(140, 890);
  const tileGradEnd = tl(890, 130);
  const tileStops = [
    { loc: 0.0, c: [0.0, 0.9, 0.69, 1.0] },
    { loc: 0.52, c: [0.0, 0.6, 1.0, 1.0] },
    { loc: 1.0, c: [0.23, 0.36, 0.86, 1.0] }
  ];
  const radialCenter = { x: 100 + 824 * 0.24, y: SIZE - (100 + 824 * 0.84) }; // tl(297.76, 792.16)
  const radialR = 824 * 0.78;

  const backGradStart = tl(300, 720);
  const backGradEnd = tl(620, 310);
  const backStops = [
    { loc: 0.0, c: [0.76, 0.98, 1.0, 0.95] },
    { loc: 1.0, c: [0.52, 0.92, 0.99, 0.9] }
  ];

  const frontGradStart = tl(720, 740);
  const frontGradEnd = tl(400, 300);
  const frontStops = [
    { loc: 0.0, c: [1.0, 1.0, 1.0, 1.0] },
    { loc: 1.0, c: [0.91, 0.99, 0.98, 1.0] }
  ];

  // Pass 3: Composite layers
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const idx = y * SIZE + x;
      const pIdx = idx * 4;

      // 1. Tile drop shadow (offset dx=0, dy_TL=+16)
      const syTile = y - 16;
      if (syTile >= 0 && syTile < SIZE) {
        const sAlpha = tileShadowBlur[syTile * SIZE + x] * 0.24;
        if (sAlpha > 0) {
          buf[pIdx] = 0;
          buf[pIdx + 1] = 0;
          buf[pIdx + 2] = 0;
          buf[pIdx + 3] = sAlpha;
        }
      }

      const tm = tileMask[idx];
      if (tm > 0.0005) {
        // Build clipped tile interior color
        const tc = sampleLinearGrad(x + 0.5, y + 0.5, tileGradStart, tileGradEnd, tileStops);
        let r = tc[0];
        let g = tc[1];
        let b = tc[2];

        // Radial highlight
        const rd = Math.hypot(x + 0.5 - radialCenter.x, y + 0.5 - radialCenter.y);
        if (rd < radialR) {
          const rf = (1 - rd / radialR) * 0.36;
          r = 0.48 * rf + r * (1 - rf);
          g = 1.0 * rf + g * (1 - rf);
          b = 0.89 * rf + b * (1 - rf);
        }

        // Back ribbon shadow (offset dx=0, dy_TL=+12)
        const syBack = y - 12;
        if (syBack >= 0 && syBack < SIZE) {
          const bs = backShadowBlur[syBack * SIZE + x] * 0.28;
          if (bs > 0) {
            r = 0.02 * bs + r * (1 - bs);
            g = 0.14 * bs + g * (1 - bs);
            b = 0.36 * bs + b * (1 - bs);
          }
        }

        // Back ribbon fill + specular rim
        const bm = backMask[idx];
        if (bm > 0.0005) {
          const bc = sampleLinearGrad(x + 0.5, y + 0.5, backGradStart, backGradEnd, backStops);
          const ba = bm * bc[3];
          r = bc[0] * ba + r * (1 - ba);
          g = bc[1] * ba + g * (1 - ba);
          b = bc[2] * ba + b * (1 - ba);

          const rim = smoothstep(-2.5, -1.0, backDist[idx]) * (1 - smoothstep(-0.75, 0.75, backDist[idx]));
          const ra = rim * 0.28;
          r = 1.0 * ra + r * (1 - ra);
          g = 1.0 * ra + g * (1 - ra);
          b = 1.0 * ra + b * (1 - ra);
        }

        // Front ribbon shadow (offset dx=-4, dy_TL=+14)
        const sxFront = x + 4;
        const syFront = y - 14;
        if (sxFront >= 0 && sxFront < SIZE && syFront >= 0 && syFront < SIZE) {
          const fsAlpha = frontShadowBlur[syFront * SIZE + sxFront] * 0.34;
          if (fsAlpha > 0) {
            r = 0.01 * fsAlpha + r * (1 - fsAlpha);
            g = 0.12 * fsAlpha + g * (1 - fsAlpha);
            b = 0.35 * fsAlpha + b * (1 - fsAlpha);
          }
        }

        // Front ribbon fill + specular rim
        const fm = frontMask[idx];
        if (fm > 0.0005) {
          const fc = sampleLinearGrad(x + 0.5, y + 0.5, frontGradStart, frontGradEnd, frontStops);
          r = fc[0] * fm + r * (1 - fm);
          g = fc[1] * fm + g * (1 - fm);
          b = fc[2] * fm + b * (1 - fm);

          const rim = smoothstep(-2.5, -1.0, frontDist[idx]) * (1 - smoothstep(-0.75, 0.75, frontDist[idx]));
          const ra = rim * 0.65;
          r = 1.0 * ra + r * (1 - ra);
          g = 1.0 * ra + g * (1 - ra);
          b = 1.0 * ra + b * (1 - ra);
        }

        // Base tile inner rim stroke (3px inside edge)
        const tileRim = smoothstep(-3.8, -2.5, tileDist[idx]) * (1 - smoothstep(-0.75, 0.75, tileDist[idx]));
        if (tileRim > 0) {
          const ta = tileRim * 0.28;
          r = 1.0 * ta + r * (1 - ta);
          g = 1.0 * ta + g * (1 - ta);
          b = 1.0 * ta + b * (1 - ta);
        }

        blendOver(buf, pIdx, r, g, b, tm);
      }
    }
  }

  // Convert to straight RGBA8
  const rgba = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const p = i * 4;
    const a = Math.max(0, Math.min(1, buf[p + 3]));
    if (a > 0) {
      rgba[p] = Math.round(Math.max(0, Math.min(1, buf[p])) * 255);
      rgba[p + 1] = Math.round(Math.max(0, Math.min(1, buf[p + 1])) * 255);
      rgba[p + 2] = Math.round(Math.max(0, Math.min(1, buf[p + 2])) * 255);
      rgba[p + 3] = Math.round(a * 255);
    }
  }
  return rgba;
}

function downsampleRGBA(src, srcSize, dstSize) {
  if (srcSize === dstSize) return src;
  const dst = new Uint8Array(dstSize * dstSize * 4);
  const scale = srcSize / dstSize;
  for (let dy = 0; dy < dstSize; dy++) {
    const sy0 = Math.floor(dy * scale);
    const sy1 = Math.min(srcSize, Math.ceil((dy + 1) * scale));
    for (let dx = 0; dx < dstSize; dx++) {
      const sx0 = Math.floor(dx * scale);
      const sx1 = Math.min(srcSize, Math.ceil((dx + 1) * scale));
      let r = 0, g = 0, b = 0, a = 0, wSum = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = (sy * srcSize + sx) * 4;
          const alpha = src[idx + 3] / 255;
          r += src[idx] * alpha;
          g += src[idx + 1] * alpha;
          b += src[idx + 2] * alpha;
          a += alpha;
          wSum += 1;
        }
      }
      const dIdx = (dy * dstSize + dx) * 4;
      const avgA = a / wSum;
      dst[dIdx + 3] = Math.round(avgA * 255);
      if (a > 0) {
        dst[dIdx] = Math.round(r / a);
        dst[dIdx + 1] = Math.round(g / a);
        dst[dIdx + 2] = Math.round(b / a);
      }
    }
  }
  return dst;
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
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const master = renderMasterIcon1024();
  const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
  const pngBySize = new Map();
  for (const s of sizes) {
    const down = downsampleRGBA(master, SIZE, s);
    pngBySize.set(s, encodePNG(down, s, s));
  }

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
}
