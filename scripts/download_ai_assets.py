"""Downloads pinned ONNX Runtime Web (WebGPU + JSEP WASM) and PP-OCRv4 Mobile Det ONNX assets."""
import hashlib
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORT_VERSION = "1.21.0"

ASSETS = [
    {
        "rel_path": "vendor/ort/ort.webgpu.min.js",
        "urls": [
            f"https://cdn.jsdelivr.net/npm/onnxruntime-web@{ORT_VERSION}/dist/ort.webgpu.min.js",
            f"https://unpkg.com/onnxruntime-web@{ORT_VERSION}/dist/ort.webgpu.min.js",
        ],
        "min_bytes": 150_000,
        "magic": None,
    },
    {
        "rel_path": "vendor/ort/ort-wasm-simd-threaded.jsep.mjs",
        "urls": [
            f"https://cdn.jsdelivr.net/npm/onnxruntime-web@{ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.mjs",
            f"https://unpkg.com/onnxruntime-web@{ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.mjs",
        ],
        "min_bytes": 15_000,
        "magic": None,
    },
    {
        "rel_path": "vendor/ort/ort-wasm-simd-threaded.jsep.wasm",
        "urls": [
            f"https://cdn.jsdelivr.net/npm/onnxruntime-web@{ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.wasm",
            f"https://unpkg.com/onnxruntime-web@{ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.wasm",
        ],
        "min_bytes": 5_000_000,
        "magic": b"\x00asm",
    },
    {
        "rel_path": "models/ch_PP-OCRv4_det_infer.onnx",
        "urls": [
            "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx",
            "https://huggingface.co/breezedeus/cnstd-ppocr-ch_PP-OCRv4_det/resolve/main/ch_PP-OCRv4_det_infer.onnx",
        ],
        "min_bytes": 4_000_000,
        "magic": None,
    },
]


def download_file(urls: list[str], dest_path: str, min_bytes: int, magic: bytes | None) -> None:
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    last_err = None
    for url in urls:
        try:
            print(f"Downloading {url} -> {os.path.relpath(dest_path, ROOT)}")
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "SubtitleMasker-AssetDownloader/1.0"},
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read()
            if len(data) < min_bytes:
                raise ValueError(f"Downloaded file too small ({len(data)} < {min_bytes} bytes)")
            if magic and not data.startswith(magic):
                raise ValueError(f"Invalid magic header (expected {magic!r}, got {data[:8]!r})")
            if data[:15].lstrip().lower().startswith(b"<!doctype html") or data[:6].lstrip().lower().startswith(b"<html"):
                raise ValueError("Received HTML error page instead of binary/JS asset")
            tmp_path = dest_path + ".tmp"
            with open(tmp_path, "wb") as f:
                f.write(data)
            os.replace(tmp_path, dest_path)
            digest = hashlib.sha256(data).hexdigest()[:16]
            print(f"  [OK] {len(data):,} bytes (sha256:{digest}...)")
            return
        except Exception as exc:
            last_err = exc
            print(f"  [WARN] Failed from {url}: {exc}", file=sys.stderr)
    raise RuntimeError(f"All mirrors failed for {dest_path}: {last_err}")


def main() -> None:
    force = "--force" in sys.argv
    total_bytes = 0
    for asset in ASSETS:
        dest = os.path.join(ROOT, asset["rel_path"])
        if not force and os.path.isfile(dest) and os.path.getsize(dest) >= asset["min_bytes"]:
            size = os.path.getsize(dest)
            print(f"[SKIP] Already present: {asset['rel_path']} ({size:,} bytes)")
            total_bytes += size
            continue
        download_file(asset["urls"], dest, asset["min_bytes"], asset["magic"])
        total_bytes += os.path.getsize(dest)
    print(f"\nAll AI assets ready! Total size: {total_bytes / (1024 * 1024):.2f} MB")


if __name__ == "__main__":
    main()
