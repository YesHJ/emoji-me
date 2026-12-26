/**
 * providers.js — optional AI engine adapters.
 *
 * The offline demo engine lives in emoji-fx.js / animate.js and needs nothing.
 * When you run `python3 server.py` with provider keys configured, these helpers
 * call the server-side proxy so keys never reach the browser:
 *
 *   POST api/sticker  { image, prompt }                → { image: dataURL }
 *   POST api/video    { image, prompt, animation }     → { task }
 *   GET  api/video?task=...                            → { status, video? , poster? }
 *   GET  api/health                                    → { providers: {...} }
 */

async function readError(res) {
  const data = await res.json().catch(() => ({}));
  return data.error || `请求失败 (${res.status})`;
}

export async function serverHealth() {
  try {
    const res = await fetch("api/health", { cache: "no-store" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Ask the server for an Apple-emoji-style 3D sticker (returns a data URL). */
export async function aiSticker(dataUrl, prompt) {
  const res = await fetch("api/sticker", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: dataUrl, prompt }),
  });
  if (!res.ok) throw new Error(await readError(res));
  const data = await res.json();
  if (!data.image) throw new Error("AI 生图没有返回图片");
  return data.image;
}

/** Ask the server to animate the sticker (image-to-video). */
export async function aiVideo(dataUrl, prompt, animation) {
  const res = await fetch("api/video", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: dataUrl, prompt, animation }),
  });
  if (!res.ok) throw new Error(await readError(res));
  const { task } = await res.json();
  if (!task) throw new Error("AI 视频没有返回任务 ID");

  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const poll = await fetch(`api/video?task=${encodeURIComponent(task)}`, { cache: "no-store" });
    if (!poll.ok) throw new Error(await readError(poll));
    const data = await poll.json();
    if (data.status === "succeeded") return data;
    if (data.status === "failed") throw new Error(data.error || "AI 视频生成失败");
  }
  throw new Error("AI 视频生成超时");
}
