"""将 ExamFlow 打包为单个可直接发送到手机/平板离线打开的 HTML 文件（内嵌题库与猫娘挂宠图）。"""

from __future__ import annotations

import base64
import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
SEED_FILE = BASE_DIR / "data" / "seed_gaoshu.json"
MASCOT_PNG = STATIC_DIR / "mascot.png"
OUT_FILE = BASE_DIR / "dist" / "ExamFlow-手机离线版.html"


def build() -> Path:
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    css = (STATIC_DIR / "styles.css").read_text(encoding="utf-8")
    js = (STATIC_DIR / "app.js").read_text(encoding="utf-8")
    seed = json.loads(SEED_FILE.read_text(encoding="utf-8"))

    mascot_data_uri = ""
    if MASCOT_PNG.is_file():
        b64 = base64.b64encode(MASCOT_PNG.read_bytes()).decode("ascii")
        mascot_data_uri = f"data:image/png;base64,{b64}"

    seed_script = (
        "<script>window.__EXAMFLOW_OFFLINE__ = true;"
        f"window.__EXAMFLOW_SEED__ = {json.dumps(seed, ensure_ascii=False)};"
        f"window.__EXAMFLOW_MASCOT_SRC__ = {json.dumps(mascot_data_uri)};</script>"
    )

    bundled = html.replace(
        '<link rel="stylesheet" href="/styles.css" />',
        f"<style>\n{css}\n</style>",
    ).replace(
        '<link rel="manifest" href="/manifest.json" />',
        "",
    ).replace(
        '<script type="module" src="/app.js"></script>',
        f"{seed_script}\n<script>\n{js}\n</script>",
    )

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(bundled, encoding="utf-8")
    print(f"OFFLINE_BUNDLE_OK: {OUT_FILE} ({OUT_FILE.stat().st_size / 1024:.1f} KB)")
    return OUT_FILE


if __name__ == "__main__":
    build()
