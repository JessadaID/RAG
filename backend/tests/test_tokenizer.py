"""Tests for Thai + English search tokenization and query normalization."""

from app.core.tokenizer import (
    build_lexical_websearch_query,
    extract_search_terms,
    tokenize_for_search,
)


def test_tokenize_thai_and_english_with_html_table() -> None:
    sample = "<table><tr><td>ระบบเสนอหัวข้อโครงงาน</td><td>CS-401</td></tr></table>"
    tokens = tokenize_for_search(sample)
    assert "ระบบ" in tokens
    assert "โครงงาน" in tokens
    assert "CS" in tokens
    assert "401" in tokens
    assert "<table>" not in tokens


def test_tokenize_empty_returns_empty() -> None:
    assert tokenize_for_search("   ") == ""


def test_extract_search_terms_strips_politeness_and_preserves_domain_terms() -> None:
    terms = extract_search_terms("ช่วยเช็กรหัส CS-401 หน่อยครับว่าเงื่อนไขผ่านคืออะไร")
    assert terms == ["เช็ก", "รหัส", "CS", "401", "เงื่อนไข", "ผ่าน"]

    leave_terms = extract_search_terms("นโยบายการลาป่วยของพนักงานต้องใช้ใบรับรองแพทย์กี่วันครับ?")
    assert "ลาป่วย" in leave_terms
    assert "ใบรับรองแพทย์" in leave_terms
    assert "วัน" in leave_terms
    assert "ครับ" not in leave_terms


def test_extract_search_terms_falls_back_when_only_stopwords() -> None:
    assert extract_search_terms("ครับ ค่ะ หน่อย") == ["ครับ", "ค่ะ", "หน่อย"]


def test_build_lexical_websearch_query_joins_or_dedup_and_caps() -> None:
    terms = ["CS", "401", "cs", "OR", "เงื่อนไข", "ผ่าน", "ระบบ"]
    assert build_lexical_websearch_query(terms, max_terms=3) == "CS OR 401 OR เงื่อนไข"
    assert build_lexical_websearch_query([]) == ""
