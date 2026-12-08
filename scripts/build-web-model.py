"""`pnpm models:web`: builds the in-browser upscaler models (ONNX) from the official Real-ESRGAN weights.

Deterministic and torch-free: the .pth files are read with zipfile + pickle + numpy and the SRVGGNetCompact
graph is written with the `onnx` helper API. Output: apps/web/public/models/<name>.onnx (+ models.json).
Needs: python -m pip install numpy onnx. Re-run with --force to rebuild.

Verification (no browser needed):
  1. onnx.checker on every model.
  2. onnx's reference runtime vs. a plain-numpy forward pass on a random 12x12 image (catches graph wiring bugs).
  3. If tools/realesrgan (ncnn-vulkan, from `pnpm tools:upscaler`) exists: our animevideov3 ONNX vs the official
     ncnn build of the same model on a real image, interior PSNR must be > 45 dB (catches weight-parsing bugs).
"""

import io
import json
import os
import pickle
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from collections import OrderedDict

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "tools", "models-src")
OUT = os.path.join(ROOT, "apps", "web", "public", "models")
RELEASE = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0"

# SRVGGNetCompact configs (Real-ESRGAN, BSD-3-Clause)
MODELS = {
    "realesr-general-x4v3": {"num_conv": 32, "scale": 4, "label": "AI · real footage", "note": "Real-ESRGAN general v3: best for live action"},
    "realesr-animevideov3": {"num_conv": 16, "scale": 4, "label": "AI · fast", "note": "Real-ESRGAN anime video v3: twice as fast, great for animation"},
}
FORCE = "--force" in sys.argv


def ok(name, cond, detail=""):
    print(f"{'✓' if cond else '✗'} {name}{('  ' + detail) if detail else ''}")
    if not cond:
        sys.exit(1)


# ---------------------------------------------------------------- .pth reader (no torch)

DTYPES = {"FloatStorage": np.float32, "HalfStorage": np.float16, "DoubleStorage": np.float64, "LongStorage": np.int64, "IntStorage": np.int32}


def load_pth(path):
    zf = zipfile.ZipFile(path)
    prefix = zf.namelist()[0].split("/")[0]

    class Storage:
        def __init__(self, dtype):
            self.dtype = dtype

    def rebuild_tensor(storage, offset, size, stride, *_):
        flat = storage
        itemsize = flat.dtype.itemsize
        return np.lib.stride_tricks.as_strided(flat[offset:], shape=tuple(size), strides=tuple(s * itemsize for s in stride)).copy()

    class Unpickler(pickle.Unpickler):
        def find_class(self, module, name):
            if module == "torch._utils" and name == "_rebuild_tensor_v2":
                return rebuild_tensor
            if module == "torch" and name in DTYPES:
                return DTYPES[name]
            if module == "collections" and name == "OrderedDict":
                return OrderedDict
            raise pickle.UnpicklingError(f"refusing to load {module}.{name}")

        def persistent_load(self, pid):
            _, dtype, key, _location, _numel = pid
            return np.frombuffer(zf.read(f"{prefix}/data/{key}"), dtype=dtype)

    state = Unpickler(io.BytesIO(zf.read(f"{prefix}/data.pkl"))).load()
    for k in ("params_ema", "params"):
        if isinstance(state, dict) and k in state:
            state = state[k]
    return {k: np.asarray(v, dtype=np.float32) for k, v in state.items()}


# ---------------------------------------------------------------- graph

def build_onnx(w, num_conv, scale):
    nodes, inits = [], []

    def init(name, arr):
        inits.append(numpy_helper.from_array(arr.astype(np.float32), name))
        return name

    x = "input"
    idx = 0
    for i in range(num_conv + 2):
        wn, bn = f"body.{idx}.weight", f"body.{idx}.bias"
        y = f"conv{i}"
        nodes.append(helper.make_node("Conv", [x, init(wn, w[wn]), init(bn, w[bn])], [y], kernel_shape=[3, 3], pads=[1, 1, 1, 1]))
        x = y
        idx += 1
        if i < num_conv + 1:  # every conv but the last is followed by PReLU
            pn = f"body.{idx}.weight"
            y = f"act{i}"
            nodes.append(helper.make_node("PRelu", [x, init(pn, w[pn].reshape(-1, 1, 1))], [y]))
            x = y
            idx += 1
    nodes.append(helper.make_node("DepthToSpace", [x], ["shuffled"], blocksize=scale, mode="CRD"))
    init("scales", np.array([1, 1, scale, scale], dtype=np.float32))
    nodes.append(helper.make_node("Resize", ["input", "", "scales"], ["base"], mode="nearest"))
    nodes.append(helper.make_node("Add", ["shuffled", "base"], ["output"]))
    graph = helper.make_graph(
        nodes,
        "srvgg",
        [helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, "h", "w"])],
        [helper.make_tensor_value_info("output", TensorProto.FLOAT, [1, 3, "H", "W"])],
        inits,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], producer_name="vpd build-web-model")
    model.ir_version = 8
    onnx.checker.check_model(model)
    return model


