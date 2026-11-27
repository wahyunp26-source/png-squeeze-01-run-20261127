// png-squeeze entry: lossless PNG re-encoder.
// Reads /input/<id>/image.png (1280x720 RGBA stored PNG), writes a smaller
// lossless PNG to /output/<id>/image.png. Pure Node stdlib (zlib, fs, path).
// Deterministic: every choice is a function of the input pixels only.

import { inflateSync, deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const WIDTH = 1280;
const HEIGHT = 720;
const IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008'];

// ---------- CRC-32 (PNG) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ---------- PNG decode (general: any filter, any allowed colour type) ----------
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decodePng(buf) {
  let at = 8;
  let width = 0, height = 0, colourType = 6;
  let palette = null, trns = null;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('ascii', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      colourType = data[9];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride, p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    else if (ft === 2) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    else if (ft === 3) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    else for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
      samples[o + i] = raw[src + i] + paeth(a, b, c);
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i] * 3;
      rgba[d] = palette[e]; rgba[d + 1] = palette[e + 1]; rgba[d + 2] = palette[e + 2];
      rgba[d + 3] = trns !== null && samples[i] < trns.length ? trns[samples[i]] : 255;
    }
  }
  return { rgba, width, height };
}

// ---------- PNG encode ----------
function pngOf(chunks) {
  let size = 8;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    out[at + 4] = type.charCodeAt(0); out[at + 5] = type.charCodeAt(1);
    out[at + 6] = type.charCodeAt(2); out[at + 7] = type.charCodeAt(3);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}
function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width); v.setUint32(4, height);
  d[8] = 8; d[9] = colourType;
  return d;
}

// ---------- filtering ----------
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  else if (type === 2) for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  else if (type === 3) for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  else for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev === null ? 0 : prev[i];
    const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
    out[i] = cur[i] - paeth(a, b, c);
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
const PAIRS_SEEN = new Uint32Array(65536);
let pairsStamp = 0;
function pairsOf(row) {
  pairsStamp++;
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (PAIRS_SEEN[pair] !== pairsStamp) { PAIRS_SEEN[pair] = pairsStamp; n++; }
  }
  return n;
}

// Encode one form's samples with several per-row filter strategies and keep
// the smallest zlib level 9 stream. choices: 'f0','f4','minsum','pairs','brute'.
// Returns { raw, zlibLen, zlib } of the winner (raw = filtered bytes incl.
// filter bytes, zlib = its level 9 stream, reused verbatim for the IDAT).
function encodeForm(samples, width, height, bpp, choices) {
  const stride = width * bpp;
  const rowLen = stride + 1;
  const total = height * rowLen;
  const bufs = {};
  for (const c of choices) bufs[c] = new Uint8Array(total);
  const trial = Array.from({ length: 5 }, () => new Uint8Array(rowLen));
  for (let t = 0; t < 5; t++) trial[t][0] = t;
  const wantBrute = choices.includes('brute');
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * rowLen;
    for (let t = 0; t < 5; t++) filterRow(t, cur, prev, bpp, trial[t].subarray(1));
    if (choices.includes('f0')) bufs.f0.set(trial[0], at);
    if (choices.includes('f4')) bufs.f4.set(trial[4], at);
    if (choices.includes('minsum') || choices.includes('pairs')) {
      let msBest = Infinity, msType = 0, prBest = Infinity, prType = 0;
      for (let t = 0; t < 5; t++) {
        if (choices.includes('minsum')) {
          const s = signedSum(trial[t].subarray(1));
          if (s < msBest) { msBest = s; msType = t; }
        }
        if (choices.includes('pairs')) {
          const s = pairsOf(trial[t].subarray(1));
          if (s < prBest) { prBest = s; prType = t; }
        }
      }
      if (choices.includes('minsum')) bufs.minsum.set(trial[msType], at);
      if (choices.includes('pairs')) bufs.pairs.set(trial[prType], at);
    }
    if (wantBrute) {
      const before = bufs.brute.subarray(Math.max(0, at - 32768), at);
      let best = Infinity, type = 0;
      for (let t = 0; t < 5; t++) {
        const cost = deflateSync(trial[t], before.length === 0
          ? { level: 4, memLevel: 9 }
          : { level: 4, memLevel: 9, dictionary: before }).length;
        if (cost < best) { best = cost; type = t; }
      }
      bufs.brute.set(trial[type], at);
    }
  }
  let bestRaw = null, bestLen = Infinity, bestZlib = null;
  for (const c of choices) {
    const z = deflateSync(bufs[c], { level: 9 });
    if (z.length < bestLen) { bestLen = z.length; bestRaw = bufs[c]; bestZlib = z; }
  }
  return { raw: bestRaw, zlibLen: bestLen, zlib: bestZlib };
}

