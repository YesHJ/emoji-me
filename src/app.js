import {
  makeSticker,
  loadImage,
  styleOptions,
  STICKER_SIZE,
  DEFAULT_PROMPT,
} from "./emoji-fx.js";
import { ANIMATIONS, ANIM_FPS, drawFrame, renderLoop, animationById } from "./animate.js";
import { preloadSegmenter } from "./cutout.js";
import { encodeGIF } from "./gif.js";
import { serverHealth, aiSticker, aiVideo } from "./providers.js";

const GIF_SIZE = 400;
const KEEP_CLAUSES = {
  outfit: "keep my exact outfit",
  expression: "keep my facial expression",
  pose: "keep my pose",
};

const $ = (id) => document.getElementById(id);
const els = {
  drop: $("drop"),
  fileInput: $("fileInput"),
  photoPreview: $("photoPreview"),
  origView: $("origView"),
  prompt: $("prompt"),
  promptChips: $("promptChips"),
  animPills: $("animPills"),
  engineSel: $("engineSel"),
  engineBadge: $("engineBadge"),
  goBtn: $("goBtn"),
  status: $("status"),
  meta: $("meta"),
  stickerCard: document.querySelector('[data-stage="sticker"]'),
  animCard: document.querySelector('[data-stage="anim"]'),
  originalCard: document.querySelector('[data-stage="original"]'),
  stickerView: $("stickerView"),
  animView: $("animView"),
  dlPng: $("dlPng"),
  dlGif: $("dlGif"),
  toast: $("toast"),
};

const state = {
  photo: null,
  photoDataUrl: null,
  kept: new Set(["outfit", "expression", "pose"]),
  animation: "bounce",
  sticker: null, // 560×560 canvas
  gifBlob: null,
  gifUrl: null,
  aiVideoUrl: null,
  busy: false,
  raf: 0,
  lastFrame: -1,
  health: null,
};

/* ------------------------------------------------------------- helpers */

function setStatus(text) {
  els.status.textContent = text;
}

let toastTimer = 0;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.add("is-show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("is-show"), 1800);
}

function buildPrompt(kept) {
  const clauses = [...kept].map((k) => KEEP_CLAUSES[k]).filter(Boolean);
  const parts = ["Turn my selfie into a dynamic Apple-emoji-style 3D sticker."];
  if (clauses.length) parts.push(`${clauses.join(", ")}; the rest goes full emoji.`);
  parts.push(
    "iOS emoji look: glossy vinyl-toy shading, soft studio light, thick white die-cut border, transparent background."
  );
  return parts.join(" ");
}

function autoGrowPrompt() {
  els.prompt.style.height = "auto";
  els.prompt.style.height = `${Math.min(els.prompt.scrollHeight + 2, 150)}px`;
}

function syncPrompt() {
  els.prompt.value = buildPrompt(state.kept);
  autoGrowPrompt();
}

function imageToDataUrl(img, maxSide = 1024) {
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.92);
}

function resetResult() {
  cancelAnimationFrame(state.raf);
  state.raf = 0;
  state.sticker = null;
  state.gifBlob = null;
  if (state.gifUrl) URL.revokeObjectURL(state.gifUrl);
  state.gifUrl = null;
  state.aiVideoUrl = null;
  els.stickerView.getContext("2d").clearRect(0, 0, STICKER_SIZE, STICKER_SIZE);
  els.animView.getContext("2d").clearRect(0, 0, els.animView.width, els.animView.height);
  els.stickerCard.classList.add("is-empty");
  els.animCard.classList.add("is-empty");
  els.dlPng.disabled = true;
  els.dlGif.disabled = true;
  els.dlGif.textContent = "⬇︎ 动态 GIF";
  els.meta.textContent = "—";
  const staleVideo = els.animCard.querySelector("video");
  if (staleVideo) staleVideo.remove();
  els.animView.hidden = false;
}

/* ---------------------------------------------------------------- photo */

async function setPhoto(img, dataUrl) {
  state.photo = img;
  state.photoDataUrl = dataUrl || imageToDataUrl(img);
  els.photoPreview.src = img.src;
  els.origView.src = img.src;
  els.originalCard.classList.remove("is-empty");
  els.originalCard.classList.remove("is-pop");
  resetResult();
  setStatus("照片已就绪 · 点「变成 Emoji」开始");
}

async function loadSample() {
  try {
    const img = await loadImage("samples/sample-portrait.jpg");
    await setPhoto(img);
  } catch {
    setStatus("上传一张照片开始");
  }
}

function handleFile(file) {
  if (!file || !file.type.startsWith("image/")) {
    toast("请选择一张图片");
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const img = await loadImage(reader.result);
      await setPhoto(img, reader.result);
      toast("照片已载入");
    } catch {
      toast("这张图片打不开，换一张试试");
    }
  };
  reader.readAsDataURL(file);
}

/* ------------------------------------------------------------ animation */

