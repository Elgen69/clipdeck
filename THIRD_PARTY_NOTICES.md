# Third-party notices

This project's own code is MIT-licensed (see `LICENSE`). It talks to, or optionally downloads, the tools below. None of them
are vendored into this repository; each keeps its own license.

| Component | How it's used | License |
|---|---|---|
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | external program, called by `apps/api` | Unlicense |
| [curl_cffi](https://github.com/lexiforest/curl_cffi) | Python package used by yt-dlp | MIT |
| [FFmpeg](https://ffmpeg.org) | external program, called by `apps/api` | LGPL-2.1+ / GPL-2.0+ depending on the build you install |
| [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (ncnn-vulkan binary + model weights) | optional; downloaded by `pnpm tools:upscaler` / `pnpm models:web` | BSD-3-Clause |
| [React](https://react.dev), [Vite](https://vitejs.dev) | web app framework and build tool | MIT |
| [ONNX Runtime Web](https://onnxruntime.ai) | in-browser AI upscaler (WebGPU) | MIT |

**cobalt:** the interface and the HTTP API contract are modelled on [cobalt](https://github.com/imputnet/cobalt) (AGPL-3.0)
for compatibility. No cobalt source code, artwork, name or logo is used; everything here was written independently from its
public documentation.
