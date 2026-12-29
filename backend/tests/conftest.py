"""Shared test helpers and in-memory Redis fake for unit tests."""

from fnmatch import fnmatch
from typing import Any

import pytest


@pytest.fixture(autouse=True)
def _isolate_auth_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep unit tests isolated from .env JWT_SECRET_KEY / ADMIN_API_KEY settings."""
    monkeypatch.setenv("JWT_SECRET_KEY", "")
    monkeypatch.setenv("ADMIN_API_KEY", "")


class FakeRedis:
    """Minimal async Redis fake supporting get, set, incr, expire, delete, scan_iter, and info."""

    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def set(self, key: str, value: str, ex: int | None = None) -> bool:
        _ = ex
        self.store[key] = str(value)
        return True

    async def incr(self, key: str) -> int:
        current = int(self.store.get(key, "0")) + 1
        self.store[key] = str(current)
        return current

    async def expire(self, key: str, seconds: int) -> bool:
        _ = (key, seconds)
        return True

    async def delete(self, *keys: str) -> int:
        deleted = 0
        for key in keys:
            if key in self.store:
                del self.store[key]
                deleted += 1
        return deleted

    async def scan_iter(self, match: str = "*", count: int = 100):
        _ = count
        for key in list(self.store.keys()):
            if fnmatch(key, match):
                yield key

    async def info(self, section: str = "memory") -> dict[str, Any]:
        _ = section
        return {"used_memory_human": "1.2M"}

    async def ping(self) -> bool:
        return True

    async def zcard(self, key: str) -> int:
        _ = key
        return 0
