/**
 * emoji-fx.js — offline "photo → Apple-emoji-style 3D sticker" pipeline.
 *
 * Steps (all local, no API keys):
 *   1. U²-Net-p (onnxruntime-web, vendored) segments the person → soft alpha mask
 *      (+ square crop that hugs the subject); a border flood-fill mask is the fallback
 *   2. soften + k-means palette quantization + studio lighting → glossy "3D toy" colours
 *   3. thick white die-cut outline, soft drop shadow, gloss highlight, sparkles
 *
 * Output is a transparent canvas (560×560) ready for PNG export or animation.
 */

import { SEG_SIZE, segmentSubject } from "./cutout.js";

export const STICKER_SIZE = 560;
export const SUBJECT_SIZE = 440;
export const SUBJECT_OFFSET = (STICKER_SIZE - SUBJECT_SIZE) / 2;

export const DEFAULT_PROMPT =
  "Turn my selfie into a dynamic Apple-emoji-style 3D sticker. Keep my outfit, pose and expression; the rest goes full emoji — glossy vinyl-toy shading, soft studio light, thick white die-cut border, transparent background.";

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}

function newCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function dist2(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

/* ------------------------------------------------------------------ */
/* 1. foreground mask                                                  */
/* ------------------------------------------------------------------ */

function estimateBackground(rgba, w, h) {
  // median colour of the four corners (subject usually does not own a corner)
  const pts = [];
  const k = Math.max(4, Math.floor(Math.min(w, h) * 0.06));
  const corners = [
    [0, 0],
    [w - k, 0],
    [0, h - k],
    [w - k, h - k],
  ];
  for (const [cx, cy] of corners) {
    for (let y = cy; y < cy + k; y += 2) {
      for (let x = cx; x < cx + k; x += 2) {
        const i = (y * w + x) * 4;
        pts.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
      }
    }
  }
  const med = (c) => {
    const v = pts.map((p) => p[c]).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };
  return [med(0), med(1), med(2)];
}

function floodBackground(rgba, w, h, localTol, globalTol) {
  const [br, bg, bb] = estimateBackground(rgba, w, h);
  const gTol2 = globalTol * globalTol;
  const lTol2 = localTol * localTol;
  const isBg = new Uint8Array(w * h);
  const stack = [];

  const trySeed = (x, y) => {
    const p = y * w + x;
    if (isBg[p]) return;
    const i = p * 4;
    if (dist2(rgba[i], rgba[i + 1], rgba[i + 2], br, bg, bb) < gTol2) {
      isBg[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < w; x++) {
    trySeed(x, 0);
    trySeed(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    trySeed(0, y);
    trySeed(w - 1, y);
  }

  while (stack.length) {
    const p = stack.pop();
    const x = p % w;
    const y = (p - x) / w;
    const i = p * 4;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const visit = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
      const q = ny * w + nx;
      if (isBg[q]) return;
      const j = q * 4;
      const nr = rgba[j];
      const ng = rgba[j + 1];
      const nb = rgba[j + 2];
      if (dist2(r, g, b, nr, ng, nb) > lTol2) return;
      if (dist2(br, bg, bb, nr, ng, nb) > gTol2) return;
      isBg[q] = 1;
      stack.push(q);
    };
    visit(x + 1, y);
    visit(x - 1, y);
    visit(x, y + 1);
    visit(x, y - 1);
  }
  return isBg;
}

function largestComponent(mask, w, h) {
  const label = new Int32Array(w * h);
  let bestLabel = 0;
  let bestSize = 0;
  let cur = 0;
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue;
    cur++;
    let size = 0;
    label[start] = cur;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      size++;
      const x = p % w;
      const y = (p - x) / w;
      const push = (q) => {
        if (q < 0 || q >= mask.length || label[q] || !mask[q]) return;
        label[q] = cur;
        stack.push(q);
      };
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (y > 0) push(p - w);
      if (y < h - 1) push(p + w);
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = cur;
    }
  }
  const out = new Uint8Array(mask.length);
  if (!bestLabel) return out;
  for (let p = 0; p < mask.length; p++) out[p] = label[p] === bestLabel ? 1 : 0;
  return out;
}

/** Separable box blur for a single-channel Float32Array. */
function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const len = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / len;
      const add = src[y * w + Math.min(w - 1, x + r + 1)];
      const sub = src[y * w + Math.max(0, x - r)];
      acc += add - sub;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / len;
      const add = tmp[Math.min(h - 1, y + r + 1) * w + x];
      const sub = tmp[Math.max(0, y - r) * w + x];
      acc += add - sub;
    }
  }
  return out;
}

