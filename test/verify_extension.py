"""Static & MV3 compliance verifier for Subtitle Masker Chrome extension."""
import json
import os
import re
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_png_dimensions(path: str) -> tuple[int, int]:
    with open(path, "rb") as f:
        header = f.read(24)
    assert header[:8] == b"\x89PNG\r\n\x1a\n", f"Not a valid PNG: {path}"
    assert header[12:16] == b"IHDR", f"Missing IHDR chunk: {path}"
    width, height = struct.unpack(">II", header[16:24])
    return width, height


def verify_html_csp(html_path: str, label: str) -> str:
    assert os.path.isfile(html_path), f"Missing HTML file: {html_path}"
    with open(html_path, "r", encoding="utf-8") as f:
        html = f.read()

    inline_scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>", html, flags=re.IGNORECASE)
    assert not inline_scripts, f"Inline <script> found in {label}: {inline_scripts}"
    inline_handlers = re.findall(r"\son[a-z]+\s*=", html, flags=re.IGNORECASE)
    assert not inline_handlers, f"Inline event handler found in {label}: {inline_handlers}"

    base_dir = os.path.dirname(html_path)
    for src in re.findall(r'<script[^>]*\bsrc=["\']([^"\']+)["\']', html, flags=re.IGNORECASE):
        assert not src.startswith(("http://", "https://", "//")), (
            f"Remote script not allowed in MV3 ({label}): {src}"
        )
        resolved = os.path.normpath(os.path.join(base_dir, src))
        assert os.path.isfile(resolved), f"Missing script referenced in {label}: {src} -> {resolved}"

    print(f"[OK] {label} passes CSP & local script checks")
    return html