function renderPills() {
  els.animPills.innerHTML = "";
  for (const a of ANIMATIONS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pill${a.id === state.animation ? " is-on" : ""}`;
    btn.dataset.id = a.id;
    btn.title = a.hint;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", a.id === state.animation ? "true" : "false");
    btn.innerHTML = `<span class="e">${a.emoji}</span><span class="t">${a.label}</span>`;
    btn.addEventListener("click", () => {
      state.animation = a.id;
      renderPills();
      if (state.sticker) {
        startPreview();
        refreshGif();
      }
    });
    els.animPills.appendChild(btn);
  }
}

function startPreview() {
  cancelAnimationFrame(state.raf);
  if (!state.sticker) return;
  const ctx = els.animView.getContext("2d");
  const frameMs = 1000 / ANIM_FPS;
  state.lastFrame = -1;
  const tick = (now) => {
    const idx = Math.floor(now / frameMs) % 12;
    if (idx !== state.lastFrame) {
      state.lastFrame = idx;
      drawFrame(ctx, state.sticker, state.animation, idx / 12);
    }
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}

async function refreshGif() {
  if (!state.sticker) return;
  els.dlGif.disabled = true;
  els.dlGif.textContent = "⬇︎ 生成 GIF…";
  await new Promise((r) => setTimeout(r, 30));
  try {
    const { frames, delayMs } = renderLoop(state.sticker, state.animation, {
      frames: 12,
      fps: ANIM_FPS,
      size: GIF_SIZE,
    });
    const bytes = encodeGIF({ width: GIF_SIZE, height: GIF_SIZE, frames, delayMs, loop: 0 });
    if (state.gifUrl) URL.revokeObjectURL(state.gifUrl);
    state.gifBlob = new Blob([bytes], { type: "image/gif" });
    state.gifUrl = URL.createObjectURL(state.gifBlob);
    els.dlGif.disabled = false;
    els.dlGif.textContent = "⬇︎ 动态 GIF";
    els.meta.textContent = `贴纸 ${STICKER_SIZE}×${STICKER_SIZE} 透明 PNG · GIF ${GIF_SIZE}×${GIF_SIZE} · 12 帧 / 12fps · ${(
      state.gifBlob.size / 1024
    ).toFixed(0)} KB`;
  } catch (err) {
    console.error(err);
    els.dlGif.textContent = "⬇︎ 动态 GIF";
    toast("GIF 生成失败，看控制台");
  }
}

/* --------------------------------------------------------------- engine */

function setBusy(busy, label) {
  state.busy = busy;
  els.goBtn.classList.toggle("is-loading", busy);
  els.goBtn.disabled = busy;
  if (label) els.goBtn.innerHTML = `<span>✨</span> ${label}`;
  if (!busy) els.goBtn.innerHTML = `<span>✨</span> 变成 Emoji`;
}

async function runOffline() {
  setStatus("抠出人物轮廓…（首次需加载本地分割模型）");
  const { canvas } = await makeSticker(state.photo, styleOptions("apple"));
  state.sticker = canvas;
  const sctx = els.stickerView.getContext("2d");
  sctx.clearRect(0, 0, STICKER_SIZE, STICKER_SIZE);
  sctx.drawImage(canvas, 0, 0);
  els.stickerCard.classList.remove("is-empty");
  els.stickerCard.classList.remove("is-pop");
  void els.stickerCard.offsetWidth;
  els.stickerCard.classList.add("is-pop");
  setStatus("上 3D 柔光和贴纸白边…");
  await new Promise((r) => setTimeout(r, 180));
  els.animCard.classList.remove("is-empty");
  els.dlPng.disabled = false;
  startPreview();
  setStatus(`已生成「${animationById(state.animation).label}」动效 · 正在压缩 GIF…`);
  await refreshGif();
  setStatus("完成 ✅ 贴纸 PNG 和动态 GIF 都可以下载了");
}

/** Draw an arbitrary AI image into a 560×560 transparent sticker canvas. */
async function imageToStickerCanvas(dataUrl) {
  const img = await loadImage(dataUrl);
  const c = document.createElement("canvas");
  c.width = STICKER_SIZE;
  c.height = STICKER_SIZE;
  const ctx = c.getContext("2d");
  const k = Math.min(STICKER_SIZE / img.naturalWidth, STICKER_SIZE / img.naturalHeight);
  const w = img.naturalWidth * k;
  const h = img.naturalHeight * k;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, (STICKER_SIZE - w) / 2, (STICKER_SIZE - h) / 2, w, h);
  return c;
}

async function runAI() {
  setStatus("AI 正在重绘 Apple emoji 贴纸…");
  const imgData = await aiSticker(state.photoDataUrl, els.prompt.value.trim() || DEFAULT_PROMPT);
  const sticker = await imageToStickerCanvas(imgData);
  state.sticker = sticker;
  const sctx = els.stickerView.getContext("2d");
  sctx.clearRect(0, 0, STICKER_SIZE, STICKER_SIZE);
  sctx.drawImage(sticker, 0, 0);
  els.stickerCard.classList.remove("is-empty");
  els.dlPng.disabled = false;

  setStatus("AI 图生视频中（通常 1–3 分钟）…");
  try {
    const result = await aiVideo(imgData, els.prompt.value.trim() || DEFAULT_PROMPT, state.animation);
    const url = result.video;
    state.aiVideoUrl = url;
    const video = document.createElement("video");
    video.src = url;
    video.autoplay = true;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.objectFit = "contain";
    els.animCard.querySelector(".frame").appendChild(video);
    els.animView.hidden = true;
    els.animCard.classList.remove("is-empty");
    els.dlGif.disabled = false;
    els.dlGif.textContent = "⬇︎ AI 视频 MP4";
    els.meta.textContent = `AI 贴纸 ${STICKER_SIZE}×${STICKER_SIZE} PNG · AI 视频 MP4`;
    setStatus("完成 ✅ AI 贴纸和 AI 动态视频都可以下载了");
  } catch (err) {
    // fall back to the local animation engine on top of the AI sticker
    setStatus(`AI 视频不可用（${err.message}）· 改用本地动效`);
    els.animCard.classList.remove("is-empty");
    startPreview();
    await refreshGif();
  }
}

async function run() {
  if (state.busy) return;
  if (!state.photo) {
    toast("先上传一张照片");
    return;
  }
  resetResult();
  setBusy(true, "正在变身…");
  try {
    if (els.engineSel.value === "ai") await runAI();
    else await runOffline();
  } catch (err) {
    console.error(err);
    setStatus(`出错了：${err.message}`);
  } finally {
    setBusy(false);
  }
}

/* ------------------------------------------------------------ downloads */

function downloadBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function downloadPng() {
  if (!state.sticker) return;
  const blob = await new Promise((resolve) => state.sticker.toBlob(resolve, "image/png"));
  downloadBlob(blob, "emoji-me-sticker.png");
  toast("已保存 emoji-me-sticker.png");
}

async function downloadAnim() {
  if (state.aiVideoUrl) {
    const res = await fetch(state.aiVideoUrl);
    downloadBlob(await res.blob(), "emoji-me-ai.mp4");
    toast("已保存 emoji-me-ai.mp4");
    return;
  }
  if (!state.gifBlob) return;
  downloadBlob(state.gifBlob, "emoji-me.gif");
  toast("已保存 emoji-me.gif");
}

/* ----------------------------------------------------------------- boot */

function bind() {
  els.fileInput.addEventListener("change", (e) => {
    handleFile(e.target.files && e.target.files[0]);
    e.target.value = "";
  });
  ["dragenter", "dragover"].forEach((ev) =>
    els.drop.addEventListener(ev, (e) => {
      e.preventDefault();
      els.drop.classList.add("is-drag");
    })
  );
  ["dragleave", "drop"].forEach((ev) =>
    els.drop.addEventListener(ev, (e) => {
      e.preventDefault();
      els.drop.classList.remove("is-drag");
    })
  );
  els.drop.addEventListener("drop", (e) => {
    handleFile(e.dataTransfer.files && e.dataTransfer.files[0]);
  });

  els.prompt.addEventListener("input", autoGrowPrompt);
  els.promptChips.addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if (!btn) return;
    const key = btn.dataset.keep;
    if (state.kept.has(key)) state.kept.delete(key);
    else state.kept.add(key);
    btn.classList.toggle("is-on", state.kept.has(key));
    syncPrompt();
  });

  els.goBtn.addEventListener("click", run);
  els.dlPng.addEventListener("click", downloadPng);
  els.dlGif.addEventListener("click", downloadAnim);

  els.engineSel.addEventListener("change", () => {
    const ai = els.engineSel.value === "ai";
    els.engineBadge.classList.toggle("is-ai", ai);
    if (!ai) {
      els.engineBadge.textContent = "⚡ 离线演示引擎 · 零 Key";
    } else if (state.health && state.health.ai) {
      els.engineBadge.textContent = "🤖 AI 引擎已就绪";
    } else {
      els.engineBadge.textContent = "🤖 AI 引擎（需运行 server.py 并配置 Key）";
    }
  });
}

async function boot() {
  bind();
  syncPrompt();
  renderPills();
  els.stickerCard.classList.add("is-empty");
  els.animCard.classList.add("is-empty");
  els.originalCard.classList.add("is-empty");
  setStatus("载入示例照片…");
  await loadSample();
  // warm up the vendored segmentation model in the background
  window.__emojiWarm = new Promise((r) => setTimeout(r, 150)).then(() => preloadSegmenter());
  window.__emojiWarm.then((ok) => {
    window.__emojiWarmDone = ok === true;
  });
  try {
    state.health = await serverHealth();
    if (state.health && state.health.ai) {
      els.engineBadge.textContent = "🤖 AI 引擎已就绪 · 默认仍用离线引擎";
    }
  } catch {
    /* static hosting: offline engine only */
  }
}

boot();
