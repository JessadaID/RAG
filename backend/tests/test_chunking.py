"""Tests for structure-aware Parent-Child Markdown chunking."""

from app.services.chunking import StructureAwareChunker


def test_html_table_with_rowspan_colspan_stays_intact() -> None:
    html_table = (
        "<table><thead><tr><th rowspan='2'>หมวด</th><th colspan='2'>งบประมาณ</th></tr>"
        "<tr><th>ปี 2568</th><th>ปี 2569</th></tr></thead>"
        "<tbody><tr><td>ค่าตอบแทน</td><td>120,000</td><td>150,000</td></tr></tbody></table>"
    )
    pages = [
        (
            1,
            f"# รายงานงบประมาณ\n\n## สรุปตัวเลข\n\nย่อหน้านำสั้นๆ\n\n{html_table}\n\nคำอธิบายท้ายตาราง",
        )
    ]
    chunker = StructureAwareChunker(parent_chunk_size=1200, child_chunk_size=220, child_overlap=40)
    parents = chunker.chunk_pages("budget.pdf", pages)

    assert len(parents) >= 1
    all_children = [c for p in parents for c in p.children]
    table_children = [c for c in all_children if c.has_tables]
    assert len(table_children) == 1
    assert "rowspan='2'" in table_children[0].content
    assert "colspan='2'" in table_children[0].content
    assert "ค่าตอบแทน" in table_children[0].content
    assert table_children[0].heading_path == "รายงานงบประมาณ > สรุปตัวเลข"
    assert "[เอกสาร: budget.pdf | หน้า 1 | หัวข้อ: รายงานงบประมาณ > สรุปตัวเลข]" in (
        table_children[0].contextual_content
    )


def test_latex_math_and_blank_page_handling() -> None:
    pages = [
        (1, "   \n\n  "),
        (
            2,
            "# สูตรคำนวณ\n\nคำอธิบายสูตร:\n\n$$\nE = mc^2 + \\sum_{i=1}^{n} x_i\n$$\n\nสรุปผล",
        ),
    ]
    chunker = StructureAwareChunker(parent_chunk_size=1000, child_chunk_size=100, child_overlap=20)
    parents = chunker.chunk_pages("physics.pdf", pages)

    assert len(parents) == 1
    assert parents[0].page_start == 2
    math_children = [c for c in parents[0].children if c.has_math]
    assert len(math_children) == 1
    assert "E = mc^2" in math_children[0].content
    assert math_children[0].content.startswith("$$")
    assert math_children[0].content.endswith("$$")


def test_heading_hierarchy_resets_across_pages() -> None:
    pages = [
        (1, "# บทที่ 1\n\n## หัวข้อย่อย A\n\nเนื้อหา A"),
        (2, "# บทที่ 2\n\nเนื้อหาบทที่ 2"),
    ]
    chunker = StructureAwareChunker(parent_chunk_size=300, child_chunk_size=200, child_overlap=20)
    parents = chunker.chunk_pages("manual.pdf", pages)

    assert len(parents) == 2
    assert parents[0].heading_path == "บทที่ 1 > หัวข้อย่อย A"
    assert parents[1].heading_path == "บทที่ 2"
