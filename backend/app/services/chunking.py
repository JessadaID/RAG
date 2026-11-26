"""Structure-aware Parent-Child Markdown chunker tailored for OpenThai 2.1 OCR."""

import re
from dataclasses import dataclass

from app.core.config import (
    DEFAULT_CHILD_CHUNK_SIZE,
    DEFAULT_CHILD_OVERLAP,
    DEFAULT_MAX_ATOMIC_CHUNK_SIZE,
    DEFAULT_PARENT_CHUNK_SIZE,
)
from app.core.tokenizer import tokenize_for_search

_ATOMIC_BLOCK_RE = re.compile(
    r"(<table\b[^>]*>.*?</table>|\$\$.+?\$\$)",
    re.DOTALL | re.IGNORECASE,
)
_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*$")
_GFM_TABLE_LINE_RE = re.compile(r"^\s*\|.*\|\s*$")


@dataclass(slots=True)
class MarkdownBlock:
    """Typed structural unit extracted from a Markdown page."""

    kind: str  # "heading" | "table" | "math" | "paragraph"
    text: str
    page_number: int
    heading_level: int = 0
    heading_title: str = ""
    heading_path: str = ""

    @property
    def is_atomic(self) -> bool:
        return self.kind in {"table", "math"}


@dataclass(slots=True)
class ChildChunkDraft:
    """Fine-grained retrieval unit linked to a parent draft."""

    chunk_index: int
    page_number: int
    heading_path: str
    content: str
    contextual_content: str
    search_tokens: str
    has_tables: bool
    has_math: bool


@dataclass(slots=True)
class ParentChunkDraft:
    """Coarse Markdown section preserving tables, math, and surrounding narrative."""

    parent_index: int
    page_start: int
    page_end: int
    heading_path: str
    content: str
    char_count: int
    children: list[ChildChunkDraft]


def _update_heading_stack(stack: list[tuple[int, str]], level: int, title: str) -> str:
    while stack and stack[-1][0] >= level:
        stack.pop()
    stack.append((level, title.strip()))
    return " > ".join(item[1] for item in stack)


def _split_non_atomic_segment(
    segment: str,
    page_number: int,
    heading_stack: list[tuple[int, str]],
) -> list[MarkdownBlock]:
    """Split standard Markdown prose into heading, GFM table, and paragraph blocks."""
    blocks: list[MarkdownBlock] = []
    lines = segment.splitlines()
    idx = 0
    paragraph_lines: list[str] = []

    def flush_paragraph() -> None:
        text = "\n".join(paragraph_lines).strip()
        paragraph_lines.clear()
        if text:
            blocks.append(
                MarkdownBlock(
                    kind="paragraph",
                    text=text,
                    page_number=page_number,
                    heading_path=" > ".join(item[1] for item in heading_stack),
                )
            )

    while idx < len(lines):
        line = lines[idx]
        heading_match = _HEADING_RE.match(line.strip())
        if heading_match:
            flush_paragraph()
            level = len(heading_match.group(1))
            title = heading_match.group(2).strip()
            path = _update_heading_stack(heading_stack, level, title)
            blocks.append(
                MarkdownBlock(
                    kind="heading",
                    text=line.strip(),
                    page_number=page_number,
                    heading_level=level,
                    heading_title=title,
                    heading_path=path,
                )
            )
            idx += 1
            continue

        if _GFM_TABLE_LINE_RE.match(line):
            flush_paragraph()
            table_lines: list[str] = []
            while idx < len(lines) and _GFM_TABLE_LINE_RE.match(lines[idx]):
                table_lines.append(lines[idx])
                idx += 1
            table_text = "\n".join(table_lines).strip()
            if table_text:
                blocks.append(
                    MarkdownBlock(
                        kind="table",
                        text=table_text,
                        page_number=page_number,
                        heading_path=" > ".join(item[1] for item in heading_stack),
                    )
                )
            continue

        if not line.strip():
            flush_paragraph()
            idx += 1
            continue

        paragraph_lines.append(line)
        idx += 1

    flush_paragraph()
    return blocks


def parse_pages_to_blocks(pages: list[tuple[int, str]]) -> list[MarkdownBlock]:
    """Parse ordered (page_number, markdown) tuples into typed blocks with heading breadcrumbs."""
    blocks: list[MarkdownBlock] = []
    heading_stack: list[tuple[int, str]] = []

    for page_number, markdown in pages:
        if not markdown or not markdown.strip():
            continue

        cursor = 0
        for match in _ATOMIC_BLOCK_RE.finditer(markdown):
            before = markdown[cursor : match.start()]
            if before.strip():
                blocks.extend(_split_non_atomic_segment(before, page_number, heading_stack))

            raw_atomic = match.group(0).strip()
            kind = "table" if raw_atomic.lower().startswith("<table") else "math"
            blocks.append(
                MarkdownBlock(
                    kind=kind,
                    text=raw_atomic,
                    page_number=page_number,
                    heading_path=" > ".join(item[1] for item in heading_stack),
                )
            )
            cursor = match.end()

        after = markdown[cursor:]
        if after.strip():
            blocks.extend(_split_non_atomic_segment(after, page_number, heading_stack))

    return blocks


