# Emoji Me 🧸

把真人照片变成 **Apple iOS emoji 风格的 3D 贴纸小人**，再让它动起来 —— 全部在浏览器本地完成，零 Key、零后端依赖。

> 小红书 #emoji小人 浏览 460 万，大家叫它新的「社交货币」。
> 这个仓库把它做成一个能直接打开、点一下就能出图的网页 demo。

![Emoji Me 演示](assets/demo.gif)

## 它能做什么

1. **上传照片**（示例图已内置，也可以点「换图」或直接拖拽）
2. **写一句提示词**（「保留穿搭 / 保留表情 / 保留姿势」三个开关会帮你拼好 prompt）
3. **选一个动效**：弹跳 · 摇摆 · 心跳 · 漂浮 · 蹦迪
4. 点 **✨ 变成 Emoji**，得到：
   - 🧸 560×560 透明底 PNG 贴纸（die-cut 白边 + 柔光 + 小星星）
   - 🎞 400×400 无缝循环 GIF（12 帧 / 12 fps）
   - 两个都能一键下载，直接拖进微信 / 小红书 / X 当表情用

## 两种引擎

| 引擎 | 需要什么 | 做什么 |
| --- | --- | --- |
| ⚡ **离线演示引擎**（默认） | 什么都不用配 | 本地 U²-Net-p 分割人物 → 色板量化 + 影棚光 → 贴纸 → 纯 JS 逐帧渲染 → 纯 JS GIF 编码。**照片不出浏览器** |
| 🤖 **AI 引擎**（可选） | `python3 server.py` + 一个 Key | 调 OpenAI / Gemini 图像模型重绘成真正的 3D emoji 质感；调 fal.ai（可灵）做图生视频，输出 MP4 动态表情 |

AI 引擎是给想要「美图 RoboNeo / 即梦 / 可灵」那一档质感的进阶玩法准备的，离线引擎本身就是完整可用的闭环。

## 快速开始

```bash
cd emoji-me
python3 server.py          # 打开 http://127.0.0.1:8765
```

不需要任何 pip / npm 依赖，一个 Python 3 就够；只想要静态托管的话，`index.html` + `styles.css` + `src/` + `samples/` + `vendor/` 整个目录扔到任意静态服务器即可（开箱即用：GitHub Pages / Vercel / Netlify）。因为页面是 ES modules，不能直接双击 `file://` 打开，需要一个 http 服务（`python3 -m http.server` 也行）。

首次生成会加载仓库里 vendored 的分割模型（约 16 MB，只下载一次），之后每次生成约 1–2 秒。

### 打开 AI 引擎

```bash
# 图像：二选一
export OPENAI_API_KEY=sk-...            # 默认模型 gpt-image-1，可用 OPENAI_IMAGE_MODEL / OPENAI_BASE_URL 覆盖
export GEMINI_API_KEY=...               # 默认模型 gemini-2.5-flash-image
# 视频：可灵图生视频
export FAL_KEY=...                      # 默认 fal-ai/kling-video/v1.6/pro/image-to-video
python3 server.py
```

重启后右上角会变成「🤖 AI 引擎已就绪」，在「引擎」下拉里切到 AI 即可。Key 只在 `server.py` 里使用，不会进入浏览器。

## 目录结构

```
emoji-me/
├── index.html            页面
├── styles.css            iOS 风格样式
├── server.py             零依赖本地服务器 + AI 代理（/api/health /api/sticker /api/video）
├── src/
│   ├── app.js            交互、状态机、下载
│   ├── cutout.js         U²-Net-p 人物分割（onnxruntime-web）
│   ├── emoji-fx.js       贴纸管线：裁剪 / 光环 / 调色 / 白边 / 贴纸合成
│   ├── animate.js        5 种动效 + 逐帧渲染
│   ├── gif.js            纯 JS GIF89a 编码器（median-cut 调色板 + LZW）
│   └── providers.js      AI 引擎客户端
├── vendor/               本地化的 onnxruntime-web 与 u2netp.onnx（无外网请求）
├── samples/              示例人像
└── assets/demo.gif       README 里的演示动图
```

## 小贴士

- 示例人像来自 [Unsplash](https://unsplash.com/photos/photo-1494790108377-be9c29b29330)（Unsplash License），仅作演示；换成你自己的正脸/半身照效果最好。
- 离线引擎对「背景简单、人物居中、半身以上」的照片最稳；复杂背景或想要更夸张的 emoji 变形，切 AI 引擎。
- 模型和运行库：U²-Net-p（Apache-2.0）、onnxruntime-web（MIT），都 vendored 在 `vendor/` 里，离线可用。

## 文案（可直接发）

**X 中文**：把真人照片变成苹果 iOS emoji 风格的动态贴纸小人，穿搭、表情、姿势全都保留，小红书上叫它新的「社交货币」。

**X 英文**：Turn a selfie into a dynamic Apple-emoji-style sticker: outfit, pose and expression stay, the rest goes full emoji. Xiaohongshu calls it the new social currency.

## License

MIT
