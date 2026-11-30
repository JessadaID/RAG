"""Tests for Zero-LLM query context planning and weighted vector blending."""

import math

import pytest

from app.services.query_context import (
    blend_vectors,
    build_query_context_plan,
    extract_recent_user_questions,
)


def test_turn_1_standalone_enables_answer_cache() -> None:
    plan = build_query_context_plan("นโยบายการลาป่วยของพนักงานต้องใช้ใบรับรองแพทย์กี่วันครับ?", [])
    assert plan.is_follow_up is False
    assert plan.allow_answer_cache is True
    assert plan.context_user_queries == ()
    assert plan.dense_weights == (1.0,)
    assert "ลาป่วย" in plan.lexical_query
    assert "วัน" in plan.lexical_query
    assert "ครับ" not in plan.lexical_query
    assert " OR " in plan.lexical_query


@pytest.mark.parametrize(
    "question",
    [
        "แล้วค่าปรับเท่าไหร่?",
        "อันนี้ใช้กับลูกจ้างชั่วคราวไหม?",
        "ขอรายละเอียดเพิ่มเติม",
        "what about its cost?",
        "and the deadline?",
    ],
)
def test_referential_and_continuation_follow_ups(question: str) -> None:
    history = [
        {"role": "user", "content": "นโยบายการลาป่วยของพนักงานประจำ"},
        {"role": "assistant", "content": "พนักงานประจำสามารถลาป่วยได้ 30 วันต่อปี"},
    ]
    plan = build_query_context_plan(question, history)
    assert plan.is_follow_up is True
    assert plan.allow_answer_cache is False
    assert plan.context_user_queries == ("นโยบายการลาป่วยของพนักงานประจำ",)
    assert plan.dense_weights == (0.70, 0.30)


@pytest.mark.parametrize("question", ["ต้องใช้เอกสารอะไรบ้าง?", "กี่วัน?"])
def test_thai_pro_drop_follow_up_expands_lexical_or_terms(question: str) -> None:
    history = [
        {"role": "user", "content": "นโยบายการลาป่วยของพนักงาน"},
        {"role": "assistant", "content": "หากลาป่วยเกิน 3 วันต้องยื่นเอกสารประกอบ"},
    ]
    plan = build_query_context_plan(question, history)
    assert plan.is_follow_up is True
    assert plan.allow_answer_cache is False
    assert plan.context_user_queries == ("นโยบายการลาป่วยของพนักงาน",)
    assert "ลาป่วย" in plan.lexical_query
    assert " OR " in plan.lexical_query


def test_topic_switch_in_multi_turn_stays_standalone() -> None:
    history = [
        {"role": "user", "content": "นโยบายการลาป่วยของพนักงาน"},
        {"role": "assistant", "content": "พนักงานลาป่วยได้ 30 วัน"},
    ]
    question = "นโยบายการเบิกค่าเดินทางต่างประเทศสำหรับผู้บริหารคืออะไร"
    plan = build_query_context_plan(question, history)
    assert plan.is_follow_up is False
    assert plan.allow_answer_cache is True
    assert plan.context_user_queries == ()
    assert plan.dense_weights == (1.0,)


def test_two_turn_follow_up_uses_exponential_decay_weights() -> None:
    history = [
        {"role": "user", "content": "สวัสดิการค่ารักษาพยาบาล"},
        {"role": "assistant", "content": "เบิกได้ตามสิทธิ์ผู้ป่วยนอกและผู้ป่วยใน"},
        {"role": "user", "content": "แล้วกรณีผู้ป่วยนอกเบิกได้กี่บาท?"},
        {"role": "assistant", "content": "ไม่เกิน 2,000 บาทต่อครั้ง"},
    ]
    plan = build_query_context_plan("ต้องใช้เอกสารอะไรบ้าง?", history)
    assert plan.is_follow_up is True
    assert plan.context_user_queries == (
        "แล้วกรณีผู้ป่วยนอกเบิกได้กี่บาท?",
        "สวัสดิการค่ารักษาพยาบาล",
    )
    assert plan.dense_weights == (0.65, 0.25, 0.10)


def test_extract_recent_user_questions_ignores_assistant_and_empty() -> None:
    history = [
        {"role": "user", "content": "Q1"},
        {"role": "assistant", "content": "A1"},
        {"role": "user", "content": "  "},
        {"role": "user", "content": "Q2"},
        {"role": "user", "content": "Q3"},
    ]
    assert extract_recent_user_questions(history) == ("Q3", "Q2")


def test_blend_vectors_normalizes_and_guards_edge_cases() -> None:
    blended = blend_vectors([[1.0, 0.0], [0.0, 1.0]], (0.70, 0.30))
    norm = math.sqrt(sum(v * v for v in blended))
    assert norm == pytest.approx(1.0)
    assert blended[0] > blended[1]

    assert blend_vectors([[0.5, -0.5]], (1.0,)) == [0.5, -0.5]
    assert blend_vectors([[0.0, 0.0], [0.0, 0.0]], (0.70, 0.30)) == [0.0, 0.0]

    with pytest.raises(ValueError):
        blend_vectors([], (1.0,))
    with pytest.raises(ValueError):
        blend_vectors([[1.0, 0.0], [1.0]], (0.70, 0.30))
