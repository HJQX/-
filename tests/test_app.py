"""ExamFlow 后端、艾宾浩斯算法、题库导入与 HTTP API 自动化测试。"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.request
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

from db import get_connection, init_db
from importer.parse_import import import_json_file, import_payload, parse_markdown_bank
from server import create_handler
from srs import compute_next_srs


class TestExamFlow(unittest.TestCase):
    def test_srs_progression_and_mistake_clearing(self) -> None:
        base_time = datetime(2026, 12, 21, 10, 0, tzinfo=timezone.utc)
        r_again = compute_next_srs(rating="again", reps=1, lapses=0, ease=2.5, interval_days=1.0, now=base_time)
        self.assertEqual(r_again.is_mistake, 1)
        self.assertEqual(r_again.reps, 0)
        self.assertEqual(r_again.lapses, 1)
        self.assertEqual(r_again.interval_days, 0.0)

        r_good1 = compute_next_srs(rating="good", reps=0, lapses=1, ease=r_again.ease, interval_days=0.0, is_mistake=1, now=base_time)
        self.assertEqual(r_good1.reps, 1)
        self.assertEqual(r_good1.interval_days, 1.0)
        self.assertEqual(r_good1.is_mistake, 1)

        r_good2 = compute_next_srs(rating="good", reps=r_good1.reps, lapses=1, ease=r_good1.ease, interval_days=r_good1.interval_days, is_mistake=1, now=base_time)
        self.assertEqual(r_good2.reps, 2)
        self.assertEqual(r_good2.interval_days, 3.0)
        self.assertEqual(r_good2.is_mistake, 0)

    def test_seed_gaoshu_idempotent_import(self) -> None:
        seed_path = BASE_DIR / "data" / "seed_gaoshu.json"
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "test.db"
            r1 = import_json_file(seed_path, db_path=db_path)
            self.assertEqual(r1["subject_name"], "高等数学")
            self.assertEqual(r1["questions_added"], 81)
            self.assertEqual(r1["flashcards_added"], 15)

            r2 = import_json_file(seed_path, db_path=db_path)
            self.assertEqual(r2["questions_added"], 0)
            self.assertEqual(r2["questions_updated"], 81)

    def test_markdown_parser(self) -> None:
        md = "## 矩阵\n### [计算题] 求行列式\n计算 $\\det(I)$\n答案：1\n解析：1. 单位矩阵行列式为 1。\n"
        payload = parse_markdown_bank(md, subject_name="线性代数")
        self.assertEqual(payload["subject"]["name"], "线性代数")
        self.assertEqual(len(payload["questions"]), 1)
        self.assertEqual(payload["questions"][0]["answer_md"], "1")

    def test_http_api_smoke(self) -> None:
        os.environ["EXAMFLOW_QUIET"] = "1"
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "api.db"
            init_db(db_path)
            import_json_file(BASE_DIR / "data" / "seed_gaoshu.json", db_path=db_path)

            server = ThreadingHTTPServer(("127.0.0.1", 0), create_handler(db_path))
            port = server.server_port
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

                def get_json(path: str):
                    with opener.open(f"http://127.0.0.1:{port}{path}", timeout=5) as resp:
                        self.assertEqual(resp.status, 200)
                        return json.loads(resp.read().decode("utf-8"))

                def post_json(path: str, body: dict):
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{port}{path}",
                        data=json.dumps(body).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with opener.open(req, timeout=5) as resp:
                        self.assertIn(resp.status, (200, 201))
                        return json.loads(resp.read().decode("utf-8"))

                ov = get_json("/api/overview")
                self.assertEqual(len(ov["subjects"]), 1)
                self.assertEqual(ov["subjects"][0]["total_questions"], 81)
                self.assertEqual(ov["subjects"][0]["exam_date"], "2027-01-15")

                qs = get_json("/api/questions?q_type=%E9%80%89%E6%8B%A9%E9%A2%98")
                self.assertEqual(len(qs["questions"]), 30)

                qid = qs["questions"][0]["id"]
                rev = post_json(f"/api/questions/{qid}/review", {"rating": "again", "mode": "practice", "note": "再算一遍"})
                self.assertTrue(rev["srs"]["is_mistake"])

                fcs = get_json("/api/flashcards")
                self.assertEqual(len(fcs["flashcards"]), 15)

                mock = post_json("/api/mock-exam", {"subject_id": ov["subjects"][0]["id"], "count": 5})
                self.assertEqual(len(mock["questions"]), 5)

                imp = post_json("/api/import", {"format": "markdown", "subject_name": "大学物理", "content": "## 力学\n### [填空题] 牛顿第二定律\n$F=$__\n答案：$ma$\n"})
                self.assertEqual(imp["questions_added"], 1)

                conn = get_connection(db_path)
                try:
                    sub_cnt = conn.execute("SELECT COUNT(*) AS c FROM subjects").fetchone()["c"]
                    self.assertEqual(sub_cnt, 2)
                finally:
                    conn.close()
            finally:
                server.shutdown()
                server.server_close()

    def test_v13_assets_and_katex_sync_loading(self) -> None:
        html = (BASE_DIR / "static" / "index.html").read_text(encoding="utf-8")
        app_js = (BASE_DIR / "static" / "app.js").read_text(encoding="utf-8")
        manifest = (BASE_DIR / "android-apk" / "app" / "src" / "main" / "AndroidManifest.xml").read_text(encoding="utf-8")
        gradle = (BASE_DIR / "android-apk" / "app" / "build.gradle.kts").read_text(encoding="utf-8")
        main_java = (BASE_DIR / "android-apk" / "app" / "src" / "main" / "java" / "com" / "examflow" / "app" / "MainActivity.java").read_text(encoding="utf-8")

        self.assertIn('data-theme="macaron"', html)
        self.assertNotIn('defer src="https://cdn.jsdelivr.net/npm/katex', html)
        self.assertNotIn("<select ", html)
        self.assertTrue((BASE_DIR / "static" / "mascot.png").is_file())
        self.assertTrue((BASE_DIR / "static" / "assets" / "audio" / "Ya1.mp3").is_file())
        self.assertTrue((BASE_DIR / "static" / "assets" / "audio" / "Ya2.mp3").is_file())
        self.assertIn("split-pad-overlay", html)
        self.assertIn("mainPadZoomReset", html)
        self.assertIn("mainPadDelPage", html)

        # v1.4.0 核心回归断言
        self.assertIn("function localDay(", app_js)
        self.assertIn("function fnv1aHash(", app_js)
        self.assertIn("function openPadIdb(", app_js)
        self.assertIn("esc(state.gradedResult.message)", app_js)
        self.assertIn("window.__handleAndroidBack", app_js)
        self.assertIn("recordObjectiveResult", app_js)
        self.assertNotIn("android.permission.INTERNET", manifest)
        self.assertIn('arm64-v8a', gradle)
        self.assertIn("shouldOverrideUrlLoading", main_java)
        self.assertIn("ExamFlowStore", main_java)


if __name__ == "__main__":
    unittest.main()