/**
 * Clean a binary foreground mask: keep the largest blob, fill interior holes,
 * then feather the edge. Returns feathered alpha 0..1.
 */
function cleanMask(bin, w, h, feather = 1) {
  const comp = largestComponent(bin, w, h);
  // fill interior holes (pixels enclosed by the subject)
  const outside = new Uint8Array(w * h);
  const stack = [];
  const seedOut = (p) => {
    if (outside[p] || comp[p]) return;
    outside[p] = 1;
    stack.push(p);
  };
  for (let x = 0; x < w; x++) {
    seedOut(x);
    seedOut((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seedOut(y * w);
    seedOut(y * w + w - 1);
  }
  while (stack.length) {
    const p = stack.pop();
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) seedOut(p - 1);
    if (x < w - 1) seedOut(p + 1);
    if (y > 0) seedOut(p - w);
    if (y < h - 1) seedOut(p + w);
  }
  const filled = new Float32Array(w * h);
  for (let i = 0; i < filled.length; i++) filled[i] = outside[i] ? 0 : 1;
  return feather > 0 ? boxBlur(filled, w, h, feather) : filled;
}

/** Heuristic border flood-fill mask (fallback when the segmentation model is unavailable). */
export function buildMask(rgba, w, h) {
  const bg = floodBackground(rgba, w, h, 21, 130);
  let fg = new Uint8Array(w * h);
  for (let p = 0; p < fg.length; p++) fg[p] = bg[p] ? 0 : 1;
  fg = largestComponent(fg, w, h);

  // smooth the silhouette: blur + threshold twice, then feather
  let f = Float32Array.from(fg);
  f = boxBlur(f, w, h, 2);
  for (let i = 0; i < f.length; i++) f[i] = f[i] > 0.5 ? 1 : 0;
  f = boxBlur(f, w, h, 2);
  for (let i = 0; i < f.length; i++) f[i] = f[i] > 0.5 ? 1 : 0;
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = f[i];
  return cleanMask(bin, w, h, 1); // feathered alpha, 0..1
}

/* ------------------------------------------------------------------ */
/* 2. emoji colours                                                    */
/* ------------------------------------------------------------------ */

function rgbToHsv(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, max ? d / max : 0, max];
}

function hsvToRgb(h, s, v) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r;
  let g;
  let b;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function boostColor(r, g, b, satMul, valMul) {
  const [h, s, v] = rgbToHsv(r, g, b);
  return hsvToRgb(h, Math.min(1, s * satMul), Math.min(1, v * valMul));
}

function kmeans(pixels, k, iterations) {
  // deterministic k-means++ style seeding by luminance quantiles
  const sorted = [...pixels].sort(
    (a, b) => a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11 - (b[0] * 0.3 + b[1] * 0.59 + b[2] * 0.11)
  );
  let centroids = [];
  for (let i = 0; i < k; i++) {
    const c = sorted[Math.min(sorted.length - 1, Math.floor(((i + 0.5) / k) * sorted.length))];
    centroids.push([c[0], c[1], c[2]]);
  }
  for (let it = 0; it < iterations; it++) {
    const sums = centroids.map(() => [0, 0, 0, 0]);
    for (const p of pixels) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = dist2(p[0], p[1], p[2], centroids[c][0], centroids[c][1], centroids[c][2]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      const s = sums[best];
      s[0] += p[0];
      s[1] += p[1];
      s[2] += p[2];
      s[3]++;
    }
    centroids = centroids.map((c, i) => {
      const s = sums[i];
      return s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : c;
    });
  }
  return centroids;
}

/**
 * Photo → emoji colours, written into a canvas with the cut-out alpha.
 * @param {HTMLCanvasElement} crop canvas of the square crop
 * @param {Float32Array} mask   alpha 0..1 in crop coordinates
 * @param {object} opts         { palette: 12, saturation: 1.18, contrast: 1.05, gloss: 0.22 }
 */
