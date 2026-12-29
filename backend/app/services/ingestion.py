"""Document ingestion and zero-OCR re-indexing pipeline."""

import asyncio
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import (
    DEFAULT_CHILD_CHUNK_SIZE,
    DEFAULT_CHILD_OVERLAP,
    DEFAULT_CONTEXTUALIZER_CONCURRENCY,
    DEFAULT_PARENT_CHUNK_SIZE,
)
from app.core.exceptions import NotFoundError
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.core.tokenizer import tokenize_for_search
from app.models import ChildChunk, Collection, Document, DocumentPage, ParentChunk
from app.providers.base import ContextualizerProvider, EmbeddingProvider, OCRPageResult, OCRProvider
from app.providers.contextualizer import DisabledContextualizer, build_document_overview
from app.services.chunking import ParentChunkDraft, StructureAwareChunker


class IngestionService:
    """Coordinates OCR extraction, Local Disk persistence, chunking, and pgvector indexing."""

    def __init__(
        self,
        storage: LocalStorageService,
        progress_store: JobProgressStore,
        ocr_provider: OCRProvider,
        embedding_provider: EmbeddingProvider,
        contextualizer: ContextualizerProvider | None = None,
        contextualizer_concurrency: int = DEFAULT_CONTEXTUALIZER_CONCURRENCY,
    ) -> None:
        self.storage = storage
        self.progress_store = progress_store
        self.ocr_provider = ocr_provider
        self.embedding_provider = embedding_provider
        self.contextualizer = contextualizer or DisabledContextualizer()
        self.contextualizer_concurrency = max(1, contextualizer_concurrency)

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
        await self.progress_store.set_job_progress(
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

    async def _enrich_chunks_with_context(
        self,
        document: Document,
        pages: list[tuple[int, str]],
        parent_drafts: list[ParentChunkDraft],
        job_id: str | None,
        progress_status: str = "processing",
    ) -> dict[int, str]:
        """Run concurrent Anthropic Contextual Retrieval enrichment for all child chunks."""
        if isinstance(self.contextualizer, DisabledContextualizer):
            return {}

        work_items = [
            (parent, child) for parent in parent_drafts for child in parent.children
        ]
        total = len(work_items)
        if total == 0:
            return {}

        doc_overview = build_document_overview(document.filename, pages, parent_drafts)
        semaphore = asyncio.Semaphore(self.contextualizer_concurrency)
        completed = 0
        summaries: dict[int, str] = {}

        await self._report_progress(
            job_id,
            progress_status,
            "contextualizing",
            current_page=len(pages),
            total_pages=len(pages),
            percent=15,
            message=f"Contextualizing 0/{total} chunks",
        )

        async def process_one(parent: ParentChunkDraft, child: object) -> None:
            nonlocal completed
            async with semaphore:
                res = await self.contextualizer.generate_chunk_context(
                    document_overview=doc_overview,
                    parent_content=parent.content,
                    chunk_content=child.content,  # type: ignore[attr-defined]
                    filename=document.filename,
                    page_number=child.page_number,  # type: ignore[attr-defined]
                    heading_path=child.heading_path,  # type: ignore[attr-defined]
                )
            if res.was_contextualized and res.context_prefix:
                prefix_line = f"[บริบท: {res.context_prefix}]"
                existing_ctx = str(child.contextual_content)  # type: ignore[attr-defined]
                if "\n" in existing_ctx:
                    header_line, body_rest = existing_ctx.split("\n", 1)
                    child.contextual_content = (  # type: ignore[attr-defined]
                        f"{header_line}\n{prefix_line}\n{body_rest}"
                    )
                else:
                    child.contextual_content = (  # type: ignore[attr-defined]
                        f"{prefix_line}\n{existing_ctx}"
                    )
                child.search_tokens = tokenize_for_search(  # type: ignore[attr-defined]
                    f"{res.context_prefix} {child.content}"  # type: ignore[attr-defined]
                )
                summaries[int(child.chunk_index)] = res.context_prefix  # type: ignore[attr-defined]

            completed += 1
            if completed == total or completed % 5 == 0:
                pct = 15 + int((completed / total) * 60)
                await self._report_progress(
                    job_id,
                    progress_status,
                    "contextualizing",
                    current_page=len(pages),
                    total_pages=len(pages),
                    percent=min(75, pct),
                    message=f"Contextualizing {completed}/{total} chunks",
                )

        await asyncio.gather(*(process_one(p, c) for p, c in work_items))
        return summaries

    async def _persist_chunks(
        self,
        session: AsyncSession,
        document: Document,
        collection: Collection,
        pages: list[tuple[int, str]],
        job_id: str | None,
        progress_status: str = "processing",
    ) -> int:
        await self._report_progress(
            job_id,
            progress_status,
            "chunking",
            current_page=len(pages),
            total_pages=len(pages),
            percent=10,
            message="Splitting Markdown into structure-aware parent/child chunks",
        )
        chunker = self._chunker_for_collection(collection)
        parent_drafts = chunker.chunk_pages(document.filename, pages)

        if not parent_drafts:
            await session.execute(delete(ChildChunk).where(ChildChunk.document_id == document.id))
            await session.execute(delete(ParentChunk).where(ParentChunk.document_id == document.id))
            return 0

        context_summaries = await self._enrich_chunks_with_context(
            document,
            pages,
            parent_drafts,
            job_id,
            progress_status=progress_status,
        )

        all_child_texts = [
            child.contextual_content for parent in parent_drafts for child in parent.children
        ]
        await self._report_progress(
            job_id,
            progress_status,
            "embedding",
            current_page=len(pages),
            total_pages=len(pages),
            percent=80,
            message=f"Embedding {len(all_child_texts)} chunks with BAAI/bge-m3",
        )
        embeddings = await self.embedding_provider.embed_texts(all_child_texts)

        # Swap old chunks only after slow contextualize/embed I/O succeeds for zero-downtime.
        await session.execute(delete(ChildChunk).where(ChildChunk.document_id == document.id))
        await session.execute(delete(ParentChunk).where(ParentChunk.document_id == document.id))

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
                summary = context_summaries.get(c_draft.chunk_index)
                meta: dict[str, object] = {
                    "filename": document.filename,
                    "has_tables": c_draft.has_tables,
                    "has_math": c_draft.has_math,
                    "contextualized": summary is not None,
                }
                if summary is not None:
                    meta["context_summary"] = summary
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
                        metadata_json=meta,
                    )
                )

        return total_children

    async def ingest_document(
        self,
        session: AsyncSession,
        document_id: UUID,
        job_id: str | None = None,
    ) -> Document:
        """Run OpenThai 2.1 OCR -> Disk/DB Pages and pause at pending_review before indexing."""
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
                pct = min(95, max(5, int((page_num / max(1, total_pages)) * 95)))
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

            doc.page_count = len(ocr_pages)
            doc.chunk_count = 0
            doc.status = "pending_review"
            doc.error_message = None
            await session.commit()

            await self._report_progress(
                job_id,
                "pending_review",
                "pending_review",
                current_page=len(ocr_pages),
                total_pages=len(ocr_pages),
                percent=100,
                message=f"OCR completed ({len(ocr_pages)} pages) — awaiting review",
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

        active_status = "reindexing" if doc.status == "reindexing" else "processing"
        doc.status = active_status
        doc.error_message = None
        await session.commit()

        try:
            pages_tuples = [(row.page_number, row.markdown_content) for row in page_rows]
            chunk_count = await self._persist_chunks(
                session,
                doc,
                collection,
                pages_tuples,
                job_id,
                progress_status=active_status,
            )
            doc.chunk_count = chunk_count
            doc.status = "ready"
            doc.error_message = None
            await session.commit()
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