def _split_text_with_overlap(text: str, max_size: int, overlap: int) -> list[str]:
    """Split prose text cleanly on sentence/word boundaries with character overlap."""
    cleaned = text.strip()
    if not cleaned:
        return []
    if len(cleaned) <= max_size:
        return [cleaned]

    chunks: list[str] = []
    start = 0
    text_len = len(cleaned)
    safe_overlap = min(overlap, max(0, max_size // 3))

    while start < text_len:
        end = min(text_len, start + max_size)
        if end < text_len:
            window = cleaned[start:end]
            for sep in ("\n\n", "\n", "。", ". ", " "):
                sep_pos = window.rfind(sep)
                if sep_pos > max_size // 2:
                    end = start + sep_pos + len(sep)
                    break
        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= text_len:
            break
        next_start = max(start + 1, end - safe_overlap)
        start = next_start

    return chunks


class StructureAwareChunker:
    """Produces Parent-Child chunks preserving HTML tables, LaTeX math, and heading context."""

    def __init__(
        self,
        parent_chunk_size: int = DEFAULT_PARENT_CHUNK_SIZE,
        child_chunk_size: int = DEFAULT_CHILD_CHUNK_SIZE,
        child_overlap: int = DEFAULT_CHILD_OVERLAP,
        max_atomic_chunk_size: int = DEFAULT_MAX_ATOMIC_CHUNK_SIZE,
    ) -> None:
        self.parent_chunk_size = parent_chunk_size
        self.child_chunk_size = child_chunk_size
        self.child_overlap = child_overlap
        self.max_atomic_chunk_size = max_atomic_chunk_size

    def _build_contextual_text(
        self,
        filename: str,
        page_number: int,
        heading_path: str,
        content: str,
    ) -> str:
        heading_label = heading_path or "เนื้อหาหลัก"
        return f"[เอกสาร: {filename} | หน้า {page_number} | หัวข้อ: {heading_label}]\n{content}"

    def _build_children_for_parent(
        self,
        filename: str,
        blocks: list[MarkdownBlock],
        start_chunk_index: int,
    ) -> list[ChildChunkDraft]:
        children: list[ChildChunkDraft] = []
        chunk_idx = start_chunk_index
        prose_buffer: list[MarkdownBlock] = []

        def flush_prose_buffer() -> None:
            nonlocal chunk_idx
            if not prose_buffer:
                return
            combined = "\n\n".join(b.text for b in prose_buffer).strip()
            page_num = prose_buffer[0].page_number
            heading_path = prose_buffer[-1].heading_path
            prose_buffer.clear()

            for part in _split_text_with_overlap(
                combined, self.child_chunk_size, self.child_overlap
            ):
                children.append(
                    ChildChunkDraft(
                        chunk_index=chunk_idx,
                        page_number=page_num,
                        heading_path=heading_path,
                        content=part,
                        contextual_content=self._build_contextual_text(
                            filename, page_num, heading_path, part
                        ),
                        search_tokens=tokenize_for_search(part),
                        has_tables=False,
                        has_math=False,
                    )
                )
                chunk_idx += 1

        for block in blocks:
            if block.is_atomic:
                flush_prose_buffer()
                atomic_text = block.text
                if len(atomic_text) > self.max_atomic_chunk_size:
                    sub_parts = _split_text_with_overlap(
                        atomic_text, self.max_atomic_chunk_size, 0
                    )
                else:
                    sub_parts = [atomic_text]
                for part in sub_parts:
                    children.append(
                        ChildChunkDraft(
                            chunk_index=chunk_idx,
                            page_number=block.page_number,
                            heading_path=block.heading_path,
                            content=part,
                            contextual_content=self._build_contextual_text(
                                filename, block.page_number, block.heading_path, part
                            ),
                            search_tokens=tokenize_for_search(part),
                            has_tables=(block.kind == "table"),
                            has_math=(block.kind == "math"),
                        )
                    )
                    chunk_idx += 1
            else:
                prose_buffer.append(block)
                current_len = sum(len(b.text) for b in prose_buffer)
                if current_len >= self.child_chunk_size:
                    flush_prose_buffer()

        flush_prose_buffer()
        return children

    def chunk_pages(
        self,
        filename: str,
        pages: list[tuple[int, str]],
    ) -> list[ParentChunkDraft]:
        """Convert ordered document pages into ParentChunkDrafts with nested ChildChunkDrafts."""
        blocks = parse_pages_to_blocks(pages)
        if not blocks:
            return []

        parent_groups: list[list[MarkdownBlock]] = []
        current_group: list[MarkdownBlock] = []
        current_len = 0

        for block in blocks:
            block_len = len(block.text)
            has_body = any(b.kind != "heading" for b in current_group)
            should_break_section = (
                block.kind == "heading"
                and current_group
                and has_body
                and (block.heading_level == 1 or current_len >= self.child_chunk_size)
            )
            would_overflow = (
                current_group
                and (current_len + block_len > self.parent_chunk_size)
                and not (len(current_group) == 1 and current_group[0].kind == "heading")
            )
            if should_break_section or would_overflow:
                parent_groups.append(current_group)
                current_group = [block]
                current_len = block_len
            else:
                current_group.append(block)
                current_len += block_len + 2

        if current_group:
            parent_groups.append(current_group)

        parents: list[ParentChunkDraft] = []
        global_child_idx = 0

        for parent_idx, group in enumerate(parent_groups):
            content = "\n\n".join(b.text for b in group).strip()
            if not content:
                continue
            page_start = min(b.page_number for b in group)
            page_end = max(b.page_number for b in group)
            heading_path = next(
                (b.heading_path for b in reversed(group) if b.heading_path),
                "",
            )
            children = self._build_children_for_parent(filename, group, global_child_idx)
            if not children:
                continue
            global_child_idx += len(children)
            parents.append(
                ParentChunkDraft(
                    parent_index=parent_idx,
                    page_start=page_start,
                    page_end=page_end,
                    heading_path=heading_path,
                    content=content,
                    char_count=len(content),
                    children=children,
                )
            )

        return parents
