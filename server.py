"""ExamFlow 期末复习工作台 - 零依赖 Python 3.12 Web 服务与 REST API。"""

from __future__ import annotations

import json
import mimetypes
import os
import random
import re
import socket
import sys
from datetime import date, datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
SEED_FILE = BASE_DIR / "data" / "seed_gaoshu.json"

sys.path.insert(0, str(BASE_DIR))

from db import DEFAULT_DB_PATH, ensure_chapter, ensure_subject, get_connection, init_db, safe_json_loads, utc_now_iso
from importer.parse_import import import_json_file, import_payload, parse_markdown_bank
from srs import VALID_RATINGS, compute_next_srs


def _detect_lan_ip() -> str:
    """获取本机局域网 IP（用于手机同 Wi-Fi 访问提示）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def _days_until(date_str: str) -> int | None:
    if not date_str:
        return None
    try:
        target = date.fromisoformat(date_str.strip()[:10])
    except ValueError:
        return None
    return (target - date.today()).days


def _serialize_question(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "subject_id": row["subject_id"],
        "subject_name": row["subject_name"] if "subject_name" in row.keys() else "",
        "chapter_id": row["chapter_id"],
        "chapter_title": row["chapter_title"] if "chapter_title" in row.keys() and row["chapter_title"] else "综合练习",
        "q_type": row["q_type"],
        "difficulty": row["difficulty"],
        "stem_md": row["stem_md"],
        "options": safe_json_loads(row["options_json"], []),
        "answer_md": row["answer_md"],
        "steps": safe_json_loads(row["steps_json"], []),
        "tags": safe_json_loads(row["tags_json"], []),
        "source": row["source"],
        "srs": {
            "reps": row["reps"] or 0,
            "lapses": row["lapses"] or 0,
            "ease": row["ease"] if row["ease"] is not None else 2.5,
            "interval_days": row["interval_days"] or 0.0,
            "due_at": row["due_at"] or "",
            "last_rating": row["last_rating"] or "",
            "is_mistake": bool(row["is_mistake"]),
            "note": row["note"] or "",
        },
    }


def _serialize_flashcard(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "subject_id": row["subject_id"],
        "chapter_id": row["chapter_id"],
        "chapter_title": row["chapter_title"] if "chapter_title" in row.keys() and row["chapter_title"] else "核心公式",
        "front_md": row["front_md"],
        "back_md": row["back_md"],
        "tips_md": row["tips_md"] or "",
        "reps": row["reps"] or 0,
        "ease": row["ease"] if row["ease"] is not None else 2.5,
        "interval_days": row["interval_days"] or 0.0,
        "due_at": row["due_at"] or "",
        "last_rating": row["last_rating"] or "",
    }


def create_handler(db_path: Path | str = DEFAULT_DB_PATH):
    """生成绑定指定数据库路径的 HTTP 请求处理器类。"""

    class ExamFlowHandler(BaseHTTPRequestHandler):
        server_version = "ExamFlow/1.0"

        def log_message(self, fmt: str, *args: Any) -> None:
            if os.environ.get("EXAMFLOW_QUIET"):
                return
            super().log_message(fmt, *args)

        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_error_json(self, message: str, status: int = 400) -> None:
            self._send_json({"error": message}, status=status)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            try:
                return json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise ValueError(f"JSON 请求体解析失败: {exc}") from exc

        def _serve_static(self, req_path: str) -> None:
            rel = "index.html" if req_path in ("/", "") else req_path.lstrip("/")
            if ".." in rel.split("/"):
                self._send_error_json("非法路径", status=403)
                return
            target = (STATIC_DIR / rel).resolve()
            if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
                # 前端单页路由回退
                fallback = STATIC_DIR / "index.html"
                if "." not in Path(rel).name and fallback.is_file():
                    target = fallback
                else:
                    self._send_error_json("资源不存在", status=404)
                    return
            mime, _ = mimetypes.guess_type(str(target))
            if target.suffix == ".js":
                mime = "application/javascript"
            elif target.suffix == ".css":
                mime = "text/css"
            content = target.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8" if (mime or "").startswith("text/") or mime == "application/javascript" else (mime or "application/octet-stream"))
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = unquote(parsed.path)
            query = parse_qs(parsed.query)

            if not path.startswith("/api/"):
                self._serve_static(path)
                return

            try:
                if path == "/api/health":
                    self._send_json({"ok": True, "time": utc_now_iso()})
                    return

                if path == "/api/overview":
                    self._handle_overview(query)
                    return

                if path == "/api/subjects":
                    self._handle_list_subjects()
                    return

                m_ch = re.match(r"^/api/subjects/(\d+)/chapters$", path)
                if m_ch:
                    self._handle_list_chapters(int(m_ch.group(1)))
                    return

                if path == "/api/questions":
                    self._handle_list_questions(query)
                    return

                if path == "/api/flashcards":
                    self._handle_list_flashcards(query)
                    return

                self._send_error_json("未找到接口", status=404)
            except Exception as exc:  # noqa: BLE001
                self._send_error_json(str(exc), status=500)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = unquote(parsed.path)
            try:
                body = self._read_json_body()
            except ValueError as exc:
                self._send_error_json(str(exc), status=400)
                return

            try:
                if path == "/api/subjects":
                    self._handle_create_subject(body)
                    return

                m_upd_sub = re.match(r"^/api/subjects/(\d+)/exam-date$", path)
                if m_upd_sub:
                    self._handle_update_exam_date(int(m_upd_sub.group(1)), body)
                    return

                m_rev_q = re.match(r"^/api/questions/(\d+)/review$", path)
                if m_rev_q:
                    self._handle_review_question(int(m_rev_q.group(1)), body)
                    return

                m_note_q = re.match(r"^/api/questions/(\d+)/note$", path)
                if m_note_q:
                    self._handle_update_note(int(m_note_q.group(1)), body)
                    return

                m_rev_fc = re.match(r"^/api/flashcards/(\d+)/review$", path)
                if m_rev_fc:
                    self._handle_review_flashcard(int(m_rev_fc.group(1)), body)
                    return

                if path == "/api/mock-exam":
                    self._handle_mock_exam(body)
                    return

                if path == "/api/import":
                    self._handle_import(body)
                    return

                self._send_error_json("未找到接口", status=404)
            except ValueError as exc:
                self._send_error_json(str(exc), status=400)
            except Exception as exc:  # noqa: BLE001
                self._send_error_json(str(exc), status=500)

        def _handle_overview(self, query: dict[str, list[str]]) -> None:
            now_iso = utc_now_iso()
            today_prefix = datetime.now(timezone.utc).date().isoformat()
            subject_id_raw = (query.get("subject_id") or [""])[0]

            conn = get_connection(db_path)
            try:
                subjects_rows = conn.execute(
                    "SELECT id, name, code, color, exam_date, description FROM subjects ORDER BY id ASC"
                ).fetchall()

                subjects_out = []
                for row in subjects_rows:
                    sid = row["id"]
                    total_q = conn.execute(
                        "SELECT COUNT(*) AS c FROM questions WHERE subject_id = ?", (sid,)
                    ).fetchone()["c"]
                    mastered_q = conn.execute(
                        """
                        SELECT COUNT(*) AS c
                        FROM questions q
                        JOIN srs_state s ON s.question_id = q.id
                        WHERE q.subject_id = ? AND s.reps >= 2 AND s.is_mistake = 0
                        """,
                        (sid,),
                    ).fetchone()["c"]
                    due_q = conn.execute(
                        """
                        SELECT COUNT(*) AS c
                        FROM questions q
                        LEFT JOIN srs_state s ON s.question_id = q.id
                        WHERE q.subject_id = ?
                          AND s.due_at IS NOT NULL AND s.due_at != '' AND s.due_at <= ?
                        """,
                        (sid, now_iso),
                    ).fetchone()["c"]
                    mistake_q = conn.execute(
                        """
                        SELECT COUNT(*) AS c
                        FROM questions q
                        JOIN srs_state s ON s.question_id = q.id
                        WHERE q.subject_id = ? AND s.is_mistake = 1
                        """,
                        (sid,),
                    ).fetchone()["c"]
                    total_fc = conn.execute(
                        "SELECT COUNT(*) AS c FROM flashcards WHERE subject_id = ?", (sid,)
                    ).fetchone()["c"]

                    subjects_out.append(
                        {
                            "id": sid,
                            "name": row["name"],
                            "code": row["code"],
                            "color": row["color"],
                            "exam_date": row["exam_date"],
                            "days_left": _days_until(row["exam_date"]),
                            "description": row["description"],
                            "total_questions": total_q,
                            "mastered_questions": mastered_q,
                            "due_questions": due_q,
                            "mistake_questions": mistake_q,
                            "total_flashcards": total_fc,
                            "mastery_pct": round((mastered_q / total_q) * 100, 1) if total_q else 0.0,
                        }
                    )

                active_subject_id = int(subject_id_raw) if subject_id_raw.isdigit() else (subjects_out[0]["id"] if subjects_out else None)

                reviewed_today = conn.execute(
                    "SELECT COUNT(*) AS c FROM review_logs WHERE reviewed_at LIKE ?",
                    (f"{today_prefix}%",),
                ).fetchone()["c"]

                chapter_stats = []
                if active_subject_id is not None:
                    ch_rows = conn.execute(
                        """
                        SELECT
                            c.id,
                            c.title,
                            COUNT(q.id) AS total_q,
                            SUM(CASE WHEN s.reps >= 2 AND s.is_mistake = 0 THEN 1 ELSE 0 END) AS mastered_q,
                            SUM(CASE WHEN s.is_mistake = 1 THEN 1 ELSE 0 END) AS mistake_q,
                            SUM(CASE WHEN s.due_at IS NOT NULL AND s.due_at != '' AND s.due_at <= ? THEN 1 ELSE 0 END) AS due_q
                        FROM chapters c
                        LEFT JOIN questions q ON q.chapter_id = c.id
                        LEFT JOIN srs_state s ON s.question_id = q.id
                        WHERE c.subject_id = ?
                        GROUP BY c.id
                        ORDER BY c.sort_order ASC, c.id ASC
                        """,
                        (now_iso, active_subject_id),
                    ).fetchall()
                    for ch in ch_rows:
                        tq = ch["total_q"] or 0
                        mq = ch["mastered_q"] or 0
                        chapter_stats.append(
                            {
                                "id": ch["id"],
                                "title": ch["title"],
                                "total_questions": tq,
                                "mastered_questions": mq,
                                "mistake_questions": ch["mistake_q"] or 0,
                                "due_questions": ch["due_q"] or 0,
                                "mastery_pct": round((mq / tq) * 100, 1) if tq else 0.0,
                            }
                        )

                # 计算连续学习天数
                day_rows = conn.execute(
                    "SELECT DISTINCT substr(reviewed_at, 1, 10) AS d FROM review_logs ORDER BY d DESC LIMIT 60"
                ).fetchall()
                days = {r["d"] for r in day_rows if r["d"]}
                streak = 0
                cursor = datetime.now(timezone.utc).date()
                while cursor.isoformat() in days:
                    streak += 1
                    cursor = cursor.fromordinal(cursor.toordinal() - 1)

                self._send_json(
                    {
                        "subjects": subjects_out,
                        "active_subject_id": active_subject_id,
                        "chapter_stats": chapter_stats,
                        "reviewed_today": reviewed_today,
                        "streak_days": streak,
                        "lan_url": f"http://{_detect_lan_ip()}:{self.server.server_port}",
                    }
                )
            finally:
                conn.close()

        def _handle_list_subjects(self) -> None:
            conn = get_connection(db_path)
            try:
                rows = conn.execute("SELECT id, name, code, color, exam_date, description FROM subjects ORDER BY id ASC").fetchall()
                self._send_json(
                    {
                        "subjects": [
                            {
                                **dict(r),
                                "days_left": _days_until(r["exam_date"]),
                            }
                            for r in rows
                        ]
                    }
                )
            finally:
                conn.close()

        def _handle_create_subject(self, body: dict[str, Any]) -> None:
            name = str(body.get("name") or "").strip()
            if not name:
                raise ValueError("科目名称不能为空")
            conn = get_connection(db_path)
            try:
                sid = ensure_subject(
                    conn,
                    name=name,
                    code=str(body.get("code") or ""),
                    color=str(body.get("color") or "#4f46e5"),
                    exam_date=str(body.get("exam_date") or ""),
                    description=str(body.get("description") or ""),
                )
                conn.commit()
                self._send_json({"id": sid, "name": name}, status=201)
            finally:
                conn.close()

        def _handle_update_exam_date(self, subject_id: int, body: dict[str, Any]) -> None:
            exam_date = str(body.get("exam_date") or "").strip()
            if exam_date:
                date.fromisoformat(exam_date[:10])
            conn = get_connection(db_path)
            try:
                conn.execute("UPDATE subjects SET exam_date = ? WHERE id = ?", (exam_date[:10] if exam_date else "", subject_id))
                conn.commit()
                self._send_json({"ok": True, "subject_id": subject_id, "exam_date": exam_date[:10] if exam_date else "", "days_left": _days_until(exam_date)})
            finally:
                conn.close()

        def _handle_list_chapters(self, subject_id: int) -> None:
            conn = get_connection(db_path)
            try:
                rows = conn.execute(
                    "SELECT id, title, sort_order FROM chapters WHERE subject_id = ? ORDER BY sort_order ASC, id ASC",
                    (subject_id,),
                ).fetchall()
                self._send_json({"chapters": [dict(r) for r in rows]})
            finally:
                conn.close()

        def _handle_list_questions(self, query: dict[str, list[str]]) -> None:
            now_iso = utc_now_iso()
            clauses = ["1=1"]
            params: list[Any] = []

            subject_id = (query.get("subject_id") or [""])[0]
            if subject_id.isdigit():
                clauses.append("q.subject_id = ?")
                params.append(int(subject_id))

            chapter_id = (query.get("chapter_id") or [""])[0]
            if chapter_id.isdigit():
                clauses.append("q.chapter_id = ?")
                params.append(int(chapter_id))

            q_type = (query.get("q_type") or [""])[0].strip()
            if q_type:
                clauses.append("q.q_type = ?")
                params.append(q_type)

            mode = (query.get("mode") or [""])[0].strip()
            if mode == "mistakes":
                clauses.append("s.is_mistake = 1")
            elif mode == "due":
                clauses.append("s.due_at IS NOT NULL AND s.due_at != '' AND s.due_at <= ?")
                params.append(now_iso)
            elif mode == "unseen":
                clauses.append("(s.last_rating IS NULL OR s.last_rating = '')")

            search = (query.get("q") or [""])[0].strip()
            if search:
                clauses.append("(q.stem_md LIKE ? OR q.answer_md LIKE ? OR q.tags_json LIKE ?)")
                like = f"%{search}%"
                params.extend([like, like, like])

            sql = f"""
                SELECT
                    q.*,
                    sub.name AS subject_name,
                    c.title AS chapter_title,
                    s.reps, s.lapses, s.ease, s.interval_days, s.due_at,
                    s.last_rating, s.is_mistake, s.note
                FROM questions q
                JOIN subjects sub ON sub.id = q.subject_id
                LEFT JOIN chapters c ON c.id = q.chapter_id
                LEFT JOIN srs_state s ON s.question_id = q.id
                WHERE {' AND '.join(clauses)}
                ORDER BY
                    CASE WHEN s.is_mistake = 1 THEN 0 ELSE 1 END,
                    COALESCE(c.sort_order, 999),
                    q.id ASC
            """

            conn = get_connection(db_path)
            try:
                rows = conn.execute(sql, params).fetchall()
                self._send_json({"questions": [_serialize_question(r) for r in rows]})
            finally:
                conn.close()

        def _handle_review_question(self, question_id: int, body: dict[str, Any]) -> None:
            rating = str(body.get("rating") or "").strip()
            if rating not in VALID_RATINGS:
                raise ValueError(f"rating 必须是 {VALID_RATINGS} 之一")
            mode = str(body.get("mode") or "practice").strip()
            note = body.get("note")

            conn = get_connection(db_path)
            try:
                qrow = conn.execute("SELECT id, subject_id FROM questions WHERE id = ?", (question_id,)).fetchone()
                if not qrow:
                    self._send_error_json("题目不存在", status=404)
                    return

                srow = conn.execute("SELECT * FROM srs_state WHERE question_id = ?", (question_id,)).fetchone()
                prev = dict(srow) if srow else {}
                res = compute_next_srs(
                    rating=rating,
                    reps=int(prev.get("reps") or 0),
                    lapses=int(prev.get("lapses") or 0),
                    ease=float(prev.get("ease") if prev.get("ease") is not None else 2.5),
                    interval_days=float(prev.get("interval_days") or 0.0),
                    is_mistake=int(prev.get("is_mistake") or 0),
                )
                now_iso = utc_now_iso()
                final_note = str(note) if note is not None else str(prev.get("note") or "")

                conn.execute(
                    """
                    INSERT INTO srs_state (
                        question_id, reps, lapses, ease, interval_days,
                        due_at, last_rating, is_mistake, note, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(question_id) DO UPDATE SET
                        reps = excluded.reps,
                        lapses = excluded.lapses,
                        ease = excluded.ease,
                        interval_days = excluded.interval_days,
                        due_at = excluded.due_at,
                        last_rating = excluded.last_rating,
                        is_mistake = excluded.is_mistake,
                        note = excluded.note,
                        updated_at = excluded.updated_at
                    """,
                    (
                        question_id,
                        res.reps,
                        res.lapses,
                        res.ease,
                        res.interval_days,
                        res.due_at,
                        res.last_rating,
                        res.is_mistake,
                        final_note,
                        now_iso,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO review_logs (subject_id, question_id, rating, mode, reviewed_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (qrow["subject_id"], question_id, rating, mode, now_iso),
                )
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "question_id": question_id,
                        "srs": {
                            "reps": res.reps,
                            "lapses": res.lapses,
                            "ease": res.ease,
                            "interval_days": res.interval_days,
                            "due_at": res.due_at,
                            "last_rating": res.last_rating,
                            "is_mistake": bool(res.is_mistake),
                            "note": final_note,
                        },
                    }
                )
            finally:
                conn.close()

        def _handle_update_note(self, question_id: int, body: dict[str, Any]) -> None:
            note = str(body.get("note") or "")
            is_mistake_flag = body.get("is_mistake")
            now_iso = utc_now_iso()
            conn = get_connection(db_path)
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO srs_state (question_id, updated_at) VALUES (?, ?)",
                    (question_id, now_iso),
                )
                if is_mistake_flag is not None:
                    conn.execute(
                        "UPDATE srs_state SET note = ?, is_mistake = ?, updated_at = ? WHERE question_id = ?",
                        (note, 1 if is_mistake_flag else 0, now_iso, question_id),
                    )
                else:
                    conn.execute(
                        "UPDATE srs_state SET note = ?, updated_at = ? WHERE question_id = ?",
                        (note, now_iso, question_id),
                    )
                conn.commit()
                self._send_json({"ok": True, "question_id": question_id, "note": note})
            finally:
                conn.close()

        def _handle_list_flashcards(self, query: dict[str, list[str]]) -> None:
            clauses = ["1=1"]
            params: list[Any] = []
            subject_id = (query.get("subject_id") or [""])[0]
            if subject_id.isdigit():
                clauses.append("f.subject_id = ?")
                params.append(int(subject_id))
            chapter_id = (query.get("chapter_id") or [""])[0]
            if chapter_id.isdigit():
                clauses.append("f.chapter_id = ?")
                params.append(int(chapter_id))

            conn = get_connection(db_path)
            try:
                rows = conn.execute(
                    f"""
                    SELECT f.*, c.title AS chapter_title
                    FROM flashcards f
                    LEFT JOIN chapters c ON c.id = f.chapter_id
                    WHERE {' AND '.join(clauses)}
                    ORDER BY COALESCE(c.sort_order, 999), f.id ASC
                    """,
                    params,
                ).fetchall()
                self._send_json({"flashcards": [_serialize_flashcard(r) for r in rows]})
            finally:
                conn.close()

        def _handle_review_flashcard(self, card_id: int, body: dict[str, Any]) -> None:
            rating = str(body.get("rating") or "").strip()
            if rating not in VALID_RATINGS:
                raise ValueError(f"rating 必须是 {VALID_RATINGS} 之一")
            conn = get_connection(db_path)
            try:
                row = conn.execute("SELECT * FROM flashcards WHERE id = ?", (card_id,)).fetchone()
                if not row:
                    self._send_error_json("卡片不存在", status=404)
                    return
                res = compute_next_srs(
                    rating=rating,
                    reps=int(row["reps"] or 0),
                    lapses=0,
                    ease=float(row["ease"] if row["ease"] is not None else 2.5),
                    interval_days=float(row["interval_days"] or 0.0),
                    is_mistake=0,
                )
                now_iso = utc_now_iso()
                conn.execute(
                    """
                    UPDATE flashcards
                    SET reps = ?, ease = ?, interval_days = ?, due_at = ?, last_rating = ?
                    WHERE id = ?
                    """,
                    (res.reps, res.ease, res.interval_days, res.due_at, res.last_rating, card_id),
                )
                conn.execute(
                    """
                    INSERT INTO review_logs (subject_id, flashcard_id, rating, mode, reviewed_at)
                    VALUES (?, ?, ?, 'flashcard', ?)
                    """,
                    (row["subject_id"], card_id, rating, now_iso),
                )
                conn.commit()
                self._send_json({"ok": True, "id": card_id, "interval_days": res.interval_days, "due_at": res.due_at})
            finally:
                conn.close()

        def _handle_mock_exam(self, body: dict[str, Any]) -> None:
            subject_id = body.get("subject_id")
            count = max(1, min(50, int(body.get("count") or 5)))
            conn = get_connection(db_path)
            try:
                if subject_id:
                    rows = conn.execute(
                        """
                        SELECT q.*, sub.name AS subject_name, c.title AS chapter_title,
                               s.reps, s.lapses, s.ease, s.interval_days, s.due_at,
                               s.last_rating, s.is_mistake, s.note
                        FROM questions q
                        JOIN subjects sub ON sub.id = q.subject_id
                        LEFT JOIN chapters c ON c.id = q.chapter_id
                        LEFT JOIN srs_state s ON s.question_id = q.id
                        WHERE q.subject_id = ?
                        """,
                        (int(subject_id),),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT q.*, sub.name AS subject_name, c.title AS chapter_title,
                               s.reps, s.lapses, s.ease, s.interval_days, s.due_at,
                               s.last_rating, s.is_mistake, s.note
                        FROM questions q
                        JOIN subjects sub ON sub.id = q.subject_id
                        LEFT JOIN chapters c ON c.id = q.chapter_id
                        LEFT JOIN srs_state s ON s.question_id = q.id
                        """
                    ).fetchall()
                pool = list(rows)
                random.shuffle(pool)
                picked = pool[:count]
                self._send_json({"questions": [_serialize_question(r) for r in picked], "total_pool": len(pool)})
            finally:
                conn.close()

        def _handle_import(self, body: dict[str, Any]) -> None:
            fmt = str(body.get("format") or "json").lower()
            if fmt == "json":
                payload = body.get("payload")
                if isinstance(payload, str):
                    payload = json.loads(payload)
                if not isinstance(payload, dict):
                    raise ValueError("JSON 题库格式必须是对象")
                result = import_payload(payload, db_path=db_path)
            elif fmt == "markdown":
                subject_name = str(body.get("subject_name") or "").strip()
                if not subject_name:
                    raise ValueError("Markdown 导入必须填写科目名称")
                text = str(body.get("content") or "")
                exam_date = str(body.get("exam_date") or "").strip()
                payload = parse_markdown_bank(text, subject_name=subject_name, exam_date=exam_date)
                result = import_payload(payload, db_path=db_path)
            else:
                raise ValueError(f"不支持的导入格式: {fmt}")
            self._send_json({"ok": True, **result})

    return ExamFlowHandler


def bootstrap_database(db_path: Path | str = DEFAULT_DB_PATH) -> None:
    """初始化数据库并在为空时导入默认种子数据。"""
    init_db(db_path)
    conn = get_connection(db_path)
    try:
        count = conn.execute("SELECT COUNT(*) AS c FROM subjects").fetchone()["c"]
    finally:
        conn.close()
    if count == 0 and SEED_FILE.is_file():
        import_json_file(SEED_FILE, db_path=db_path)


def run_server(host: str = "0.0.0.0", port: int = 8000, db_path: Path | str = DEFAULT_DB_PATH) -> None:
    bootstrap_database(db_path)
    handler = create_handler(db_path)
    server = ThreadingHTTPServer((host, port), handler)
    lan_ip = _detect_lan_ip()
    print("=" * 56)
    print("  ExamFlow · 多科目期末复习工作台 已启动")
    print(f"  电脑访问: http://localhost:{port}")
    print(f"  手机访问 (同一 Wi-Fi): http://{lan_ip}:{port}")
    print("  按 Ctrl+C 停止服务")
    print("=" * 56)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭服务...")
    finally:
        server.server_close()


if __name__ == "__main__":
    env_port = int(os.environ.get("PORT", "8000"))
    run_server(port=env_port)
