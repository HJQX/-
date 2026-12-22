"""将 ExamFlow 打包为单个可直接发送到手机/平板离线打开的 HTML 文件（内嵌题库、猫娘挂宠图与橡皮鸭音效）。"""

from __future__ import annotations

import base64
import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
SEED_FILE = BASE_DIR / "data" / "seed_gaoshu.json"
MASCOT_PNG = STATIC_DIR / "mascot.png"
AUDIO_Y1 = STATIC_DIR / "assets" / "audio" / "Ya1.mp3"
AUDIO_Y2 = STATIC_DIR / "assets" / "audio" / "Ya2.mp3"
OUT_FILE = BASE_DIR / "dist" / "ExamFlow-手机离线版.html"


def _to_data_uri(path: Path, mime: str) -> str:
    if not path.is_file():
        return ""
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{b64}"


def build() -> Path:
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    css = (STATIC_DIR / "styles.css").read_text(encoding="utf-8")
    js = (STATIC_DIR / "app.js").read_text(encoding="utf-8")
    seed = json.loads(SEED_FILE.read_text(encoding="utf-8"))

    mascot_data_uri = _to_data_uri(MASCOT_PNG, "image/png")
    y1_uri = _to_data_uri(AUDIO_Y1, "audio/mpeg")
    y2_uri = _to_data_uri(AUDIO_Y2, "audio/mpeg")

    seed_script = (
        "<script>window.__EXAMFLOW_OFFLINE__ = true;"
        f"window.__EXAMFLOW_SEED__ = {json.dumps(seed, ensure_ascii=False)};"
        f"window.__EXAMFLOW_MASCOT_SRC__ = {json.dumps(mascot_data_uri)};"
        f"window.__EXAMFLOW_AUDIO_Y1__ = {json.dumps(y1_uri)};"
        f"window.__EXAMFLOW_AUDIO_Y2__ = {json.dumps(y2_uri)};</script>"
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
