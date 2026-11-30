"""Thai + English search tokenization helpers for PostgreSQL FTS."""

import re

from bs4 import BeautifulSoup
from pythainlp.tokenize import word_tokenize

from app.core.config import MAX_LEXICAL_QUERY_TERMS

_MULTI_SPACE_RE = re.compile(r"\s+")
_MARKDOWN_NOISE_RE = re.compile(r"[#*`>\[\]|$\\]+")
_NON_WORD_TOKEN_RE = re.compile(r"^[\W_]+$", re.UNICODE)
_TSQUERY_UNSAFE_RE = re.compile(r"[\"'()|&!:*<>\\-]+")

# Lightweight conversational stopwords/fillers so official/domain terms stay intact.
_LIGHTWEIGHT_QUERY_STOPWORDS: frozenset[str] = frozenset(
    {
        "ครับ", "ค่ะ", "คะ", "จ้า", "จ๊ะ", "นะ", "นะครับ", "นะคะ", "หน่อย",
        "ช่วย", "กรุณา", "รบกวน", "อยากทราบ", "ขอทราบ", "อยากรู้", "ขอ",
        "บอก", "ว่า", "ว่าแล้ว", "คือ", "อะไร", "ยังไง", "อย่างไร", "แบบไหน",
        "เท่าไหร่", "เท่าไร", "กี่", "บ้าง", "ไหม", "มั้ย", "เหรอ", "หรือเปล่า",
        "ล่ะ", "ละ", "แล้ว", "ก็", "ของ", "ที่", "ใน", "และ", "หรือ", "กับ",
        "จาก", "ถึง", "ให้", "ได้", "เป็น", "มี", "อยู่", "จะ", "ต้อง", "ใช้",
        "ทำ", "การ", "ความ", "นี้", "นั้น", "มัน", "อันนี้", "อันนั้น",
        "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
        "what", "how", "why", "when", "where", "who", "which", "of", "to",
        "in", "on", "at", "for", "with", "about", "from", "by", "as", "and",
        "or", "but", "so", "if", "do", "does", "did", "can", "could",
        "should", "would", "please", "tell", "me", "you", "it", "its",
        "this", "that", "these", "those",
    }
)
_TSQUERY_BOOLEAN_WORDS: frozenset[str] = frozenset({"or", "and"})


def strip_markup_for_search(text: str) -> str:
    """Strip HTML tags and Markdown syntax symbols while keeping cell/formula text."""
    if not text:
        return ""
    if "<" in text and ">" in text:
        soup = BeautifulSoup(text, "html.parser")
        plain = soup.get_text(separator=" ")
    else:
        plain = text
    plain = _MARKDOWN_NOISE_RE.sub(" ", plain)
    return _MULTI_SPACE_RE.sub(" ", plain).strip()


def tokenize_for_search(text: str) -> str:
    """Segment Thai/English text into space-separated tokens for PostgreSQL tsvector('simple')."""
    cleaned = strip_markup_for_search(text)
    if not cleaned:
        return ""
    tokens = word_tokenize(cleaned, engine="newmm", keep_whitespace=False)
    filtered = [tok.strip() for tok in tokens if tok.strip()]
    return " ".join(filtered)


def _sanitize_query_token(token: str) -> str:
    """Strip PostgreSQL websearch_to_tsquery operators and surrounding whitespace."""
    cleaned = _TSQUERY_UNSAFE_RE.sub("", token).strip()
    if not cleaned or _NON_WORD_TOKEN_RE.match(cleaned):
        return ""
    return cleaned


def extract_search_terms(text: str) -> list[str]:
    """Extract deduplicated content terms from a user query, falling back if all are stopwords."""
    cleaned = strip_markup_for_search(text)
    if not cleaned:
        return []

    raw_tokens = word_tokenize(cleaned, engine="newmm", keep_whitespace=False)
    non_punct: list[str] = []
    content_terms: list[str] = []
    seen_non_punct: set[str] = set()
    seen_content: set[str] = set()

    for raw in raw_tokens:
        tok = _sanitize_query_token(raw)
        if not tok:
            continue
        lowered = tok.lower()
        if lowered not in seen_non_punct:
            seen_non_punct.add(lowered)
            non_punct.append(tok)
        if lowered not in _LIGHTWEIGHT_QUERY_STOPWORDS and lowered not in seen_content:
            seen_content.add(lowered)
            content_terms.append(tok)

    return content_terms if content_terms else non_punct


def build_lexical_websearch_query(
    terms: list[str],
    max_terms: int = MAX_LEXICAL_QUERY_TERMS,
) -> str:
    """Build an OR-joined query string safe for PostgreSQL websearch_to_tsquery('simple', ...)."""
    if not terms or max_terms <= 0:
        return ""

    unique_terms: list[str] = []
    seen: set[str] = set()
    for raw in terms:
        tok = _sanitize_query_token(raw)
        lowered = tok.lower()
        if not tok or lowered in _TSQUERY_BOOLEAN_WORDS or lowered in seen:
            continue
        seen.add(lowered)
        unique_terms.append(tok)
        if len(unique_terms) >= max_terms:
            break

    return " OR ".join(unique_terms)
