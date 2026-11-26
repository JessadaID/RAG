"""Thai + English search tokenization helpers for PostgreSQL FTS."""

import re

from bs4 import BeautifulSoup
from pythainlp.tokenize import word_tokenize

_MULTI_SPACE_RE = re.compile(r"\s+")
_MARKDOWN_NOISE_RE = re.compile(r"[#*`>\[\]|$\\]+")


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