// ---------- image analysis ----------
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true, grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  return { opaque, grey, colours: many ? null : counts };
}

// The one fully transparent value (grey or RGB) the image may key by tRNS
// instead of an alpha channel: every pixel opaque or that exact value at
// alpha 0, and no opaque pixel of the same value. Null when there is none.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

function paletteForm(rgba, counts, order) {
  // A colour as [r, g, b, a] whatever the platform's byte order: read back
  // from the bytes of the word, never from the word's shifts (on a
  // little-endian machine the word holds A<<24|B<<16|G<<8|R).
  const cols = [...counts.entries()].map(([word, count]) => {
    const b = new Uint8Array(Uint32Array.of(word).buffer);
    return { word, count, r: b[0], g: b[1], b: b[2], a: b[3] };
  });
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  cols.sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0, tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(cols.map((c, i) => [c.word, i]));
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  const plte = new Uint8Array(cols.length * 3);
  let transparent = 0;
  cols.forEach((c, i) => {
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(cols.slice(0, transparent), (c) => c.a);
  return { indices, plte, trns };
}

// Squeeze one image; returns the PNG bytes.
function squeeze(rgba, width, height) {
  const { opaque, grey, colours } = analyse(rgba);
  const candidates = []; // {total, png}
  const consider = (colourType, bpp, samples, plte, trns, choices) => {
    const { zlib, zlibLen } = encodeForm(samples, width, height, bpp, choices);
    const overhead = 8 + 25 + 12 + 12
      + (plte === null ? 0 : 12 + plte.length)
      + (trns === null ? 0 : 12 + trns.length);
    const total = zlibLen + overhead;
    const chunks = [['IHDR', ihdrOf(width, height, colourType)]];
    if (plte !== null) chunks.push(['PLTE', plte]);
    if (trns !== null) chunks.push(['tRNS', trns]);
    chunks.push(['IDAT', zlib]);
    chunks.push(['IEND', new Uint8Array(0)]);
    candidates.push({ total, png: pngOf(chunks) });
  };
  if (colours !== null) {
    const pc = paletteForm(rgba, colours, 'count');
    consider(3, 1, pc.indices, pc.plte, pc.trns, ['f0', 'minsum', 'brute']);
    const pl = paletteForm(rgba, colours, 'luminance');
    consider(3, 1, pl.indices, pl.plte, pl.trns, ['f0', 'minsum']);
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct, trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  consider(ct, bpp, samplesOf(rgba, ct), null, trns, ['f0', 'f4', 'minsum', 'pairs', 'brute']);
  let best = candidates[0];
  for (const c of candidates) if (c.total < best.total) best = c;
  return best.png;
}

// ---------- main ----------
for (const id of IDS) {
  const input = join(INPUT_DIR, id, 'image.png');
  const { rgba, width, height } = decodePng(readFileSync(input));
  if (width !== WIDTH || height !== HEIGHT) throw new Error(id + ' is not ' + WIDTH + 'x' + HEIGHT);
  const out = squeeze(rgba, width, height);
  const dir = join(OUTPUT_DIR, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'image.png'), out);
}
