/**
 * In-browser AI upscaler: Real-ESRGAN (SRVGGNetCompact) as ONNX, run on the visitor's own GPU via WebGPU.
 * Models are built by `pnpm models:web` into public/models. Frames are processed in fixed-size tiles so the GPU
 * compiles its shaders once and memory stays flat whatever the resolution.
 */
import * as ort from "onnxruntime-web/webgpu";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1; // no SharedArrayBuffer / cross-origin isolation needed; the GPU does the work

export interface WebModel {
  id: string;
  file: string;
  scale: number;
  label: string;
  note: string;
}

export async function listModels(): Promise<WebModel[]> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}models/models.json`);
    return res.ok ? ((await res.json()) as WebModel[]) : [];
  } catch {
    return [];
  }
}

export async function hasWebGPU(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

const TILE = 256; // input pixels per tile edge
const OVERLAP = 12; // context pixels on each side, discarded after inference

export class Upscaler {
  private constructor(
    private session: ort.InferenceSession,
    readonly scale: number,
  ) {}

  static async load(model: WebModel): Promise<Upscaler> {
    const session = await ort.InferenceSession.create(`${import.meta.env.BASE_URL}${model.file}`, {
      executionProviders: ["webgpu"],
      graphOptimizationLevel: "all",
    });
    return new Upscaler(session, model.scale);
  }

  async dispose() {
    await this.session.release();
  }

  /**
   * Upscales `src` (any drawable of size w×h) by the model's factor into `out` (resized to w*s × h*s).
   * Tiles share one input shape (min(TILE, w) × min(TILE, h)) and overlap so seams don't show.
   */
  async run(src: CanvasImageSource, w: number, h: number, out: OffscreenCanvas | HTMLCanvasElement, signal?: AbortSignal) {
    const s = this.scale;
    const tw = Math.min(TILE, w);
    const th = Math.min(TILE, h);
    const core = (t: number, full: number) => (t === full ? t : t - 2 * OVERLAP);

    const input = new OffscreenCanvas(w, h);
    const ictx = input.getContext("2d", { willReadFrequently: true })!;
    ictx.drawImage(src, 0, 0, w, h);
    const pixels = ictx.getImageData(0, 0, w, h).data;

    out.width = w * s;
    out.height = h * s;
    const octx = out.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    const tileOut = new ImageData(tw * s, th * s);
    const chw = new Float32Array(3 * tw * th);
    const plane = tw * th;

    const stepX = core(tw, w);
    const stepY = core(th, h);
    for (let y0 = 0; y0 < h; y0 += stepY) {
      for (let x0 = 0; x0 < w; x0 += stepX) {
        if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
        // window of exactly tw×th that contains [x0, x0+step) plus as much context as fits
        const wx = Math.max(0, Math.min(w - tw, x0 - OVERLAP));
        const wy = Math.max(0, Math.min(h - th, y0 - OVERLAP));
        for (let y = 0; y < th; y++) {
          let p = ((wy + y) * w + wx) * 4;
          for (let x = 0; x < tw; x++, p += 4) {
            const i = y * tw + x;
            chw[i] = pixels[p] / 255;
            chw[plane + i] = pixels[p + 1] / 255;
            chw[2 * plane + i] = pixels[p + 2] / 255;
          }
        }
        const result = await this.session.run({ input: new ort.Tensor("float32", chw, [1, 3, th, tw]) });
        const data = result.output.data as Float32Array;
        result.output.dispose?.();

        const ow = tw * s;
        const oplane = ow * th * s;
        const px = tileOut.data;
        for (let i = 0, p = 0; i < oplane; i++, p += 4) {
          px[p] = Math.max(0, Math.min(255, data[i] * 255 + 0.5));
          px[p + 1] = Math.max(0, Math.min(255, data[oplane + i] * 255 + 0.5));
          px[p + 2] = Math.max(0, Math.min(255, data[2 * oplane + i] * 255 + 0.5));
          px[p + 3] = 255;
        }
        // keep only this tile's own region (drops the overlap context)
        const cw = Math.min(stepX, w - x0);
        const chh = Math.min(stepY, h - y0);
        octx.putImageData(tileOut, (wx) * s, (wy) * s, (x0 - wx) * s, (y0 - wy) * s, cw * s, chh * s);
      }
    }
  }
}
