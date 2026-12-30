// Builds web-ready moon terrain assets from NASA's CGI Moon Kit (SVS 4720):
//   ldem_4_uint.tif         — LOLA elevation, 1440x720 uint16, uncompressed
//   lroc_color_poles_2k.tif — LROC WAC color mosaic, 2048x1024 RGB, LZW
// Outputs into public/assets/terrain/:
//   moon_height.bin  — raw little-endian uint16 DEM (elevation = v*0.5 - 10000 m)
//   moon_color.png   — equirect color, north up, centered on 0° lon
//   moon_normal.png  — tangent-space normals derived from the DEM
// Usage: node tools/build-moon-assets.mjs <dir-with-tifs>
import { readFileSync, writeFileSync } from 'node:fs';
import { zlibSync } from 'fflate';
import { join } from 'node:path';

const SRC = process.argv[2] || '/tmp/moon';
const OUT = new URL('../public/assets/terrain/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

// ---------- minimal TIFF reader ----------
const TSIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8 };
function readTiff(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint16(0, true) !== 0x4949) throw new Error('not little-endian TIFF');
  const ifdOff = dv.getUint32(4, true);
  const n = dv.getUint16(ifdOff, true);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const e = ifdOff + 2 + i * 12;
    entries.push({
      tag: dv.getUint16(e, true),
      type: dv.getUint16(e + 2, true),
      count: dv.getUint32(e + 4, true),
      valueOff: e + 8,          // inline value bytes live here when <=4
      valuePtr: dv.getUint32(e + 8, true), // or pointer to data
    });
  }
  const byTag = Object.fromEntries(entries.map((e) => [e.tag, e]));
  // absolute offset of a tag's data (inline-aware)
  function dataOff(t) {
    return t.count * TSIZE[t.type] > 4 ? t.valuePtr : t.valueOff;
  }
  function num(tag, dflt) {
    const t = byTag[tag];
    if (!t) return dflt;
    const o = dataOff(t);
    if (t.type === 3) return dv.getUint16(o, true);
    if (t.type === 4) return dv.getUint32(o, true);
    return dv.getUint32(o, true);
  }
  function arr(tag) { // LONG arrays (strip offsets/counts)
    const t = byTag[tag];
    const out = [];
    const o = dataOff(t);
    for (let i = 0; i < t.count; i++) out.push(dv.getUint32(o + i * 4, true));
    return out;
  }
  return {
    dv, buf,
    W: num(256), H: num(257),
    bps: byTag[258] ? arr(258) : null,
    samples: num(277, 1),
    compression: num(259, 1),
    photometric: num(262, 1),
    stripOffsets: arr(273),
    stripCounts: arr(279),
    predictor: num(317, 1),
  };
}

// ---------- TIFF LZW decode (MSB-first, TIFF variant) ----------
function lzwDecode(data) {
  const out = [];
  let dict = new Map();
  let next = 258, bitPos = 0, prev = null;
  const CLEAR = 256, EOI = 257;
  const readCode = (width) => {
    let code = 0;
    for (let i = 0; i < width; i++) {
      const byte = data[(bitPos + i) >> 3];
      code = (code << 1) | ((byte >> (7 - ((bitPos + i) & 7))) & 1);
    }
    bitPos += width;
    return code;
  };
  let width = 9;
  const reset = () => {
    dict = new Map();
    next = 258; width = 9;
    for (let i = 0; i < 256; i++) dict.set(i, [i]);
  };
  reset();
  while (bitPos < data.length * 8) {
    const code = readCode(width);
    if (code === EOI) break;
    if (code === CLEAR) { reset(); prev = null; continue; }
    let str;
    if (dict.has(code)) str = dict.get(code);
    else if (code === next && prev) str = prev.concat(prev[0]);
    else throw new Error('LZW corrupt stream');
    for (const b of str) out.push(b);
    if (prev) {
      dict.set(next++, prev.concat(str[0]));
      // TIFF bumps code width one entry earlier than GIF
      if (next === (1 << width) - 1 && width < 12) width++;
    }
    prev = str;
  }
  return Uint8Array.from(out);
}

// ---------- PNG encoder ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(w, h, rgb) { // rgb: Uint8Array w*h*3
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Buffer.from(zlibSync(raw, { level: 9 }))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function stripData(t, buf) {
  if (t.compression === 1) {
    return Buffer.concat(t.stripOffsets.map((o, i) => buf.subarray(o, o + t.stripCounts[i])));
  }
  if (t.compression === 5) {
    return Buffer.concat(t.stripOffsets.map((o, i) =>
      Buffer.from(lzwDecode(buf.subarray(o, o + t.stripCounts[i])))));
  }
  throw new Error('unsupported compression ' + t.compression);
}

