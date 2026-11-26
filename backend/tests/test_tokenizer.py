"""Tests for Thai + English search tokenization."""

from app.core.tokenizer import tokenize_for_search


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
