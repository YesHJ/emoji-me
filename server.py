#!/usr/bin/env python3
"""Emoji Me — tiny stdlib server.

Serves the static app and, when provider keys are configured, proxies the
optional AI engine so keys never reach the browser:

  EMOJI_IMAGE_PROVIDER=openai|gemini    (auto-detected from the keys below)
  OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_IMAGE_MODEL   (default gpt-image-1)
  GEMINI_API_KEY / GOOGLE_API_KEY, GEMINI_IMAGE_MODEL   (default gemini-2.5-flash-image)
  FAL_KEY, FAL_VIDEO_MODEL (default fal-ai/kling-video/v1.6/pro/image-to-video)

Usage:  python3 server.py [--port 8765]
Open http://127.0.0.1:8765 — the offline engine works without any key.
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC_FILES = {"index.html", "styles.css", "README.md"}
PUBLIC_DIRS = {"src", "samples", "assets", "vendor"}
TASKS: dict[str, dict] = {}


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def provider_config() -> dict:
    openai_key = _env("OPENAI_API_KEY")
    gemini_key = _env("GEMINI_API_KEY") or _env("GOOGLE_API_KEY")
    fal_key = _env("FAL_KEY")
    image = _env("EMOJI_IMAGE_PROVIDER").lower()
    if not image:
        if openai_key:
            image = "openai"
        elif gemini_key:
            image = "gemini"
    return {
        "image": image if (image == "openai" and openai_key) or (image == "gemini" and gemini_key) else "",
        "openai_key": openai_key,
        "openai_base": _env("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
        "openai_model": _env("OPENAI_IMAGE_MODEL", "gpt-image-1"),
        "gemini_key": gemini_key,
        "gemini_model": _env("GEMINI_IMAGE_MODEL", "gemini-2.5-flash-image"),
        "fal_key": fal_key,
        "fal_model": _env("FAL_VIDEO_MODEL", "fal-ai/kling-video/v1.6/pro/image-to-video"),
    }


def parse_data_url(data_url: str) -> tuple[str, bytes]:
    m = re.match(r"^data:([^;,]+);base64,(.+)$", data_url or "", re.S)
    if not m:
        raise ValueError("image must be a base64 data URL")
    return m.group(1), base64.b64decode(m.group(2))


def http_json(url: str, payload: dict | None = None, headers: dict | None = None, timeout: int = 180):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode())


def http_multipart(url: str, fields: dict, files: dict, headers: dict, timeout: int = 180) -> dict:
    boundary = f"----emojime{uuid.uuid4().hex}"
    body = bytearray()
    for k, v in fields.items():
        body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
    for k, (filename, mime, content) in files.items():
        body += (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {mime}\r\n\r\n"
        ).encode()
        body += content + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        url,
        data=bytes(body),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}", **headers},
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode())


def generate_sticker(cfg: dict, data_url: str, prompt: str) -> str:
    mime, raw = parse_data_url(data_url)
    if cfg["image"] == "openai":
        ext = "png" if "png" in mime else "jpg"
        resp = http_multipart(
            f"{cfg['openai_base']}/images/edits",
            {"model": cfg["openai_model"], "prompt": prompt, "size": "1024x1024", "background": "transparent"},
            {"image": (f"selfie.{ext}", mime, raw)},
            {"Authorization": f"Bearer {cfg['openai_key']}"},
        )
        item = (resp.get("data") or [{}])[0]
        if item.get("b64_json"):
            return f"data:image/png;base64,{item['b64_json']}"
        if item.get("url"):
            return item["url"]
        raise RuntimeError("OpenAI returned no image")
    if cfg["image"] == "gemini":
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/{cfg['gemini_model']}"
            f":generateContent?key={cfg['gemini_key']}"
        )
        resp = http_json(
            url,
            {
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {"text": prompt},
                            {"inline_data": {"mime_type": mime, "data": base64.b64encode(raw).decode()}},
                        ],
                    }
                ]
            },
        )
        for cand in resp.get("candidates", []):
            for part in cand.get("content", {}).get("parts", []):
                inline = part.get("inlineData") or part.get("inline_data")
                if inline and inline.get("data"):
                    return f"data:{inline.get('mimeType', 'image/png')};base64,{inline['data']}"
        raise RuntimeError("Gemini returned no image")
    raise RuntimeError("no image provider configured")


def start_video(cfg: dict, data_url: str, prompt: str, animation: str) -> str:
    if not cfg["fal_key"]:
        raise RuntimeError("no video provider configured (set FAL_KEY)")
    motion = {
        "bounce": "bouncing up and down happily like an iOS emoji, squash and stretch",
        "wobble": "swaying side to side, tilt left and right",
        "pulse": "gently pulsing bigger and smaller, breathing",
        "float": "floating gently in the air, slight head sway",
        "dance": "dancing happily, bouncing with rhythm",
    }.get(animation, "bouncing happily")
    full_prompt = (
        f"{prompt}\nAnimate this Apple-emoji-style 3D sticker: {motion}. "
        "Keep the character, outfit and expression consistent; clean transparent-like plain background, loopable."
    )
    resp = http_json(
        f"https://queue.fal.run/{cfg['fal_model']}",
        {"prompt": full_prompt, "image_url": data_url, "duration": "5", "aspect_ratio": "1:1"},
        {"Authorization": f"Key {cfg['fal_key']}"},
    )
    task_id = resp.get("request_id")
    if not task_id:
        raise RuntimeError(f"fal returned no request_id: {resp}")
    TASKS[task_id] = {
        "status_url": resp.get("status_url", f"https://queue.fal.run/{cfg['fal_model']}/requests/{task_id}/status"),
        "response_url": resp.get("response_url", f"https://queue.fal.run/{cfg['fal_model']}/requests/{task_id}"),
        "key": cfg["fal_key"],
        "created": __import__("time").time(),
    }
    return task_id


def poll_video(task_id: str) -> dict:
    task = TASKS.get(task_id)
    if not task:
        return {"status": "failed", "error": "unknown task"}
    try:
        status = http_json(task["status_url"], headers={"Authorization": f"Key {task['key']}"}, timeout=60)
    except urllib.error.HTTPError as e:
        return {"status": "failed", "error": f"fal status error {e.code}"}
    st = str(status.get("status", "")).upper()
    if st in ("IN_QUEUE", "IN_PROGRESS"):
        return {"status": "running"}
    if st != "COMPLETED":
        return {"status": "failed", "error": status.get("error") or st or "failed"}
    try:
        result = http_json(task["response_url"], headers={"Authorization": f"Key {task['key']}"}, timeout=120)
    except urllib.error.HTTPError as e:
        return {"status": "failed", "error": f"fal result error {e.code}"}
    video = (result.get("video") or {}).get("url")
    if not video:
        return {"status": "failed", "error": "fal returned no video url"}
    return {"status": "succeeded", "video": video}


class Handler(BaseHTTPRequestHandler):
    server_version = "EmojiMe/1.0"

    def log_message(self, fmt, *args):  # quieter logs
        if "/api/" in self.path:
            super().log_message(fmt, *args)

    # ---- helpers
    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", 0) or 0)
        if length > 30 * 1024 * 1024:
            raise ValueError("payload too large")
        return json.loads(self.rfile.read(length).decode() or "{}")

    # ---- routes
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/health":
            cfg = provider_config()
            return self.send_json(
                {
                    "ai": bool(cfg["image"] or cfg["fal_key"]),
                    "providers": {
                        "image": cfg["image"] or None,
                        "image_model": cfg["openai_model"] if cfg["image"] == "openai" else (cfg["gemini_model"] if cfg["image"] == "gemini" else None),
                        "video": "fal" if cfg["fal_key"] else None,
                        "video_model": cfg["fal_model"] if cfg["fal_key"] else None,
                    },
                }
            )
        if path == "/api/video":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            task = (query.get("task") or [""])[0]
            return self.send_json(poll_video(task))
        return self.serve_static(path)

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path not in ("/api/sticker", "/api/video"):
            return self.send_json({"error": "not found"}, 404)
        try:
            body = self.read_json()
            cfg = provider_config()
            if path == "/api/sticker":
                image = generate_sticker(cfg, body.get("image", ""), (body.get("prompt") or "").strip())
                return self.send_json({"image": image})
            task = start_video(cfg, body.get("image", ""), (body.get("prompt") or "").strip(), body.get("animation", "bounce"))
            return self.send_json({"task": task})
        except Exception as e:  # noqa: BLE001 — surface a readable error to the UI
            return self.send_json({"error": str(e)}, 500)

    def serve_static(self, path: str):
        rel = path.lstrip("/") or "index.html"
        target = (ROOT / rel).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return self.send_json({"error": "forbidden"}, 403)
        allowed = (
            target.is_file()
            and (rel in PUBLIC_FILES or target.parts[len(ROOT.parts)] in PUBLIC_DIRS)
            and not any(part.startswith(".") for part in target.relative_to(ROOT).parts)
        )
        if not allowed:
            return self.send_json({"error": "not found"}, 404)
        mime = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "image/svg+xml"):
            mime += "; charset=utf-8"
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(_env("PORT", "8765")))
    args = parser.parse_args()
    cfg = provider_config()
    url = f"http://{args.host}:{args.port}"
    print(f"Emoji Me → {url}")
    print(f"  offline engine: ready | AI image: {cfg['image'] or 'off'} | AI video: {'fal' if cfg['fal_key'] else 'off'}")
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