def main() -> None:
    manifest_path = os.path.join(ROOT, "manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    # 1. Manifest V3 checks
    assert manifest.get("manifest_version") == 3, "manifest_version must be 3"
    assert "browser_action" not in manifest, "MV2 browser_action found"
    assert "action" in manifest, "action key must be present"
    assert "default_popup" in manifest["action"], "default_popup missing"
    assert "offscreen" in manifest.get("permissions", []), "offscreen permission missing"

    sw_rel = manifest.get("background", {}).get("service_worker")
    assert sw_rel, "background.service_worker missing"
    assert os.path.isfile(os.path.join(ROOT, sw_rel)), f"Missing service worker: {sw_rel}"
    print(f"[OK] background.service_worker -> {sw_rel}")

    csp_ext = manifest.get("content_security_policy", {}).get("extension_pages", "")
    assert "'wasm-unsafe-eval'" in csp_ext, "extension_pages CSP must include 'wasm-unsafe-eval'"
    assert "'unsafe-eval'" not in csp_ext, "MV3 forbids 'unsafe-eval' in extension_pages CSP"
    print(f"[OK] extension_pages CSP -> {csp_ext}")

    # 2. Verify all icons exist and match declared dimensions
    for section_name, icon_map in [
        ("icons", manifest.get("icons", {})),
        ("action.default_icon", manifest.get("action", {}).get("default_icon", {})),
    ]:
        for size_str, rel_path in icon_map.items():
            expected = int(size_str)
            full_path = os.path.join(ROOT, rel_path)
            assert os.path.isfile(full_path), f"Missing icon ({section_name}): {rel_path}"
            w, h = read_png_dimensions(full_path)
            assert (w, h) == (expected, expected), (
                f"Icon {rel_path} dimensions {w}x{h} != {expected}x{expected}"
            )
            print(f"[OK] {section_name}[{size_str}] -> {rel_path} ({w}x{h})")

    # 3. Verify all content_scripts files exist
    manifest_cs_files = []
    for cs in manifest.get("content_scripts", []):
        for rel_js in cs.get("js", []):
            full_js = os.path.join(ROOT, rel_js)
            assert os.path.isfile(full_js), f"Missing content script: {rel_js}"
            manifest_cs_files.append(rel_js)
            print(f"[OK] content_script -> {rel_js}")

    # 4. CSP & MV3 hygiene checks on popup.html and offscreen.html
    popup_html_path = os.path.join(ROOT, manifest["action"]["default_popup"])
    popup_html = verify_html_csp(popup_html_path, "popup/popup.html")
    verify_html_csp(os.path.join(ROOT, "offscreen/offscreen.html"), "offscreen/offscreen.html")

    # 4b. Verify every getElementById() in popup.js exists in popup.html
    popup_js_path = os.path.join(ROOT, "popup/popup.js")
    with open(popup_js_path, "r", encoding="utf-8") as f:
        popup_js = f.read()
    js_ids = re.findall(r"getElementById\(['\"]([^'\"]+)['\"]\)", popup_js)
    missing_ids = [el_id for el_id in js_ids if f'id="{el_id}"' not in popup_html]
    assert not missing_ids, f"Missing DOM IDs in popup.html: {missing_ids}"
    print(f"[OK] All {len(js_ids)} popup.js DOM IDs exist in popup.html")

    # 4c. Verify popup.js CONTENT_SCRIPT_FILES matches manifest.json
    cs_block = re.search(r"CONTENT_SCRIPT_FILES\s*=\s*\[([^\]]+)\]", popup_js)
    assert cs_block, "CONTENT_SCRIPT_FILES not found in popup.js"
    popup_cs_files = re.findall(r"['\"]([^'\"]+)['\"]", cs_block.group(1))
    assert popup_cs_files == manifest_cs_files, (
        f"popup.js CONTENT_SCRIPT_FILES mismatch:\n  popup={popup_cs_files}\n  manifest={manifest_cs_files}"
    )
    print(f"[OK] popup.js CONTENT_SCRIPT_FILES matches manifest.json ({len(popup_cs_files)} files)")

    # 5. Check bundled AI runtime & ONNX model assets
    ai_assets = [
        ("vendor/ort/ort.webgpu.min.js", 150_000, None),
        ("vendor/ort/ort-wasm-simd-threaded.jsep.mjs", 15_000, None),
        ("vendor/ort/ort-wasm-simd-threaded.jsep.wasm", 5_000_000, b"\x00asm"),
        ("models/ch_PP-OCRv4_det_infer.onnx", 4_000_000, None),
    ]
    for rel_asset, min_bytes, magic in ai_assets:
        full_asset = os.path.join(ROOT, rel_asset)
        assert os.path.isfile(full_asset), f"Missing AI asset: {rel_asset}"
        size = os.path.getsize(full_asset)
        assert size >= min_bytes, f"AI asset too small: {rel_asset} ({size} < {min_bytes})"
        if magic:
            with open(full_asset, "rb") as f:
                head = f.read(len(magic))
            assert head == magic, f"Invalid header for {rel_asset}: {head!r}"
        print(f"[OK] AI asset -> {rel_asset} ({size:,} bytes)")

    # 6. Check extension JS files for forbidden MV2 APIs, eval(), and .then() chains
    js_files = [
        "shared/defaults.js",
        "shared/text-detector-core.js",
        "shared/dbnet-postprocess.js",
        "shared/frame-scheduler.js",
        "background/service-worker.js",
        "offscreen/offscreen.js",
        "content/video-tracker.js",
        "content/ai-backend.js",
        "content/subtitle-detector.js",
        "content/overlay.js",
        "content/content.js",
        "popup/popup.js",
    ]
    for rel_js in js_files:
        full_js = os.path.join(ROOT, rel_js)
        assert os.path.isfile(full_js), f"Missing JS file: {rel_js}"
        with open(full_js, "r", encoding="utf-8") as f:
            src = f.read()
        assert "eval(" not in src, f"eval() found in {rel_js}"
        assert "new Function(" not in src, f"new Function() found in {rel_js}"
        assert "chrome.browserAction" not in src, f"MV2 browserAction in {rel_js}"
        assert ".then(" not in src, f".then() chain found in {rel_js} (prefer async/await)"
        print(f"[OK] JS hygiene passed: {rel_js}")

    print("\nALL EXTENSION CHECKS PASSED!")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as exc:
        print(f"[FAIL] {exc}", file=sys.stderr)
        sys.exit(1)
