/**
 * gif.js — dependency-free GIF89a encoder with transparent background.
 *
 * - Global palette built with median-cut quantization (<= 255 colors + 1 transparent slot)
 * - Full-frame LZW compression, looping via NETSCAPE2.0
 * - Works in browsers and Node (>= 18) — only needs Uint8Array / Uint8ClampedArray
 */

/** Quantize RGBA frames into a shared palette (median cut). */
function buildPalette(frames, maxColors) {
  const hist = new Map();
  const step = 3; // sample every 3rd pixel per frame
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i += 4 * step) {
      if (frame[i + 3] < 128) continue;
      // 5-bit per channel buckets keep the color count manageable
      const key = ((frame[i] >> 3) << 10) | ((frame[i + 1] >> 3) << 5) | (frame[i + 2] >> 3);
      const cur = hist.get(key);
      if (cur) cur.n++;
      else hist.set(key, { r: frame[i], g: frame[i + 1], b: frame[i + 2], n: 1 });
    }
  }
  let colors = [...hist.values()];
  if (colors.length === 0) colors = [{ r: 255, g: 255, b: 255, n: 1 }];

  const pool = [colors];
  const stats = (list) => {
    const min = [255, 255, 255];
    const max = [0, 0, 0];
    let total = 0;
    for (const p of list) {
      const v = [p.r, p.g, p.b];
      for (let c = 0; c < 3; c++) {
        if (v[c] < min[c]) min[c] = v[c];
        if (v[c] > max[c]) max[c] = v[c];
      }
      total += p.n;
    }
    return { min, max, total };
  };
  while (pool.length < maxColors) {
    // pick the box with the largest (range * population) score that can still split
    let best = -1;
    let bestScore = -1;
    let bestAxis = 0;
    for (let i = 0; i < pool.length; i++) {
      const list = pool[i];
      if (list.length < 2) continue;
      const s = stats(list);
      let axis = 0;
      let range = 0;
      for (let c = 0; c < 3; c++) {
        const r = s.max[c] - s.min[c];
        if (r > range) {
          range = r;
          axis = c;
        }
      }
      const score = range * Math.log2(1 + s.total);
      if (score > bestScore) {
        bestScore = score;
        best = i;
        bestAxis = axis;
      }
    }
    if (best < 0) break;
    const list = [...pool[best]];
    const axisKey = "rgb"[bestAxis];
    list.sort((a, b) => a[axisKey] - b[axisKey]);
    let acc = 0;
    const half = stats(list).total / 2;
    let cut = 1;
    for (let i = 0; i < list.length; i++) {
      acc += list[i].n;
      if (acc >= half) {
        cut = Math.max(1, Math.min(list.length - 1, i + 1));
        break;
      }
    }
    pool.splice(best, 1, list.slice(0, cut), list.slice(cut));
  }

  const palette = pool.map((list) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (const p of list) {
      r += p.r * p.n;
      g += p.g * p.n;
      b += p.b * p.n;
      n += p.n;
    }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  });
  while (palette.length < maxColors) palette.push([0, 0, 0]);
  return palette;
}

function makeMapper(palette) {
  const cache = new Map();
  return (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const dr = r - p[0];
      const dg = g - p[1];
      const db = b - p[2];
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
        if (d === 0) break;
      }
    }
    cache.set(key, best);
    return best;
  };
}

class ByteWriter {
  constructor() {
    this.bytes = [];
  }
  byte(b) {
    this.bytes.push(b & 0xff);
  }
  word(w) {
    this.bytes.push(w & 0xff, (w >> 8) & 0xff);
  }
  bytesOf(arr) {
    for (const b of arr) this.bytes.push(b & 0xff);
  }
  string(s) {
    for (let i = 0; i < s.length; i++) this.bytes.push(s.charCodeAt(i) & 0xff);
  }
  get length() {
    return this.bytes.length;
  }
  toUint8Array() {
    return Uint8Array.from(this.bytes);
  }
}

/** LZW-compress an index stream with GIF's minimum code size 8. Returns sub-blocked bytes. */
function lzwEncode(indices) {
  const out = [];
  let bitBuf = 0;
  let bitCount = 0;
  let codeSize = 9;
  let nextCode = 258;
  let dict = new Map();

  const emit = (code) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  const clearTable = () => {
    dict = new Map();
    nextCode = 258;
    codeSize = 9;
  };

  emit(256); // clear
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (nextCode < 4096) {
      dict.set(key, nextCode);
      nextCode++;
      // The decoder adds its entry one code later, so widen only once
      // nextCode exceeds the current 2^codeSize range.
      if (nextCode > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(256); // table full: tell the decoder to reset
      clearTable();
    }
    prefix = k;
  }
  emit(prefix);
  emit(257); // end of information
  if (bitCount > 0) out.push(bitBuf & 0xff);

  // pack into sub-blocks of at most 255 bytes, ending with a 0-byte
  const blocks = [];
  for (let i = 0; i < out.length; i += 255) {
    const chunk = out.slice(i, i + 255);
    blocks.push(chunk.length, ...chunk);
  }
  blocks.push(0);
  return blocks;
}

/**
 * @param {object} opts
 * @param {number} opts.width
 * @param {number} opts.height
 * @param {Uint8ClampedArray[]} opts.frames RGBA pixels, width*height*4 each
 * @param {number} [opts.delayMs=80] frame delay
 * @param {number} [opts.loop=0] 0 = loop forever
 * @returns {Uint8Array}
 */
export function encodeGIF({ width, height, frames, delayMs = 80, loop = 0 }) {
  const palette = buildPalette(frames, 255); // index 255 stays free for transparency
  const map = makeMapper(palette);
  const w = new ByteWriter();

  w.string("GIF89a");
  w.word(width);
  w.word(height);
  w.byte(0x80 | (7 << 4) | 7); // global color table, 8 bits per channel, 256 entries
  w.byte(0); // background color index
  w.byte(0); // aspect ratio
  for (let i = 0; i < 256; i++) {
    const p = palette[i] || [0, 0, 0];
    w.byte(p[0]);
    w.byte(p[1]);
    w.byte(p[2]);
  }

  // looping extension
  w.byte(0x21);
  w.byte(0xff);
  w.byte(0x0b);
  w.string("NETSCAPE2.0");
  w.byte(0x03);
  w.byte(0x01);
  w.word(loop);
  w.byte(0);

  const delay = Math.max(1, Math.round(delayMs / 10));
  for (const frame of frames) {
    const indices = new Uint8Array(width * height);
    for (let p = 0, q = 0; p < indices.length; p++, q += 4) {
      if (frame[q + 3] < 128) {
        indices[p] = 255;
      } else {
        indices[p] = map(frame[q], frame[q + 1], frame[q + 2]);
      }
    }
    // graphic control extension (disposal=restore background, transparent index 255)
    w.byte(0x21);
    w.byte(0xf9);
    w.byte(0x04);
    w.byte((2 << 2) | 0x01);
    w.word(delay);
    w.byte(255);
    w.byte(0);

    // image descriptor (full frame, no local palette, no interlace)
    w.byte(0x2c);
    w.word(0);
    w.word(0);
    w.word(width);
    w.word(height);
    w.byte(0);

    w.byte(8); // LZW minimum code size
    w.bytesOf(lzwEncode(indices));
  }
  w.byte(0x3b); // trailer
  return w.toUint8Array();
}
