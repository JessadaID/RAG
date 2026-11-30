"""Zero-LLM conversational query context planner and weighted vector blending."""

import math
import re
from dataclasses import dataclass

from app.core.config import (
    FOLLOW_UP_BLEND_WEIGHTS_1,
    FOLLOW_UP_BLEND_WEIGHTS_2,
    FOLLOW_UP_HISTORY_USER_TURNS,
    FOLLOW_UP_LEXICAL_HISTORY_TERMS,
    FOLLOW_UP_SHORT_CHAR_THRESHOLD,
    FOLLOW_UP_SHORT_CONTENT_TOKEN_THRESHOLD,
)
from app.core.tokenizer import build_lexical_websearch_query, extract_search_terms

_LEADING_CONTINUATION_PREFIXES: tuple[str, ...] = (
    "แล้ว",
    "งั้น",
    "ถ้างั้น",
    "ถ้าอย่างนั้น",
    "แต่ถ้า",
    "และถ้า",
    "นอกจากนี้",
    "ส่วน",
    "ต่อ",
    "ขอเพิ่ม",
    "อธิบายเพิ่ม",
    "ยกตัวอย่าง",
    "สรุป",
    "เปรียบเทียบ",
    "ขยายความ",
    "and ",
    "but ",
    "so ",
    "then ",
    "also ",
    "what about",
    "how about",
    "tell me more",
    "explain more",
    "elaborate",
    "compare",
)

_THAI_REFERENCE_MARKERS: tuple[str, ...] = (
    "มัน",
    "อันนี้",
    "อันนั้น",
    "เรื่องนี้",
    "เรื่องนั้น",
    "ข้อนี้",
    "ข้อนั้น",
    "กรณีนี้",
    "กรณีนั้น",
    "ข้างต้น",
    "ดังกล่าว",
    "เมื่อกี้",
    "ก่อนหน้า",
    "แบบนี้",
    "แบบนั้น",
    "ตัวนี้",
    "ตัวนั้น",
    "ส่วนนี้",
    "ส่วนนั้น",
    "เพิ่มเติม",
    "ละเอียดขึ้น",
    "ที่ว่า",
)

_EN_REFERENCE_RE = re.compile(
    r"\b(?:it|its|they|them|their|this|that|these|those|above|previous|former|latter)\b"
)
_COMPACT_PUNCT_RE = re.compile(r"[\s?!.,;:()\[\]\"'ฯ]+")


@dataclass(frozen=True, slots=True)
class QueryContextPlan:
    """Retrieval and caching plan produced deterministically without an LLM call."""

    raw_query: str
    is_follow_up: bool
    allow_answer_cache: bool
    context_user_queries: tuple[str, ...]
    dense_weights: tuple[float, ...]
    lexical_query: str
    trgm_query: str


def extract_recent_user_questions(
    history: list[dict[str, str]],
    limit: int = FOLLOW_UP_HISTORY_USER_TURNS,
) -> tuple[str, ...]:
    """Return up to `limit` non-empty user questions from history, newest first."""
    if not history or limit <= 0:
        return ()

    recent: list[str] = []
    for item in reversed(history):
        if item.get("role") != "user":
            continue
        content = (item.get("content") or "").strip()
        if not content:
            continue
        recent.append(content)
        if len(recent) >= limit:
            break
    return tuple(recent)


def _has_continuation_or_reference(lowered: str) -> bool:
    if any(lowered.startswith(prefix) for prefix in _LEADING_CONTINUATION_PREFIXES):
        return True
    if any(marker in lowered for marker in _THAI_REFERENCE_MARKERS):
        return True
    return bool(_EN_REFERENCE_RE.search(lowered))


def is_follow_up_question(
    question: str,
    content_terms: list[str],
    has_history: bool,
) -> bool:
    """Detect conversational follow-ups including Thai pro-drop short questions."""
    stripped = question.strip()
    if not has_history or not stripped:
        return False
    if _has_continuation_or_reference(stripped.lower()):
        return True

    compact = _COMPACT_PUNCT_RE.sub("", stripped)
    return (
        len(content_terms) <= FOLLOW_UP_SHORT_CONTENT_TOKEN_THRESHOLD
        and len(compact) <= FOLLOW_UP_SHORT_CHAR_THRESHOLD
    )


def select_dense_weights(context_count: int) -> tuple[float, ...]:
    """Return exponential decay weights for [current, prev_1, prev_2]."""
    if context_count <= 0:
        return (1.0,)
    if context_count == 1:
        return FOLLOW_UP_BLEND_WEIGHTS_1
    return FOLLOW_UP_BLEND_WEIGHTS_2


def _build_follow_up_lexical_query(
    current_terms: list[str],
    context_queries: tuple[str, ...],
) -> str:
    merged = list(current_terms)
    if context_queries and len(current_terms) <= FOLLOW_UP_SHORT_CONTENT_TOKEN_THRESHOLD:
        seen = {term.lower() for term in merged}
        added = 0
        for prev_term in extract_search_terms(context_queries[0]):
            lowered = prev_term.lower()
            if lowered in seen:
                continue
            seen.add(lowered)
            merged.append(prev_term)
            added += 1
            if added >= FOLLOW_UP_LEXICAL_HISTORY_TERMS:
                break
    return build_lexical_websearch_query(merged)


def build_query_context_plan(
    question: str,
    history: list[dict[str, str]],
) -> QueryContextPlan:
    """Build deterministic retrieval & answer-cache plan from question and chat history."""
    raw_query = question.strip()
    current_terms = extract_search_terms(raw_query)
    recent_user_queries = extract_recent_user_questions(history)

    if not is_follow_up_question(raw_query, current_terms, has_history=bool(recent_user_queries)):
        return QueryContextPlan(
            raw_query=raw_query,
            is_follow_up=False,
            allow_answer_cache=True,
            context_user_queries=(),
            dense_weights=(1.0,),
            lexical_query=build_lexical_websearch_query(current_terms),
            trgm_query=raw_query,
        )

    context_queries = recent_user_queries[:FOLLOW_UP_HISTORY_USER_TURNS]
    return QueryContextPlan(
        raw_query=raw_query,
        is_follow_up=True,
        allow_answer_cache=False,
        context_user_queries=context_queries,
        dense_weights=select_dense_weights(len(context_queries)),
        lexical_query=_build_follow_up_lexical_query(current_terms, context_queries),
        trgm_query=raw_query,
    )


def blend_vectors(
    vectors: list[list[float]],
    weights: tuple[float, ...],
) -> list[float]:
    """Compute weighted average of dense vectors and L2-normalize the result."""
    if not vectors:
        raise ValueError("Cannot blend an empty list of vectors.")
    if len(vectors) == 1:
        return vectors[0]

    dim = len(vectors[0])
    if any(len(vec) != dim for vec in vectors):
        raise ValueError("All vectors passed to blend_vectors must share the same dimension.")

    active_weights = weights[: len(vectors)]
    blended = [0.0] * dim
    for weight, vec in zip(active_weights, vectors, strict=True):
        for idx, value in enumerate(vec):
            blended[idx] += weight * value

    norm = math.sqrt(sum(val * val for val in blended))
    if norm == 0.0:
        return blended
    return [val / norm for val in blended]
