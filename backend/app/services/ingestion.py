"""Document ingestion and zero-OCR re-indexing pipeline."""

from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import (
    DEFAULT_CHILD_CHUNK_SIZE,
    DEFAULT_CHILD_OVERLAP,
    DEFAULT_PARENT_CHUNK_SIZE,
)
from app.core.exceptions import NotFoundError
from app.core.redis import CacheService
from app.core.storage import LocalStorageService
from app.models import ChildChunk, Collection, Document, DocumentPage, ParentChunk
from app.providers.base import EmbeddingProvider, OCRPageResult, OCRProvider
from app.services.chunking import StructureAwareChunker


class IngestionService:
    """Coordinates OCR extraction, Local Disk persistence, chunking, and pgvector indexing."""

    def __init__(
        self,
        storage: LocalStorageService,
        cache: CacheService,
        ocr_provider: OCRProvider,
        embedding_provider: EmbeddingProvider,
    ) -> None:
        self.storage = storage
        self.cache = cache
        self.ocr_provider = ocr_provider
        self.embedding_provider = embedding_provider

    async def _report_progress(
        self,
        job_id: str | None,
        status: str,
        stage: str,
        *,
        current_page: int = 0,
        total_pages: int = 0,
        percent: int = 0,
        message: str = "",
        error_message: str | None = None,
    ) -> None:
        if not job_id:
            return
        await self.cache.set_job_progress(
            job_id,
            {
                "status": status,
                "stage": stage,
                "current_page": current_page,
                "total_pages": total_pages,
                "percent": percent,
                "message": message,
                "error_message": error_message,
            },
        )

    def _chunker_for_collection(self, collection: Collection) -> StructureAwareChunker:
        cfg = collection.settings_json or {}
        return StructureAwareChunker(
            parent_chunk_size=int(cfg.get("parent_chunk_size", DEFAULT_PARENT_CHUNK_SIZE)),
            child_chunk_size=int(cfg.get("child_chunk_size", DEFAULT_CHILD_CHUNK_SIZE)),
            child_overlap=int(cfg.get("child_overlap", DEFAULT_CHILD_OVERLAP)),
        )

    async def _persist_chunks(
        self,
        session: AsyncSession,
        document: Document,
        collection: Collection,
        pages: list[tuple[int, str]],
        job_id: str | None,
    ) -> int:
        await self._report_progress(
            job_id,
            "processing",
            "chunking",
            current_page=len(pages),
            total_pages=len(pages),
            percent=82,
            message="Splitting Markdown into structure-aware parent/child chunks",
        )
        chunker = self._chunker_for_collection(collection)
        parent_drafts = chunker.chunk_pages(document.filename, pages)

        await session.execute(delete(ChildChunk).where(ChildChunk.document_id == document.id))
        await session.execute(delete(ParentChunk).where(ParentChunk.document_id == document.id))

        if not parent_drafts:
            return 0

        all_child_texts = [
            child.contextual_content for parent in parent_drafts for child in parent.children
        ]
        await self._report_progress(
            job_id,
            "processing",
            "embedding",
            current_page=len(pages),
            total_pages=len(pages),
            percent=90,
            message=f"Embedding {len(all_child_texts)} chunks with BAAI/bge-m3",
        )
        embeddings = await self.embedding_provider.embed_texts(all_child_texts)

        embed_cursor = 0
        total_children = 0
        for p_draft in parent_drafts:
            parent_row = ParentChunk(
                collection_id=document.collection_id,
                document_id=document.id,
                parent_index=p_draft.parent_index,
                page_start=p_draft.page_start,
                page_end=p_draft.page_end,
                heading_path=p_draft.heading_path[:500],
                content=p_draft.content,
                char_count=p_draft.char_count,
                metadata_json={"filename": document.filename},
            )
            session.add(parent_row)
            await session.flush()

            for c_draft in p_draft.children:
                vec = embeddings[embed_cursor]
                embed_cursor += 1
                total_children += 1
                session.add(
                    ChildChunk(
                        collection_id=document.collection_id,
                        document_id=document.id,
                        parent_id=parent_row.id,
                        chunk_index=c_draft.chunk_index,
                        page_number=c_draft.page_number,
                        heading_path=c_draft.heading_path[:500],
                        content=c_draft.content,
                        contextual_content=c_draft.contextual_content,
                        search_tokens=c_draft.search_tokens,
                        embedding=vec,
                        metadata_json={
                            "filename": document.filename,
                            "has_tables": c_draft.has_tables,
                            "has_math": c_draft.has_math,
                        },
                    )
                )

        return total_children

    async def ingest_document(
        self,
        session: AsyncSession,
        document_id: UUID,
        job_id: str | None = None,
    ) -> Document:
        """Run full OpenThai 2.1 OCR -> Disk/DB Pages -> Chunk -> Embed -> pgvector pipeline."""
        doc = await session.get(Document, document_id)
        if doc is None:
            raise NotFoundError(f"Document {document_id} not found.")
        collection = await session.get(Collection, doc.collection_id)
        if collection is None:
            raise NotFoundError(f"Collection {doc.collection_id} not found.")

        doc.status = "processing"
        doc.error_message = None
        await session.commit()

        await self._report_progress(
            job_id,
            "processing",
            "rendering",
            percent=2,
            message="Preparing PDF pages for OpenThai 2.1 OCR",
        )

        try:
            pdf_path = self.storage.get_pdf_path(doc.collection_id, doc.id)

            async def on_page_done(
                page_num: int, total_pages: int, result: OCRPageResult
            ) -> None:
                self.storage.save_page_markdown(
                    doc.collection_id, doc.id, page_num, result.markdown_content
                )
                pct = min(80, max(5, int((page_num / max(1, total_pages)) * 80)))
                await self._report_progress(
                    job_id,
                    "processing",
                    "ocr",
                    current_page=page_num,
                    total_pages=total_pages,
                    percent=pct,
                    message=f"OCR page {page_num}/{total_pages}",
                )

            ocr_pages = await self.ocr_provider.extract_pages(pdf_path, on_page_done=on_page_done)

            await session.execute(delete(DocumentPage).where(DocumentPage.document_id == doc.id))
            pages_tuples: list[tuple[int, str]] = []
            for p in ocr_pages:
                session.add(
                    DocumentPage(
                        document_id=doc.id,
                        page_number=p.page_number,
                        markdown_content=p.markdown_content,
                        char_count=p.char_count,
                        has_tables=p.has_tables,
                        has_math=p.has_math,
                        ocr_duration_ms=p.duration_ms,
                    )
                )
                pages_tuples.append((p.page_number, p.markdown_content))

            self.storage.save_full_markdown(doc.collection_id, doc.id, pages_tuples)

            chunk_count = await self._persist_chunks(session, doc, collection, pages_tuples, job_id)
            doc.page_count = len(ocr_pages)
            doc.chunk_count = chunk_count
            doc.status = "ready"
            doc.error_message = None
            await session.commit()
            await self.cache.bump_collection_version(doc.collection_id)

            await self._report_progress(
                job_id,
                "ready",
                "complete",
                current_page=len(ocr_pages),
                total_pages=len(ocr_pages),
                percent=100,
                message=f"Completed {len(ocr_pages)} pages, {chunk_count} chunks",
            )
            return doc
        except Exception as exc:
            await session.rollback()
            failed_doc = await session.get(Document, document_id)
            if failed_doc is not None:
                failed_doc.status = "failed"
                failed_doc.error_message = str(exc)
                await session.commit()
            await self._report_progress(
                job_id,
                "failed",
                "failed",
                percent=0,
                message="Ingestion failed",
                error_message=str(exc),
            )
            raise

    async def reindex_document(
        self,
        session: AsyncSession,
        document_id: UUID,
        job_id: str | None = None,
    ) -> Document:
        """Re-chunk and re-embed from saved DocumentPages without re-running OCR."""
        doc = await session.get(Document, document_id)
        if doc is None:
            raise NotFoundError(f"Document {document_id} not found.")
        collection = await session.get(Collection, doc.collection_id)
        if collection is None:
            raise NotFoundError(f"Collection {doc.collection_id} not found.")

        result = await session.execute(
            select(DocumentPage)
            .where(DocumentPage.document_id == doc.id)
            .order_by(DocumentPage.page_number)
        )
        page_rows = list(result.scalars().all())
        if not page_rows:
            return await self.ingest_document(session, document_id, job_id)

        doc.status = "processing"
        doc.error_message = None
        await session.commit()

        try:
            pages_tuples = [(row.page_number, row.markdown_content) for row in page_rows]
            chunk_count = await self._persist_chunks(session, doc, collection, pages_tuples, job_id)
            doc.chunk_count = chunk_count
            doc.status = "ready"
            doc.error_message = None
            await session.commit()
            await self.cache.bump_collection_version(doc.collection_id)
            await self._report_progress(
                job_id,
                "ready",
                "complete",
                current_page=len(page_rows),
                total_pages=len(page_rows),
                percent=100,
                message=f"Re-indexed {chunk_count} chunks",
            )
            return doc
        except Exception as exc:
            await session.rollback()
            failed_doc = await session.get(Document, document_id)
            if failed_doc is not None:
                failed_doc.status = "failed"
                failed_doc.error_message = str(exc)
                await session.commit()
            await self._report_progress(
                job_id,
                "failed",
                "failed",
                message="Re-index failed",
                error_message=str(exc),
            )
            raise
