/**
 * Real-time GPU video upscaler & polish renderer (WebGL2).
 *
 * Runs directly on the browser's GPU at video framerate (zero server load,
 * zero re-encoding wait):
 *   1. Edge-preserving luma-weighted bilateral deblock/denoise (reduces
 *      macroblocking on low-bitrate 360p/480p web streams).
 *   2. Contrast Adaptive Sharpening (CAS) — sharpens real edges while
 *      clamping flat/noisy regions to prevent ringing/halos.
 *   3. Subtle S-curve micro-contrast and vibrance polish.
 *   4. Optional split-screen before/after comparison divider.
 */

export type PolishPreset = "off" | "subtle" | "crisp" | "vivid";

export const POLISH_PRESETS: readonly PolishPreset[] = ["off", "subtle", "crisp", "vivid"] as const;

interface PresetParams {
  deblock: number;
  sharpness: number;
  contrast: number;
  vibrance: number;
  scaleFactor: number;
}

const PRESET_PARAMS: Record<Exclude<PolishPreset, "off">, PresetParams> = {
  subtle: { deblock: 0.22, sharpness: 0.44, contrast: 1.03, vibrance: 1.05, scaleFactor: 1.5 },
  crisp: { deblock: 0.36, sharpness: 0.78, contrast: 1.06, vibrance: 1.09, scaleFactor: 2.0 },
  vivid: { deblock: 0.44, sharpness: 0.9, contrast: 1.11, vibrance: 1.16, scaleFactor: 2.0 },
};

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uDeblock;
uniform float uSharpness;
uniform float uContrast;
uniform float uVibrance;
uniform float uSplit; // < 0 = disabled, 0..1 = divider x position

in vec2 vUv;
out vec4 fragColor;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Fast 5-tap edge-preserving bilateral deblock/denoise
vec3 deblockSample(vec2 uv, float strength) {
  vec3 c = texture(uTex, uv).rgb;
  if (strength <= 0.001) return c;
  float lc = luma(c);
  vec3 acc = c;
  float wsum = 1.0;

  vec2 offs[4] = vec2[4](
    vec2(uTexel.x, 0.0),
    vec2(-uTexel.x, 0.0),
    vec2(0.0, uTexel.y),
    vec2(0.0, -uTexel.y)
  );
  // Sigma tuned to smooth 8x8/4x4 compression blocks while preserving real edges
  float sigma = 0.065;
  for (int i = 0; i < 4; i++) {
    vec3 s = texture(uTex, uv + offs[i]).rgb;
    float d = abs(luma(s) - lc);
    float w = exp(-(d * d) / (2.0 * sigma * sigma)) * strength;
    acc += s * w;
    wsum += w;
  }
  return acc / wsum;
}

void main() {
  vec3 raw = texture(uTex, vUv).rgb;

  // Before/after split-screen compare
  if (uSplit >= 0.0) {
    if (abs(vUv.x - uSplit) < max(uTexel.x * 0.75, 0.0015)) {
      fragColor = vec4(1.0, 1.0, 1.0, 1.0);
      return;
    }
    if (vUv.x < uSplit) {
      fragColor = vec4(raw, 1.0);
      return;
    }
  }

  // 1. Edge-preserving deblock around the 5-tap CAS cross
  vec3 c = deblockSample(vUv, uDeblock);
  vec3 n = deblockSample(vUv + vec2(0.0, -uTexel.y), uDeblock * 0.5);
  vec3 s = deblockSample(vUv + vec2(0.0,  uTexel.y), uDeblock * 0.5);
  vec3 e = deblockSample(vUv + vec2( uTexel.x, 0.0), uDeblock * 0.5);
  vec3 w = deblockSample(vUv + vec2(-uTexel.x, 0.0), uDeblock * 0.5);

  // 2. Contrast Adaptive Sharpening (CAS)
  float lc = luma(c);
  float ln = luma(n);
  float ls = luma(s);
  float le = luma(e);
  float lw = luma(w);

  float mn = min(lc, min(min(ln, ls), min(le, lw)));
  float mx = max(lc, max(max(ln, ls), max(le, lw)));
  float amp = clamp(min(mn, 1.0 - mx) / max(mx, 0.0001), 0.0, 1.0);
  amp = sqrt(amp);

  float peak = -1.0 / mix(8.0, 4.2, clamp(uSharpness, 0.0, 1.0));
  float weight = amp * peak;

  vec3 sharp = (c + (n + s + e + w) * weight) / (1.0 + 4.0 * weight);
  sharp = clamp(sharp, 0.0, 1.0);

  // 3. Subtle S-curve contrast + vibrance (protects already-saturated skin/reds)
  vec3 col = clamp((sharp - 0.5) * uContrast + 0.5, 0.0, 1.0);
  float l = luma(col);
  float maxC = max(col.r, max(col.g, col.b));
  float minC = min(col.r, min(col.g, col.b));
  float sat = maxC - minC;
  float vib = 1.0 + (uVibrance - 1.0) * (1.0 - sat);
  col = clamp(mix(vec3(l), col, vib), 0.0, 1.0);

  fragColor = vec4(col, 1.0);
}
`;

export class WebGLPolishRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private vao: WebGLVertexArrayObject | null;
  private uTexel: WebGLUniformLocation | null;
  private uDeblock: WebGLUniformLocation | null;
  private uSharpness: WebGLUniformLocation | null;
  private uContrast: WebGLUniformLocation | null;
  private uVibrance: WebGLUniformLocation | null;
  private uSplit: WebGLUniformLocation | null;
  private disposed = false;

  private constructor(gl: WebGL2RenderingContext, program: WebGLProgram, texture: WebGLTexture) {
    this.gl = gl;
    this.program = program;
    this.texture = texture;
    this.vao = gl.createVertexArray();
    this.uTexel = gl.getUniformLocation(program, "uTexel");
    this.uDeblock = gl.getUniformLocation(program, "uDeblock");
    this.uSharpness = gl.getUniformLocation(program, "uSharpness");
    this.uContrast = gl.getUniformLocation(program, "uContrast");
    this.uVibrance = gl.getUniformLocation(program, "uVibrance");
    this.uSplit = gl.getUniformLocation(program, "uSplit");
  }

  static create(canvas: HTMLCanvasElement): WebGLPolishRenderer | null {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) return null;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    const texture = gl.createTexture();
    if (!texture) {
      gl.deleteProgram(program);
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    return new WebGLPolishRenderer(gl, program, texture);
  }

  render(video: HTMLVideoElement, preset: Exclude<PolishPreset, "off">, splitX: number | null): boolean {
    if (this.disposed || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return false;
    }
    const { gl } = this;
    const params = PRESET_PARAMS[preset];
    const targetW = Math.min(3840, Math.round(video.videoWidth * params.scaleFactor));
    const targetH = Math.min(2160, Math.round(video.videoHeight * params.scaleFactor));

    if (gl.canvas.width !== targetW || gl.canvas.height !== targetH) {
      gl.canvas.width = targetW;
      gl.canvas.height = targetH;
    }

    gl.viewport(0, 0, targetW, targetH);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      return false;
    }

    gl.uniform2f(this.uTexel, 1 / video.videoWidth, 1 / video.videoHeight);
    gl.uniform1f(this.uDeblock, params.deblock);
    gl.uniform1f(this.uSharpness, params.sharpness);
    gl.uniform1f(this.uContrast, params.contrast);
    gl.uniform1f(this.uVibrance, params.vibrance);
    gl.uniform1f(this.uSplit, splitX ?? -1.0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const { gl } = this;
    if (this.vao) gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.texture);
    gl.deleteProgram(this.program);
  }
}