function paintEmoji(cropCanvas, mask, opts) {
  const { palette = 12, saturation = 1.18, gloss = 0.22 } = opts;
  const w = cropCanvas.width;
  const h = cropCanvas.height;
  const cropCtx = cropCanvas.getContext("2d");
  const src = cropCtx.getImageData(0, 0, w, h);

  // soften: downscale to 230 and upscale — skin becomes plastic-smooth while eyes stay
  const small = newCanvas(230, 230);
  const sctx = small.getContext("2d");
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(cropCanvas, 0, 0, 230, 230);
  const softCanvas = newCanvas(w, h);
  const softCtx = softCanvas.getContext("2d");
  softCtx.imageSmoothingEnabled = true;
  softCtx.imageSmoothingQuality = "high";
  softCtx.drawImage(small, 0, 0, w, h);
  const soft = softCtx.getImageData(0, 0, w, h).data;

  const samples = [];
  for (let y = 0; y < h; y += 4) {
    for (let x = 0; x < w; x += 4) {
      const p = y * w + x;
      if (mask[p] < 0.6) continue;
      const i = p * 4;
      if (soft[i + 3] < 200) continue;
      samples.push([soft[i], soft[i + 1], soft[i + 2]]);
    }
  }
  const centroids = kmeans(samples, palette, 7);
  const boosted = centroids.map(([r, g, b]) => boostColor(r, g, b, saturation, 1.02));

  const outCanvas = newCanvas(w, h);
  const outCtx = outCanvas.getContext("2d");
  const out = outCtx.createImageData(w, h);
  const cache = new Map();

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const a = mask[p];
      if (a <= 0.004) continue;
      const i = p * 4;
      const r0 = soft[i];
      const g0 = soft[i + 1];
      const b0 = soft[i + 2];
      const ckey = ((r0 >> 3) << 10) | ((g0 >> 3) << 5) | (b0 >> 3);
      let col = cache.get(ckey);
      if (!col) {
        let best = 0;
        let bestD = Infinity;
        for (let c = 0; c < centroids.length; c++) {
          const d = dist2(r0, g0, b0, centroids[c][0], centroids[c][1], centroids[c][2]);
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        col = boosted[best];
        cache.set(ckey, col);
      }
      let r = col[0];
      let g = col[1];
      let b = col[2];

      // studio lighting: key light top-left, cool shadow bottom-right
      const nx = x / (w - 1);
      const ny = y / (h - 1);
      const lit = Math.exp(-((nx - 0.33) ** 2 + (ny - 0.24) ** 2) / (2 * 0.24 ** 2));
      const shade = Math.exp(-((nx - 0.74) ** 2 + (ny - 0.88) ** 2) / (2 * 0.3 ** 2));
      const lift = 1 + gloss * lit;
      const dark = 1 - 0.26 * shade;
      r = Math.min(255, r * lift * dark + 255 * gloss * 0.35 * lit);
      g = Math.min(255, g * lift * dark + 255 * gloss * 0.35 * lit);
      b = Math.min(255, b * lift * dark + 255 * gloss * 0.35 * lit);

      out.data[i] = r;
      out.data[i + 1] = g;
      out.data[i + 2] = b;
      out.data[i + 3] = Math.round(a * 255);
    }
  }
  outCtx.putImageData(out, 0, 0);
  return outCanvas;
}

/* ------------------------------------------------------------------ */
/* 3. sticker composition                                              */
/* ------------------------------------------------------------------ */