# ---------------------------------------------------------------- numpy reference

def conv3x3(x, wt, b):
    c, h, wd = x.shape
    p = np.pad(x, ((0, 0), (1, 1), (1, 1)))
    cols = np.stack([p[:, i : i + h, j : j + wd] for i in range(3) for j in range(3)], axis=1)  # c, 9, h, w (im2col)
    return np.tensordot(wt.reshape(wt.shape[0], c * 9), cols.reshape(c * 9, h * wd), axes=1).reshape(-1, h, wd) + b[:, None, None]


def forward_numpy(w, num_conv, scale, img):
    x = img
    idx = 0
    for i in range(num_conv + 2):
        x = conv3x3(x, w[f"body.{idx}.weight"], w[f"body.{idx}.bias"])
        idx += 1
        if i < num_conv + 1:
            a = w[f"body.{idx}.weight"].reshape(-1, 1, 1)
            x = np.where(x >= 0, x, a * x)
            idx += 1
    c = x.shape[0] // (scale * scale)
    h, wd = x.shape[1:]
    x = x.reshape(c, scale, scale, h, wd).transpose(0, 3, 1, 4, 2).reshape(c, h * scale, wd * scale)
    return x + img.repeat(scale, axis=1).repeat(scale, axis=2)


# ---------------------------------------------------------------- main

def main():
    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    manifest = []
    from onnx.reference import ReferenceEvaluator

    for name, cfg in MODELS.items():
        out = os.path.join(OUT, f"{name}.onnx")
        src = os.path.join(CACHE, f"{name}.pth")
        if not os.path.exists(src):
            print(f"downloading {name}.pth")
            urllib.request.urlretrieve(f"{RELEASE}/{name}.pth", src)
        w = load_pth(src)
        ok(f"{name}: weights", len(w) == 3 * (cfg["num_conv"] + 2) - 1, f"{len(w)} tensors, {sum(v.size for v in w.values()):,} params")
        if FORCE or not os.path.exists(out):
            model = build_onnx(w, cfg["num_conv"], cfg["scale"])
            onnx.save(model, out)
        model = onnx.load(out)
        ok(f"{name}: onnx checker", True, f"{os.path.getsize(out) / 1e6:.1f} MB")

        rng = np.random.default_rng(0)
        img = rng.random((3, 12, 12), dtype=np.float32)
        got = ReferenceEvaluator(model).run(None, {"input": img[None]})[0][0]
        want = forward_numpy(w, cfg["num_conv"], cfg["scale"], img)
        err = float(np.abs(got - want).max())
        ok(f"{name}: graph matches numpy reference", err < 1e-3, f"max abs err {err:.2e}")
        manifest.append({"id": name, "file": f"models/{name}.onnx", "scale": cfg["scale"], "label": cfg["label"], "note": cfg["note"]})

    with open(os.path.join(OUT, "models.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    cross_check_ncnn()


def cross_check_ncnn():
    """Same model, two independent implementations: official ncnn build vs our ONNX (via numpy, CPU)."""
    exe = os.path.join(ROOT, "tools", "realesrgan", "realesrgan-ncnn-vulkan.exe" if os.name == "nt" else "realesrgan-ncnn-vulkan")
    if not os.path.exists(exe):
        print("· ncnn cross-check skipped (run `pnpm tools:upscaler` to enable)")
        return
    tmp = tempfile.mkdtemp(prefix="vpd-model-")
    src_png, ncnn_png, raw = (os.path.join(tmp, n) for n in ("in.png", "ncnn.png", "in.rgb"))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=160x96", "-frames:v", "1", src_png], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src_png, "-f", "rawvideo", "-pix_fmt", "rgb24", raw], check=True)
    subprocess.run([exe, "-i", src_png, "-o", ncnn_png, "-n", "realesr-animevideov3", "-s", "4", "-m", os.path.join(os.path.dirname(exe), "models")], check=True, capture_output=True)
    ncnn = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", ncnn_png, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], check=True, capture_output=True).stdout, np.uint8)
    img = np.frombuffer(open(raw, "rb").read(), np.uint8).reshape(96, 160, 3).transpose(2, 0, 1).astype(np.float32) / 255
    w = load_pth(os.path.join(CACHE, "realesr-animevideov3.pth"))
    ours = np.round(np.clip(forward_numpy(w, 16, 4, img), 0, 1).transpose(1, 2, 0) * 255) / 255
    ncnn = ncnn.reshape(384, 640, 3).astype(np.float32) / 255
    inner = (slice(64, -64), slice(64, -64))  # ncnn pads tile borders differently; compare the interior
    mse = float(np.mean((ours[inner] - ncnn[inner]) ** 2))
    psnr = 10 * np.log10(1 / max(mse, 1e-12))
    ok("animevideov3: matches the official ncnn build", psnr > 45, f"interior PSNR {psnr:.1f} dB")


if __name__ == "__main__":
    main()
