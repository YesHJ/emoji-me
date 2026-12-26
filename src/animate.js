/**
 * animate.js — turn one sticker canvas into a seamless loop.
 *
 * Every preset returns a pose for t ∈ [0,1); a full cycle is FRAMES frames.
 * drawFrame() paints one frame on a transparent canvas (used for preview and GIF export).
 */

export const ANIMATIONS = [
  { id: "bounce", label: "弹跳", emoji: "🏀", hint: "像 emoji 一样蹦起来" },
  { id: "wobble", label: "摇摆", emoji: "🍃", hint: "左右晃，带点小得意" },
  { id: "pulse", label: "心跳", emoji: "💓", hint: "呼吸放大 + 微微歪头" },
  { id: "float", label: "漂浮", emoji: "🎈", hint: "轻轻飘着摇头" },
  { id: "dance", label: "蹦迪", emoji: "🕺", hint: "转胯 + 弹跳" },
];

export const ANIM_FRAMES = 12;
export const ANIM_FPS = 12;
export const ANIM_SIZE = 480;

const DEG = Math.PI / 180;

/** @returns {{x:number,y:number,rot:number,sx:number,sy:number,h:number}} */
export function pose(styleId, t) {
  const s = Math.sin(2 * Math.PI * t);
  const c = Math.cos(2 * Math.PI * t);
  switch (styleId) {
    case "wobble": {
      const h = Math.abs(Math.sin(2 * Math.PI * t));
      return { x: 0, y: -7 * h, rot: 9 * s, sx: 1, sy: 1, h };
    }
    case "pulse": {
      const h = 0;
      const sc = 1 + 0.09 * s;
      return { x: 0, y: -2 * s, rot: 2.2 * Math.sin(4 * Math.PI * t), sx: sc, sy: sc, h };
    }
    case "float": {
      const h = (s + 1) / 2;
      return { x: 6 * c, y: -14 * s - 6, rot: 5 * Math.sin(2 * Math.PI * t + 0.8), sx: 1, sy: 1, h };
    }
    case "dance": {
      const h = Math.abs(s);
      return { x: 12 * Math.sin(4 * Math.PI * t), y: -20 * h, rot: 12 * s, sx: 1 + 0.03 * h, sy: 1 - 0.04 * h, h };
    }
    case "bounce":
    default: {
      const h = Math.abs(Math.sin(Math.PI * t * 2));
      const sy = 0.93 + 0.07 * h;
      return { x: 0, y: -36 * h, rot: 0, sx: 1 / sy, sy, h };
    }
  }
}

/**
 * Paint frame t of the animation.
 * @param {CanvasRenderingContext2D} ctx target context (ANIM_SIZE × ANIM_SIZE)
 * @param {HTMLCanvasElement} sticker 560×560 sticker canvas
 * @param {string} styleId
 * @param {number} t 0..1
 */
export function drawFrame(ctx, sticker, styleId, t) {
  const S = ANIM_SIZE;
  const p = pose(styleId, t);
  const D = S * 0.98;
  // the sticker canvas has transparent padding around the subject; let that
  // padding hang off the bottom so the subject's feet sit on the shadow.
  const pad = (60 / 560) * D;
  const k = D / sticker.width;
  const ax = S / 2 + p.x;
  const ay = S - 22 + pad; // anchor at the subject's feet

  ctx.clearRect(0, 0, S, S);

  // ground shadow: wider & darker when close to the ground
  ctx.save();
  ctx.filter = "blur(9px)";
  ctx.fillStyle = `rgba(20,20,30,${0.2 - 0.1 * p.h})`;
  const sw = 168 * (1 - 0.22 * p.h);
  const sh = 20 * (1 - 0.22 * p.h);
  ctx.beginPath();
  ctx.ellipse(S / 2 + p.x * 0.5, S - 24, sw, sh, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(p.rot * DEG);
  ctx.scale(p.sx, p.sy);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(sticker, -D / 2, -D, D, D);
  ctx.restore();
}

/**
 * Render every frame of the loop to RGBA buffers (for the GIF encoder).
 * @returns {{ frames: Uint8ClampedArray[], delayMs: number, size: number }}
 */
export function renderLoop(sticker, styleId, { frames = ANIM_FRAMES, fps = ANIM_FPS, size = ANIM_SIZE } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const out = [];
  for (let i = 0; i < frames; i++) {
    // draw with a scale so a different output size still works
    ctx.save();
    ctx.clearRect(0, 0, size, size);
    ctx.scale(size / ANIM_SIZE, size / ANIM_SIZE);
    drawFrame(ctx, sticker, styleId, i / frames);
    ctx.restore();
    out.push(ctx.getImageData(0, 0, size, size).data);
  }
  return { frames: out, delayMs: Math.round(1000 / fps), size };
}

export function animationById(id) {
  return ANIMATIONS.find((a) => a.id === id) || ANIMATIONS[0];
}