function drawSparkle(ctx, cx, cy, r, color = "rgba(255,255,255,0.95)") {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const b = a + Math.PI / 4;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    ctx.lineTo(Math.cos(b) * r * 0.28, Math.sin(b) * r * 0.28);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Foreground bbox (in original image px) from a square SEG_SIZE mask. */
function boxFromSegment(seg, iw, ih) {
  const w = SEG_SIZE;
  const h = SEG_SIZE;
  let x0 = w, y0 = h, x1 = -1, y1 = -1, count = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (seg[y * w + x] > 0.5) {
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (!count) return null;
  const kx = iw / w;
  const ky = ih / h;
  return { x: x0 * kx, y: y0 * ky, w: (x1 - x0 + 1) * kx, h: (y1 - y0 + 1) * ky, fill: count / (w * h) };
}

/** Resample a SEG_SIZE segmentation mask into a SUBJECT_SIZE crop mask, then clean it. */
function maskFromSegment(seg, sx, sy, side, iw, ih) {
  const m = newCanvas(SEG_SIZE, SEG_SIZE);
  const mctx = m.getContext("2d");
  const md = mctx.createImageData(SEG_SIZE, SEG_SIZE);
  for (let i = 0; i < seg.length; i++) {
    md.data[i * 4] = 255;
    md.data[i * 4 + 1] = 255;
    md.data[i * 4 + 2] = 255;
    md.data[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, seg[i])) * 255);
  }
  mctx.putImageData(md, 0, 0);

  const out = newCanvas(SUBJECT_SIZE, SUBJECT_SIZE);
  const octx = out.getContext("2d", { willReadFrequently: true });
  octx.imageSmoothingEnabled = true;
  const scale = SEG_SIZE / iw; // seg is a square stretch of the whole frame
  octx.drawImage(
    m,
    sx * scale,
    sy * (SEG_SIZE / ih),
    side * scale,
    side * (SEG_SIZE / ih),
    0,
    0,
    SUBJECT_SIZE,
    SUBJECT_SIZE
  );
  const a = octx.getImageData(0, 0, SUBJECT_SIZE, SUBJECT_SIZE).data;
  const bin = new Uint8Array(SUBJECT_SIZE * SUBJECT_SIZE);
  for (let i = 0; i < bin.length; i++) bin[i] = a[i * 4 + 3] > 128 ? 1 : 0;
  return cleanMask(bin, SUBJECT_SIZE, SUBJECT_SIZE, 1);
}

/**
 * Detect the rough subject bounding box on a small whole-frame preview, so the
 * square crop follows the person instead of blindly cutting the centre.
 * Returns null when the foreground fills the frame (close-up) or is too small.
 */
export function subjectBox(img) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const s = Math.min(200 / iw, 200 / ih);
  const pw = Math.max(8, Math.round(iw * s));
  const ph = Math.max(8, Math.round(ih * s));
  const pv = newCanvas(pw, ph);
  const pctx = pv.getContext("2d", { willReadFrequently: true });
  pctx.drawImage(img, 0, 0, pw, ph);
  const mask = buildMask(pctx.getImageData(0, 0, pw, ph).data, pw, ph);
  let x0 = pw, y0 = ph, x1 = -1, y1 = -1, count = 0;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      if (mask[y * pw + x] > 0.5) {
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const fill = count / (pw * ph);
  if (count === 0 || fill < 0.015 || fill > 0.85) return null;
  const k = 1 / s;
  return { x: x0 * k, y: y0 * k, w: (x1 - x0 + 1) * k, h: (y1 - y0 + 1) * k, fill };
}

/**
 * @param {HTMLImageElement|HTMLCanvasElement} img
 * @param {object} [opts]
 * @param {number} [opts.cropX=0.5] horizontal crop anchor 0..1
 * @param {number} [opts.cropY=0.5] vertical crop anchor 0..1
 * @param {number} [opts.palette=16] colour plate count
 * @param {number} [opts.saturation=1.18] colour saturation multiplier
 * @param {number} [opts.gloss=0.22] key-light strength
 * @param {boolean} [opts.sparkles=true] draw emoji sparkles
 * @returns {Promise<{ canvas: HTMLCanvasElement, subject: HTMLCanvasElement }>}
 */
