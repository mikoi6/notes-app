/* 生成桌面版图标：icon.png(256) + icon.ico(多尺寸)
 * 不依赖任何图形库 —— 自己光栅化（4x4 超采样做抗锯齿），自己写 PNG 和 ICO 字节。
 * 用法：node gen-icon.js
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

/* ---------- 形状判定 ---------- */
const dist = (x, y, cx, cy) => Math.hypot(x - cx, y - cy);

function inRoundRect(x, y, rx, ry, w, h, r) {
  if (x < rx || x > rx + w || y < ry || y > ry + h) return false;
  const L = rx + r, R = rx + w - r, T = ry + r, B = ry + h - r;
  if (x < L && y < T) return dist(x, y, L, T) <= r;
  if (x > R && y < T) return dist(x, y, R, T) <= r;
  if (x > R && y > B) return dist(x, y, R, B) <= r;
  if (x < L && y > B) return dist(x, y, L, B) <= r;
  return true;
}

function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];

/* ---------- 单个子采样点的颜色 ---------- */
const ORANGE_TOP = [245, 158, 42];
const ORANGE_BOT = [219, 106, 8];
const PAPER = [255, 252, 245];
const FOLD = [240, 228, 205];
const LINE = [198, 184, 162];
const SHADOW = [90, 50, 0];

function sampleColor(x, y) {
  // 底：橙色圆角方块 + 垂直渐变
  if (inRoundRect(x, y, 8, 8, 240, 240, 58)) {
    let col = mix(ORANGE_TOP, ORANGE_BOT, Math.min(1, Math.max(0, (y - 8) / 240)));

    const nx = 58, ny = 62, nw = 140, nh = 132, fold = 40;
    const paper = [[nx, ny], [nx + nw - fold, ny], [nx + nw, ny + fold], [nx + nw, ny + nh], [nx, ny + nh]];
    const shadowPoly = paper.map(p => [p[0], p[1] + 4]);

    if (inPoly(x, y, shadowPoly) && !inPoly(x, y, paper)) {
      // 纸的投影：往下偏 4，只在露出部分叠一层半透明深色
      col = mix(col, SHADOW, 0.15);
    }
    if (inPoly(x, y, paper)) {
      col = PAPER;
      const corner = [[nx + nw - fold, ny], [nx + nw - fold, ny + fold], [nx + nw, ny + fold]];
      if (inPoly(x, y, corner)) col = FOLD;
      // 三条文字线
      const lines = [[nx + 20, ny + 30, 78], [nx + 20, ny + 56, 100], [nx + 20, ny + 82, 70]];
      for (const [lx, ly, lw] of lines) {
        if (x >= lx && x <= lx + lw && y >= ly && y <= ly + 9) { col = LINE; break; }
      }
    }
    return col;
  }
  return null; // 透明
}

/* ---------- 渲染到 RGBA ---------- */
function render(size) {
  const SS = 4;                       // 超采样倍数
  const scale = size / 256;
  const buf = Buffer.alloc(size * size * 4);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / scale;
          const y = (py + (sy + 0.5) / SS) / scale;
          const c = sampleColor(x, y);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      // 用覆盖到的子样本做平均，避免边缘发黑
      const cov = a / 255;
      buf[i] = cov ? Math.round(r / cov) : 0;
      buf[i + 1] = cov ? Math.round(g / cov) : 0;
      buf[i + 2] = cov ? Math.round(b / cov) : 0;
      buf[i + 3] = Math.round(a / n);
    }
  }
  return buf;
}

/* ---------- PNG 编码 ---------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function toPNG(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type: RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  // 每行前面加一个 filter 字节 0
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- ICO 封装（每帧存 PNG，Vista+ 原生支持） ---------- */
function toICO(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = 6 + frames.length * 16;
  for (const f of frames) {
    const e = Buffer.alloc(16);
    e[0] = f.size >= 256 ? 0 : f.size;
    e[1] = f.size >= 256 ? 0 : f.size;
    e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4);   // planes
    e.writeUInt16LE(32, 6);  // bpp
    e.writeUInt32LE(f.png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += f.png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...frames.map(f => f.png)]);
}

/* ---------- 跑 ---------- */
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const frames = SIZES.map(size => ({ size, png: toPNG(size, render(size)) }));

const outPng = path.join(__dirname, 'icon.png');
const outIco = path.join(__dirname, 'icon.ico');
fs.writeFileSync(outPng, frames[frames.length - 1].png);
fs.writeFileSync(outIco, toICO(frames));

console.log('icon.png', fs.statSync(outPng).size, 'bytes');
console.log('icon.ico', fs.statSync(outIco).size, 'bytes', '(' + SIZES.join('/') + ')');
