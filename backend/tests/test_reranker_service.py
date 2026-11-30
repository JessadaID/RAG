"""Tests for slim ONNX reranker_service HTTP microservice and HTTPReranker integration."""

import importlib.util
from pathlib import Path
from typing import Any

from httpx import ASGITransport, AsyncClient

from app.core.config import Settings
from app.providers.base import RerankCandidate
from app.providers.reranker import HTTPReranker


def _load_reranker_service_module() -> Any:
    server_path = Path(__file__).resolve().parents[2] / "reranker_service" / "server.py"
    spec = importlib.util.spec_from_file_location("reranker_service_server", server_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_sigmoid_scores_bounds_and_midpoint() -> None:
    mod = _load_reranker_service_module()
    scores = mod.sigmoid_scores([0.0, 100.0, -100.0])
    assert scores[0] == 0.5
    assert 0.9999 < scores[1] <= 1.0
    assert 0.0 <= scores[2] < 0.0001


async def test_reranker_service_endpoints_auth_and_http_reranker_e2e() -> None:
    mod = _load_reranker_service_module()
    reranker_app = mod.app

    class _FakeOnnxEngine:
        def score_pairs(self, query: str, documents: list[str]) -> list[float]:
            _ = query
            mapping = {
                "ไม่เกี่ยวข้อง": 0.12,
                "นโยบายการลาป่วย": 0.94,
                "การลาพักร้อน": 0.58,
            }
            return [mapping.get(doc, 0.25) for doc in documents]

    reranker_app.state.reranker_engine = _FakeOnnxEngine()
    reranker_app.state.model_name = "BAAI/bge-reranker-v2-m3"
    reranker_app.state.onnx_file = "onnx/model_int8.onnx"
    reranker_app.state.threads = 4
    reranker_app.state.max_length = 512
    reranker_app.state.api_key = "rerank-secret"

    transport = ASGITransport(app=reranker_app)
    async with AsyncClient(transport=transport, base_url="http://reranker.local") as client:
        health = await client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "healthy"
        assert health.json()["model"] == "BAAI/bge-reranker-v2-m3"

        unauth = await client.post("/rerank", json={"query": "ลาป่วย", "documents": ["a"]})
        assert unauth.status_code == 401

        bad_key = await client.post(
            "/rerank",
            headers={"Authorization": "Bearer wrong"},
            json={"query": "ลาป่วย", "documents": ["a"]},
        )
        assert bad_key.status_code == 401

        res = await client.post(
            "/rerank",
            headers={"apikey": "rerank-secret"},
            json={
                "query": "ลาป่วย",
                "documents": ["ไม่เกี่ยวข้อง", "นโยบายการลาป่วย", "การลาพักร้อน"],
                "top_n": 2,
            },
        )
        assert res.status_code == 200
        results = res.json()["results"]
        assert results == [
            {"index": 1, "relevance_score": 0.94},
            {"index": 2, "relevance_score": 0.58},
        ]

        alias_res = await client.post(
            "/rerank",
            headers={"Authorization": "Bearer rerank-secret"},
            json={"query": "ลาป่วย", "texts": ["ไม่เกี่ยวข้อง", "นโยบายการลาป่วย"]},
        )
        assert alias_res.status_code == 200
        assert alias_res.json()["results"][0]["index"] == 1

        empty_res = await client.post(
            "/rerank",
            headers={"Authorization": "Bearer rerank-secret"},
            json={"query": "ลาป่วย", "documents": []},
        )
        assert empty_res.status_code == 200
        assert empty_res.json()["results"] == []

        bad_body = await client.post(
            "/rerank",
            headers={"Authorization": "Bearer rerank-secret"},
            json={"query": "ลาป่วย", "documents": ["a"], "top_n": 0},
        )
        assert bad_body.status_code == 400

        # End-to-end check using backend HTTPReranker against reranker_service ASGI app
        provider = HTTPReranker(
            client,
            Settings(
                reranker_provider="http",
                reranker_api_url="http://reranker.local/rerank",
                reranker_api_key="rerank-secret",
                reranker_model="BAAI/bge-reranker-v2-m3",
            ),
        )
        candidates = [
            RerankCandidate(id="c1", text="ไม่เกี่ยวข้อง", score=0.8),
            RerankCandidate(id="c2", text="นโยบายการลาป่วย", score=0.3),
        ]
        ranked = await provider.rerank("ลาป่วย", candidates, top_n=1)
        assert len(ranked) == 1
        assert ranked[0].id == "c2"
        assert ranked[0].score == 0.94
        assert (await provider.health_check())["status"] == "healthy"
