"""艾宾浩斯间隔重复算法（简化版 SM-2）。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone


VALID_RATINGS = ("again", "hard", "good")


@dataclass
class SRSResult:
    reps: int
    lapses: int
    ease: float
    interval_days: float
    due_at: str
    last_rating: str
    is_mistake: int


def compute_next_srs(
    *,
    rating: str,
    reps: int = 0,
    lapses: int = 0,
    ease: float = 2.5,
    interval_days: float = 0.0,
    is_mistake: int = 0,
    now: datetime | None = None,
) -> SRSResult:
    """根据用户自评计算下一次复习间隔与艾宾浩斯到期时间。

    - again（不会）：计入错题，10 分钟后可重刷，重置连续掌握次数
    - hard（模糊）：缩短或维持较短间隔，1 天起步
    - good（掌握）：按 SM-2 难度因子逐步拉长间隔（1 -> 3 -> 7 -> 15 -> ...）
    """
    if rating not in VALID_RATINGS:
        raise ValueError(f"Unsupported rating: {rating}")

    current = now or datetime.now(timezone.utc)
    current = current.astimezone(timezone.utc).replace(microsecond=0)

    if rating == "again":
        new_reps = 0
        new_lapses = lapses + 1
        new_ease = max(1.3, round(ease - 0.2, 2))
        new_interval = 0.0
        new_due = current + timedelta(minutes=10)
        new_mistake = 1
    elif rating == "hard":
        new_reps = max(1, reps)
        new_lapses = lapses
        new_ease = max(1.3, round(ease - 0.1, 2))
        if interval_days < 1:
            new_interval = 1.0
        else:
            new_interval = round(min(30.0, max(1.0, interval_days * 1.2)), 1)
        new_due = current + timedelta(days=new_interval)
        new_mistake = is_mistake
    else:  # good
        new_reps = reps + 1
        new_lapses = lapses
        new_ease = min(3.2, round(ease + 0.05, 2))
        if new_reps == 1:
            new_interval = 1.0
        elif new_reps == 2:
            new_interval = 3.0
        else:
            base = max(interval_days, 3.0)
            new_interval = round(min(60.0, base * new_ease), 1)
        new_due = current + timedelta(days=new_interval)
        # 连续掌握 >= 2 次自动移出活跃错题本
        new_mistake = 0 if new_reps >= 2 else is_mistake

    return SRSResult(
        reps=new_reps,
        lapses=new_lapses,
        ease=new_ease,
        interval_days=new_interval,
        due_at=new_due.isoformat(),
        last_rating=rating,
        is_mistake=new_mistake,
    )
