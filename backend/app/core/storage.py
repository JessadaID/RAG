"""Local Disk file storage service for PDFs and extracted OpenThai Markdown."""

import hashlib
import shutil
from pathlib import Path
from uuid import UUID

from app.core.exceptions import ValidationError


class LocalStorageService:
    """Manages per-collection and per-document files safely on Local Disk."""

    def __init__(self, base_dir: Path) -> None:
        self.base_dir = base_dir.resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def _safe_doc_dir(self, collection_id: UUID | str, document_id: UUID | str) -> Path:
        doc_dir = (self.base_dir / str(collection_id) / str(document_id)).resolve()
        if not str(doc_dir).startswith(str(self.base_dir)):
            raise ValidationError("Invalid storage path.")
        return doc_dir

    def _safe_collection_dir(self, collection_id: UUID | str) -> Path:
        col_dir = (self.base_dir / str(collection_id)).resolve()
        if not str(col_dir).startswith(str(self.base_dir)):
            raise ValidationError("Invalid collection storage path.")
        return col_dir

    def save_pdf_bytes(
        self,
        collection_id: UUID | str,
        document_id: UUID | str,
        data: bytes,
    ) -> tuple[Path, str, int]:
        """Write PDF bytes to Local Disk and return (absolute_path, sha256_hex, size_bytes)."""
        if not data:
            raise ValidationError("Uploaded PDF file is empty.")
        doc_dir = self._safe_doc_dir(collection_id, document_id)
        doc_dir.mkdir(parents=True, exist_ok=True)
        pdf_path = doc_dir / "original.pdf"
        pdf_path.write_bytes(data)
        digest = hashlib.sha256(data).hexdigest()
        return pdf_path, digest, len(data)

    def save_page_markdown(
        self,
        collection_id: UUID | str,
        document_id: UUID | str,
        page_number: int,
        markdown_content: str,
    ) -> Path:
        """Persist single-page extracted Markdown to Local Disk."""
        doc_dir = self._safe_doc_dir(collection_id, document_id)
        pages_dir = doc_dir / "pages"
        pages_dir.mkdir(parents=True, exist_ok=True)
        page_path = pages_dir / f"page_{page_number:04d}.md"
        page_path.write_text(markdown_content, encoding="utf-8")
        return page_path

    def save_full_markdown(
        self,
        collection_id: UUID | str,
        document_id: UUID | str,
        pages_markdown: list[tuple[int, str]],
    ) -> Path:
        """Persist combined document Markdown across all pages."""
        doc_dir = self._safe_doc_dir(collection_id, document_id)
        doc_dir.mkdir(parents=True, exist_ok=True)
        sections = [f"<!-- Page {num} -->\n{md}" for num, md in pages_markdown if md.strip()]
        full_path = doc_dir / "full.md"
        full_path.write_text("\n\n---\n\n".join(sections), encoding="utf-8")
        return full_path

    def get_pdf_path(self, collection_id: UUID | str, document_id: UUID | str) -> Path:
        """Return absolute path to stored original.pdf."""
        return self._safe_doc_dir(collection_id, document_id) / "original.pdf"

    def delete_document_dir(self, collection_id: UUID | str, document_id: UUID | str) -> None:
        """Remove a document's directory from Local Disk."""
        doc_dir = self._safe_doc_dir(collection_id, document_id)
        if doc_dir.exists():
            shutil.rmtree(doc_dir, ignore_errors=True)

    def delete_collection_dir(self, collection_id: UUID | str) -> None:
        """Remove an entire collection directory from Local Disk."""
        col_dir = self._safe_collection_dir(collection_id)
        if col_dir.exists():
            shutil.rmtree(col_dir, ignore_errors=True)
