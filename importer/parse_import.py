"""题库解析与幂等导入工具：支持 JSON 与 Markdown 批量导入 SQLite。"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from pathlib import Path
from typing import Any

from db import DEFAULT_DB_PATH, ensure_chapter, ensure_subject, get_connection, init_db, utc_now_iso


def _make_external_key(prefix: str, text: str) -> str:
    digest = hashlib.sha1(text.strip().encode("utf-8")).hexdigest()[:12]
    return f"{prefix}-{digest}"


def import_payload(payload: dict[str, Any], db_path: Path | str = DEFAULT_DB_PATH) -> dict[str, Any]:
    """将标准 JSON 字典导入数据库（幂等）。"""
    init_db(db_path)
    subject_info = payload.get("subject") or {}
    subject_name = str(subject_info.get("name") or payload.get("subject_name") or "").strip()
    if not subject_name:
        raise ValueError("缺少科目名称（subject.name）")

    conn = get_connection(db_path)
    added_q = 0
    updated_q = 0
    added_fc = 0
    updated_fc = 0
    try:
        subject_id = ensure_subject(
            conn,
            name=subject_name,
            code=str(subject_info.get("code") or ""),
            color=str(subject_info.get("color") or "#4f46e5"),
            exam_date=str(subject_info.get("exam_date") or ""),
            description=str(subject_info.get("description") or ""),
        )

        chapter_map: dict[str, int] = {}
        for idx, ch_title in enumerate(payload.get("chapters") or [], start=1):
            clean = str(ch_title).strip()
            if clean:
                chapter_map[clean] = ensure_chapter(conn, subject_id, clean, sort_order=idx)

        now = utc_now_iso()

        for q in payload.get("questions") or []:
            stem = str(q.get("stem_md") or q.get("stem") or "").strip()
            if not stem:
                continue
            ch_title = str(q.get("chapter") or "综合练习").strip()
            if ch_title not in chapter_map:
                chapter_map[ch_title] = ensure_chapter(conn, subject_id, ch_title)
            chapter_id = chapter_map[ch_title]

            ext_key = str(q.get("external_key") or "").strip() or _make_external_key("q", f"{ch_title}|{stem}")
            q_type = str(q.get("q_type") or q.get("type") or "解答题").strip()
            difficulty = int(q.get("difficulty") or 2)
            difficulty = max(1, min(3, difficulty))
            options_json = json.dumps(q.get("options") or [], ensure_ascii=False)
            answer_md = str(q.get("answer_md") or q.get("answer") or "").strip()
            steps_raw = q.get("steps") or []
            if isinstance(steps_raw, str):
                steps_raw = [line.strip() for line in steps_raw.splitlines() if line.strip()]
            steps_json = json.dumps(steps_raw, ensure_ascii=False)
            tags_raw = q.get("tags") or []
            if isinstance(tags_raw, str):
                tags_raw = [t.strip() for t in re.split(r"[,，;；]", tags_raw) if t.strip()]
            tags_json = json.dumps(tags_raw, ensure_ascii=False)
            source = str(q.get("source") or "").strip()

            existing = conn.execute(
                "SELECT id FROM questions WHERE subject_id = ? AND external_key = ?",
                (subject_id, ext_key),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE questions
                    SET chapter_id = ?, q_type = ?, difficulty = ?, stem_md = ?,
                        options_json = ?, answer_md = ?, steps_json = ?, tags_json = ?, source = ?
                    WHERE id = ?
                    """,
                    (
                        chapter_id,
                        q_type,
                        difficulty,
                        stem,
                        options_json,
                        answer_md,
                        steps_json,
                        tags_json,
                        source,
                        existing["id"],
                    ),
                )
                updated_q += 1
            else:
                cur = conn.execute(
                    """
                    INSERT INTO questions (
                        subject_id, chapter_id, external_key, q_type, difficulty,
                        stem_md, options_json, answer_md, steps_json, tags_json, source, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        subject_id,
                        chapter_id,
                        ext_key,
                        q_type,
                        difficulty,
                        stem,
                        options_json,
                        answer_md,
                        steps_json,
                        tags_json,
                        source,
                        now,
                    ),
                )
                conn.execute(
                    "INSERT OR IGNORE INTO srs_state (question_id, updated_at) VALUES (?, ?)",
                    (cur.lastrowid, now),
                )
                added_q += 1

        for fc in payload.get("flashcards") or []:
            front = str(fc.get("front_md") or fc.get("front") or "").strip()
            back = str(fc.get("back_md") or fc.get("back") or "").strip()
            if not front or not back:
                continue
            ch_title = str(fc.get("chapter") or "核心公式").strip()
            if ch_title not in chapter_map:
                chapter_map[ch_title] = ensure_chapter(conn, subject_id, ch_title)
            chapter_id = chapter_map[ch_title]
            ext_key = str(fc.get("external_key") or "").strip() or _make_external_key("fc", f"{ch_title}|{front}")
            tips_md = str(fc.get("tips_md") or fc.get("tips") or "").strip()

            existing = conn.execute(
                "SELECT id FROM flashcards WHERE subject_id = ? AND external_key = ?",
                (subject_id, ext_key),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE flashcards
                    SET chapter_id = ?, front_md = ?, back_md = ?, tips_md = ?
                    WHERE id = ?
                    """,
                    (chapter_id, front, back, tips_md, existing["id"]),
                )
                updated_fc += 1
            else:
                conn.execute(
                    """
                    INSERT INTO flashcards (
                        subject_id, chapter_id, external_key, front_md, back_md, tips_md, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (subject_id, chapter_id, ext_key, front, back, tips_md, now),
                )
                added_fc += 1

        conn.commit()
        return {
            "subject_id": subject_id,
            "subject_name": subject_name,
            "questions_added": added_q,
            "questions_updated": updated_q,
            "flashcards_added": added_fc,
            "flashcards_updated": updated_fc,
        }
    finally:
        conn.close()


def parse_markdown_bank(text: str, subject_name: str, exam_date: str = "") -> dict[str, Any]:
    """将简化 Markdown 题库文本解析为标准导入字典。

    格式示例：
    ## 极限与连续
    ### [计算题] 求极限
    题干内容...
    答案：...
    解析：第一步...；第二步...
    """
    current_chapter = "综合练习"
    questions: list[dict[str, Any]] = []
    chapters: list[str] = []

    current_q: dict[str, Any] | None = None
    mode = "stem"

    def flush() -> None:
        nonlocal current_q
        if current_q and current_q["stem_md"].strip():
            current_q["stem_md"] = current_q["stem_md"].strip()
            current_q["answer_md"] = current_q["answer_md"].strip()
            questions.append(current_q)
        current_q = None

    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        stripped = line.strip()

        if stripped.startswith("## ") and not stripped.startswith("### "):
            flush()
            current_chapter = stripped[3:].strip()
            if current_chapter not in chapters:
                chapters.append(current_chapter)
            continue

        if stripped.startswith("### "):
            flush()
            header = stripped[4:].strip()
            q_type = "解答题"
            m = re.match(r"^\[([^\]]+)\]\s*(.*)$", header)
            if m:
                q_type = m.group(1).strip() or "解答题"
                rest = m.group(2).strip()
            else:
                rest = header
            current_q = {
                "chapter": current_chapter,
                "q_type": q_type,
                "difficulty": 2,
                "stem_md": (rest + "\n") if rest else "",
                "answer_md": "",
                "steps": [],
                "tags": [],
                "source": "Markdown 导入",
            }
            mode = "stem"
            continue

        if current_q is None:
            continue

        ans_match = re.match(r"^(?:\*\*)?(?:答案|标准答案)(?:\*\*)?\s*[：:]\s*(.*)$", stripped)
        step_match = re.match(r"^(?:\*\*)?(?:解析|步骤|解答过程)(?:\*\*)?\s*[：:]\s*(.*)$", stripped)

        if ans_match:
            mode = "answer"
            if ans_match.group(1).strip():
                current_q["answer_md"] += ans_match.group(1).strip() + "\n"
            continue
        if step_match:
            mode = "steps"
            if step_match.group(1).strip():
                current_q["steps"].append(step_match.group(1).strip())
            continue

        if mode == "stem":
            current_q["stem_md"] += line + "\n"
        elif mode == "answer":
            if stripped:
                current_q["answer_md"] += line + "\n"
        elif mode == "steps" and stripped:
            cleaned = re.sub(r"^[-*\d.、\s]+", "", stripped)
            if cleaned:
                current_q["steps"].append(cleaned)

    flush()
    return {
        "subject": {"name": subject_name, "exam_date": exam_date},
        "chapters": chapters,
        "questions": questions,
        "flashcards": [],
    }


def import_json_file(path: Path | str, db_path: Path | str = DEFAULT_DB_PATH) -> dict[str, Any]:
    """从 JSON 文件读取并导入数据库。"""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return import_payload(data, db_path=db_path)


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("用法: python importer/parse_import.py <file.json>")
        raise SystemExit(1)
    result = import_json_file(sys.argv[1])
    print(json.dumps(result, ensure_ascii=False, indent=2))