// ---------- decode height (uint16 uncompressed) ----------
let dem;
{
  const buf = readFileSync(join(SRC, 'ldem_4_uint.tif'));
  const t = readTiff(buf);
  console.log('ldem:', t.W, 'x', t.H, 'compression', t.compression, 'samples', t.samples, 'bps', t.bps);
  if (t.compression !== 1 || t.samples !== 1) throw new Error('expected uncompressed single-sample DEM');
  const raw = stripData(t, buf);
  const expected = t.W * t.H * 2;
  if (raw.length !== expected) throw new Error(`DEM size ${raw.length} != ${expected}`);
  writeFileSync(join(OUT, 'moon_height.bin'), raw);
  let mn = Infinity, mx = -Infinity, sum = 0;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (let i = 0; i < t.W * t.H; i++) {
    const v = dv.getUint16(i * 2, true);
    if (v < mn) mn = v; if (v > mx) mx = v; sum += v;
  }
  console.log(`height raw range ${mn}..${mx} -> elev ${(mn * 0.5 - 10000).toFixed(0)}m..${(mx * 0.5 - 10000).toFixed(0)}m, mean ${((sum / (t.W * t.H)) * 0.5 - 10000).toFixed(0)}m`);
  dem = { w: t.W, h: t.H, dv: new DataView(raw.buffer, raw.byteOffset, raw.byteLength) };
}

// ---------- decode color (LZW RGB) ----------
{
  const buf = readFileSync(join(SRC, 'lroc_color_poles_2k.tif'));
  const t = readTiff(buf);
  console.log('color:', t.W, 'x', t.H, 'compression', t.compression, 'samples', t.samples, 'bps', t.bps);
  const raw = stripData(t, buf);
  const px = t.W * t.H;
  const expected = px * t.samples;
  if (raw.length < expected) throw new Error(`color decoded ${raw.length} < ${expected}`);
  // Predictor=2: horizontal differencing, per row, stride = samplesPerPixel
  const pred = t.predictor || 1;
  if (pred === 2) {
    const bpp = t.samples;
    for (let y = 0; y < t.H; y++) {
      const row = y * t.W * bpp;
      for (let i = bpp; i < t.W * bpp; i++) {
        raw[row + i] = (raw[row + i] + raw[row + i - bpp]) & 0xff;
      }
    }
  }
  const rgb = new Uint8Array(px * 3);
  if (t.samples === 3) rgb.set(raw.subarray(0, expected));
  else if (t.samples === 4) for (let i = 0; i < px; i++) rgb.set(raw.subarray(i * 4, i * 4 + 3), i * 3);
  else if (t.samples === 1) for (let i = 0; i < px; i++) { rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = raw[i]; }
  writeFileSync(join(OUT, 'moon_color.png'), encodePNG(t.W, t.H, rgb));
  console.log('moon_color.png written', t.W, 'x', t.H);
}

// ---------- normal map from DEM ----------
{
  const { w: W, h: H, dv } = dem;
  const elev = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) elev[i] = dv.getUint16(i * 2, true) * 0.5 - 10000;
  const rgb = new Uint8Array(W * H * 3);
  const strength = 2.2;
  const mPerPx = (2 * Math.PI * 1737400) / W; // ~7583 m/px lon at equator... adjust below
  // 4 px/deg -> 0.25 deg/px; arc = R * dlon(rad) * cos(lat); use equator value
  const degPerPx = 360 / W;
  const mPerPxEq = 1737400 * (degPerPx * Math.PI / 180);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const xm = (x - 1 + W) % W, xp = (x + 1) % W;
      const ym = (y - 1 + H) % H, yp = (y + 1) % H;
      const dx = (elev[y * W + xp] - elev[y * W + xm]) * 0.5 / mPerPxEq;
      const dy = (elev[yp * W + x] - elev[ym * W + x]) * 0.5 / mPerPxEq;
      const sx = dx * strength, sy = dy * strength;
      let nx = -sx, ny = sy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      const i3 = (y * W + x) * 3;
      rgb[i3] = ((nx / l) * 0.5 + 0.5) * 255;
      rgb[i3 + 1] = ((ny / l) * 0.5 + 0.5) * 255;
      rgb[i3 + 2] = ((nz / l) * 0.5 + 0.5) * 255;
    }
  }
  writeFileSync(join(OUT, 'moon_normal.png'), encodePNG(W, H, rgb));
  console.log('moon_normal.png written', W, 'x', H);
}
console.log('done ->', OUT);
