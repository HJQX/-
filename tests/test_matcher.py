"""数学题干归一化与课堂拍题模糊匹配准确率测试。"""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
SEED_PATH = BASE_DIR / "data" / "seed_gaoshu.json"


def normalize_math_text(raw: str) -> str:
    s = (raw or "").lower()
    s = re.sub(r"\$\$?", " ", s)
    s = re.sub(r"\\(left|right|displaystyle|limits|cdot|times|quad|qquad|,|;|:)", " ", s)
    s = re.sub(r"\\(frac|sqrt|lim|int|sum|begin|end|text|cases)", r" \1 ", s)
    s = re.sub(r"\\(sin|cos|tan|sec|csc|cot|ln|log|arcsin|arctan|infty|pi|to|ge|le|ne)", r" \1 ", s)
    s = re.sub(r"[，。！？：；（）【】《》、]", " ", s)
    s = re.sub(r"[−–—]", "-", s)
    s = s.replace("√", "sqrt").replace("∫", "int").replace("∞", "infty").replace("→", "to")
    s = re.sub(r"[{}^_\\]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def extract_cjk_bigrams(text: str) -> set[str]:
    only_cjk = "".join(re.findall(r"[\u4e00-\u9fff]+", text))
    if len(only_cjk) == 1:
        return {only_cjk}
    return {only_cjk[i : i + 2] for i in range(max(0, len(only_cjk) - 1))}


def extract_math_tokens(text: str) -> set[str]:
    norm = normalize_math_text(text)
    tokens = re.findall(r"[a-z]{2,}|\d+", norm)
    return {t for t in tokens if t not in {"frac", "left", "right", "text", "cases", "begin", "end"}}


def set_overlap(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def score_question(query_text: str, q: dict) -> int:
    qn = normalize_math_text(query_text)
    if not qn:
        return 0
    sn = normalize_math_text(q.get("stem_md", ""))
    on = normalize_math_text(" ".join(q.get("options", [])))

    qb, sb = extract_cjk_bigrams(qn), extract_cjk_bigrams(sn)
    cjk_score = set_overlap(qb, sb) if qb else 0.0

    qt, st = extract_math_tokens(qn), extract_math_text_tokens(sn)
    tok_score = set_overlap(qt, st) if qt else 0.0

    parts = [p for p in qn.split(" ") if len(p) >= 2]
    sub_score = sum(1 for p in parts if p in sn) / len(parts) if parts else 0.0

    ot = extract_math_tokens(on)
    opt_bonus = min(0.12, set_overlap(qt, ot) * 0.12) if (qt and ot) else 0.0

    if qb and qt:
        base = cjk_score * 0.45 + tok_score * 0.30 + sub_score * 0.25
    elif qb:
        base = cjk_score * 0.65 + sub_score * 0.35
    else:
        base = tok_score * 0.60 + sub_score * 0.40
    return round(min(100.0, (base + opt_bonus) * 100))


def extract_math_text_tokens(text: str) -> set[str]:
    return extract_math_tokens(text)


def find_top(query_text: str, questions: list[dict], top_k: int = 5) -> list[tuple[str, int]]:
    scored = [(q["external_key"], score_question(query_text, q)) for q in questions]
    scored = [x for x in scored if x[1] > 0]
    scored.sort(key=lambda x: x[1], reverse=True)
    return scored[:top_k]


class TestMathMatcher(unittest.TestCase):
    def test_dirty_ocr_top1_and_top3_accuracy(self) -> None:
        seed = json.loads(SEED_PATH.read_text(encoding="utf-8"))
        questions = seed["questions"]

        cases = [
            ("tf-01", "函数 y=sin[ln(x2+3)] 的复合过程是"),
            ("tf-02", "无限个无穷小的乘积仍是无穷小"),
            ("tf-03", "当x→6时 x2-5x-6 是 6-x 的同阶无穷小"),
            ("tf-05", "函数可导就一定连续 但是连续不一定可导"),
            ("sc-07", "函数 y=3x4-2 在点 1 1 处的切线斜率为"),
            ("sc-10", "求参数方程函数 x=sin t y=-t2 的导数"),
            ("sc-15", "曲线 y=(x+5)/(x-2) 的水平渐近线方程为"),
            ("sc-27", "由曲线 y=x3 与直线 x=0 x=2 曲边梯形的面积"),
            ("sc-30", "求广义积分 1 到无穷 dx/x6"),
            ("fb-01", "若 (1,-4) 是曲线 2ax3-bx2 的拐点 则a="),
            ("mc-09", "曲线 y=2x 和 y=x2 所围成区域的面积 错误的积分表达式"),
            ("mc-17", "函数 (x-2)/((x2-9)(x+1)) 的间断点有"),
        ]

        top1_hits = 0
        top3_hits = 0
        for expected_key, ocr_text in cases:
            top = [k for k, _ in find_top(ocr_text, questions, top_k=3)]
            if top and top[0] == expected_key:
                top1_hits += 1
            if expected_key in top:
                top3_hits += 1

        self.assertGreaterEqual(top1_hits / len(cases), 0.9, f"Top-1 命中率偏低: {top1_hits}/{len(cases)}")
        self.assertEqual(top3_hits, len(cases), f"Top-3 应 100% 命中: {top3_hits}/{len(cases)}")


if __name__ == "__main__":
    unittest.main()