export async function makeSticker(img, opts = {}) {
  const {
    cropX = 0.5,
    cropY = 0.5,
    palette = 16,
    saturation = 1.18,
    gloss = 0.22,
    sparkles = true,
    outline = 16,
  } = opts;

  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;

  // 1) person segmentation (u2netp); null → heuristic fallback below
  const seg = await segmentSubject(img);
  const box = (seg && boxFromSegment(seg, iw, ih)) || subjectBox(img);
  const minSide = Math.min(iw, ih);
  let side, sx, sy;
  if (box) {
    // square crop that hugs the detected subject (whole body, head to waist)
    side = Math.min(minSide, Math.max(box.w, box.h) * 1.34);
    side = Math.max(side, minSide * 0.5);
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    sx = Math.max(0, Math.min(iw - side, cx - side / 2 + (cropX - 0.5) * side));
    sy = Math.max(0, Math.min(ih - side, cy - side / 2 + (cropY - 0.5) * side));
  } else {
    side = minSide;
    sx = Math.max(0, Math.min(iw - side, cropX * iw - side / 2));
    sy = Math.max(0, Math.min(ih - side, cropY * ih - side / 2));
  }

  const crop = newCanvas(SUBJECT_SIZE, SUBJECT_SIZE);
  const cctx = crop.getContext("2d", { willReadFrequently: true });
  cctx.drawImage(img, sx, sy, side, side, 0, 0, SUBJECT_SIZE, SUBJECT_SIZE);

  let mask;
  if (seg) {
    mask = maskFromSegment(seg, sx, sy, side, iw, ih);
  } else {
    const cropData = cctx.getImageData(0, 0, SUBJECT_SIZE, SUBJECT_SIZE);
    mask = buildMask(cropData.data, SUBJECT_SIZE, SUBJECT_SIZE);
  }
  const subject = paintEmoji(crop, mask, { palette, saturation, gloss });

  // alpha silhouette (for outline + shadow + gloss)
  const silhouette = newCanvas(SUBJECT_SIZE, SUBJECT_SIZE);
  const silCtx = silhouette.getContext("2d");
  const sil = silCtx.createImageData(SUBJECT_SIZE, SUBJECT_SIZE);
  for (let p = 0; p < mask.length; p++) {
    const a = Math.round(mask[p] * 255);
    const i = p * 4;
    sil.data[i] = 255;
    sil.data[i + 1] = 255;
    sil.data[i + 2] = 255;
    sil.data[i + 3] = a;
  }
  silCtx.putImageData(sil, 0, 0);

  const out = newCanvas(STICKER_SIZE, STICKER_SIZE);
  const ctx = out.getContext("2d");
  const off = SUBJECT_OFFSET;

  // 1) soft drop shadow
  ctx.save();
  ctx.filter = "blur(12px)";
  ctx.globalAlpha = 0.32;
  ctx.drawImage(silhouette, off, off + 14);
  ctx.restore();

  // 2) white die-cut outline (dilate the silhouette)
  const steps = Math.max(8, Math.round((outline * 2) / 4) + 1);
  for (let dy = -outline; dy <= outline; dy += 4) {
    for (let dx = -outline; dx <= outline; dx += 4) {
      if (Math.hypot(dx, dy) > outline) continue;
      ctx.drawImage(silhouette, off + dx, off + dy);
    }
  }
  void steps;

  // 3) emoji sparkles sit behind the subject so they never cover the face
  if (sparkles) {
    ctx.save();
    ctx.shadowColor = "rgba(255,200,60,0.8)";
    ctx.shadowBlur = 8;
    drawSparkle(ctx, STICKER_SIZE - 76, 92, 22);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 0.85;
    drawSparkle(ctx, 82, STICKER_SIZE - 110, 13);
    ctx.restore();
  }

  // 4) subject
  ctx.drawImage(subject, off, off);

  // 5) glossy key-light on top of the subject only
  const glossCanvas = newCanvas(SUBJECT_SIZE, SUBJECT_SIZE);
  const gctx = glossCanvas.getContext("2d");
  gctx.drawImage(silhouette, 0, 0);
  gctx.globalCompositeOperation = "source-in";
  const grad = gctx.createRadialGradient(
    SUBJECT_SIZE * 0.3,
    SUBJECT_SIZE * 0.2,
    SUBJECT_SIZE * 0.05,
    SUBJECT_SIZE * 0.3,
    SUBJECT_SIZE * 0.2,
    SUBJECT_SIZE * 0.7
  );
  grad.addColorStop(0, "rgba(255,255,255,0.38)");
  grad.addColorStop(0.45, "rgba(255,255,255,0.06)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  gctx.fillStyle = grad;
  gctx.fillRect(0, 0, SUBJECT_SIZE, SUBJECT_SIZE);
  ctx.save();
  ctx.globalCompositeOperation = "source-atop";
  ctx.globalAlpha = 0.55;
  ctx.drawImage(glossCanvas, off, off);
  ctx.restore();

  return { canvas: out, subject };
}

/** Resolve style preset ids to makeSticker options. */
export function styleOptions(styleId = "apple") {
  const presets = {
    apple: { palette: 16, saturation: 1.18, gloss: 0.22 },
    pop: { palette: 9, saturation: 1.42, gloss: 0.16 },
  };
  return presets[styleId] || presets.apple;
}
