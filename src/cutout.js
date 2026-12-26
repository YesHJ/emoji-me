/**
 * cutout.js — offline person segmentation with U²-Net-p (u2netp) via
 * onnxruntime-web, fully vendored under ../vendor so it runs without network
 * (over http). If the model or wasm cannot load, callers fall back to the
 * heuristic mask in emoji-fx.js.
 */

const ORT_WEBGL = new URL("../vendor/onnxruntime-web/ort.webgl.min.mjs", import.meta.url).href;
const ORT_WASM = new URL("../vendor/onnxruntime-web/ort.wasm.min.mjs", import.meta.url).href;
const WASM_DIR = new URL("../vendor/onnxruntime-web/", import.meta.url).href;
const MODEL_URL = new URL("../vendor/models/u2netp.onnx", import.meta.url).href;

/** Working resolution of the u2netp model (square). */
export const SEG_SIZE = 320;

let ortRef = null;
let sessionPromise = null;

async function createWebGL() {
  const ort = await import(ORT_WEBGL);
  const session = await ort.InferenceSession.create(MODEL_URL, {
    executionProviders: ["webgl"],
    graphOptimizationLevel: "all",
  });
  ortRef = ort;
  return session;
}

async function createWasm() {
  const ort = await import(ORT_WASM);
  ort.env.wasm.wasmPaths = WASM_DIR;
  ort.env.wasm.numThreads = 1; // single thread: no SharedArrayBuffer / COOP-COEP needed
  ort.env.wasm.simd = true;
  const session = await ort.InferenceSession.create(MODEL_URL, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  ortRef = ort;
  return session;
}

async function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      // WebGL is much faster when available; fall back to the wasm backend.
      try {
        return await createWebGL();
      } catch {
        return await createWasm();
      }
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

/** Warm up the model so the first sticker is not the one paying the load cost. */
export function preloadSegmenter() {
  return getSession().then(
    () => true,
    () => false
  );
}

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/**
 * Run U²-Net-p on an image and return the primary subject's soft alpha mask.
 * @param {HTMLImageElement|HTMLCanvasElement} img
 * @returns {Promise<Float32Array|null>} SEG_SIZE*SEG_SIZE values 0..1, or null on failure
 */
export async function segmentSubject(img) {
  let session;
  let ort;
  try {
    session = await getSession();
    ort = ortRef;
  } catch {
    return null;
  }
  const c = document.createElement("canvas");
  c.width = SEG_SIZE;
  c.height = SEG_SIZE;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, SEG_SIZE, SEG_SIZE);
  const px = ctx.getImageData(0, 0, SEG_SIZE, SEG_SIZE).data;

  const plane = SEG_SIZE * SEG_SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = (px[i * 4] / 255 - MEAN[0]) / STD[0];
    input[plane + i] = (px[i * 4 + 1] / 255 - MEAN[1]) / STD[1];
    input[2 * plane + i] = (px[i * 4 + 2] / 255 - MEAN[2]) / STD[2];
  }

  let results;
  try {
    const tensor = new ort.Tensor("float32", input, [1, 3, SEG_SIZE, SEG_SIZE]);
    results = await session.run({ [session.inputNames[0]]: tensor });
  } catch {
    return null;
  }
  const outName = session.outputNames[0];
  const raw = (results[outName] || Object.values(results)[0]).data;
  if (!raw || raw.length < plane) return null;

  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < plane; i++) {
    if (raw[i] < mn) mn = raw[i];
    if (raw[i] > mx) mx = raw[i];
  }
  const inv = mx > mn ? 1 / (mx - mn) : 0;
  const mask = new Float32Array(plane);
  for (let i = 0; i < plane; i++) mask[i] = (raw[i] - mn) * inv;
  return mask;
}
