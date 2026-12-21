"""SQLite 数据库层：负责多科目期末复习数据的初始化与读写操作。"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_DB_PATH = Path(__file__).resolve().parent / "data" / "exam_review.db"


def utc_now_iso() -> str:
    """返回当前 UTC 时间的 ISO 8601 字符串（精确到秒）。"""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def get_connection(db_path: Path | str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    """创建并返回启用外键与 Row 字典访问的 SQLite 连接。"""
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def init_db(db_path: Path | str = DEFAULT_DB_PATH) -> None:
    """初始化数据库表结构与索引。"""
    conn = get_connection(db_path)
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS subjects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                code TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '#4f46e5',
                exam_date TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chapters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                UNIQUE(subject_id, title),
                FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS questions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL,
                chapter_id INTEGER,
                external_key TEXT NOT NULL DEFAULT '',
                q_type TEXT NOT NULL DEFAULT '解答题',
                difficulty INTEGER NOT NULL DEFAULT 2,
                stem_md TEXT NOT NULL,
                options_json TEXT NOT NULL DEFAULT '[]',
                answer_md TEXT NOT NULL DEFAULT '',
                steps_json TEXT NOT NULL DEFAULT '[]',
                tags_json TEXT NOT NULL DEFAULT '[]',
                source TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(subject_id, external_key),
                FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
                FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS srs_state (
                question_id INTEGER PRIMARY KEY,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                ease REAL NOT NULL DEFAULT 2.5,
                interval_days REAL NOT NULL DEFAULT 0.0,
                due_at TEXT NOT NULL DEFAULT '',
                last_rating TEXT NOT NULL DEFAULT '',
                is_mistake INTEGER NOT NULL DEFAULT 0,
                note TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS flashcards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL,
                chapter_id INTEGER,
                external_key TEXT NOT NULL DEFAULT '',
                front_md TEXT NOT NULL,
                back_md TEXT NOT NULL,
                tips_md TEXT NOT NULL DEFAULT '',
                reps INTEGER NOT NULL DEFAULT 0,
                ease REAL NOT NULL DEFAULT 2.5,
                interval_days REAL NOT NULL DEFAULT 0.0,
                due_at TEXT NOT NULL DEFAULT '',
                last_rating TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(subject_id, external_key),
                FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
                FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS review_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL,
                question_id INTEGER,
                flashcard_id INTEGER,
                rating TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'practice',
                reviewed_at TEXT NOT NULL,
                FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
                FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
                FOREIGN KEY (flashcard_id) REFERENCES flashcards(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject_id);
            CREATE INDEX IF NOT EXISTS idx_questions_chapter ON questions(chapter_id);
            CREATE INDEX IF NOT EXISTS idx_srs_due ON srs_state(due_at);
            CREATE INDEX IF NOT EXISTS idx_srs_mistake ON srs_state(is_mistake);
            CREATE INDEX IF NOT EXISTS idx_flashcards_subject ON flashcards(subject_id);
            CREATE INDEX IF NOT EXISTS idx_logs_reviewed ON review_logs(reviewed_at);
            """
        )
        conn.commit()
    finally:
        conn.close()


def ensure_subject(
    conn: sqlite3.Connection,
    name: str,
    code: str = "",
    color: str = "#4f46e5",
    exam_date: str = "",
    description: str = "",
) -> int:
    """获取或创建科目，返回 subject_id。"""
    row = conn.execute("SELECT id FROM subjects WHERE name = ?", (name.strip(),)).fetchone()
    if row:
        if exam_date:
            conn.execute(
                "UPDATE subjects SET exam_date = CASE WHEN exam_date = '' THEN ? ELSE exam_date END WHERE id = ?",
                (exam_date, row["id"]),
            )
        return int(row["id"])
    cur = conn.execute(
        """
        INSERT INTO subjects (name, code, color, exam_date, description, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (name.strip(), code.strip(), color.strip() or "#4f46e5", exam_date.strip(), description.strip(), utc_now_iso()),
    )
    return int(cur.lastrowid)


def ensure_chapter(conn: sqlite3.Connection, subject_id: int, title: str, sort_order: int | None = None) -> int:
    """获取或创建章节，返回 chapter_id。"""
    clean = title.strip() or "综合练习"
    row = conn.execute(
        "SELECT id FROM chapters WHERE subject_id = ? AND title = ?",
        (subject_id, clean),
    ).fetchone()
    if row:
        return int(row["id"])
    if sort_order is None:
        max_row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) AS m FROM chapters WHERE subject_id = ?",
            (subject_id,),
        ).fetchone()
        sort_order = int(max_row["m"]) + 1 if max_row else 1
    cur = conn.execute(
        "INSERT INTO chapters (subject_id, title, sort_order) VALUES (?, ?, ?)",
        (subject_id, clean, sort_order),
    )
    return int(cur.lastrowid)


def safe_json_loads(raw: str | None, fallback: Any) -> Any:
    """安全反序列化 JSON 字段。"""
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return fallback
