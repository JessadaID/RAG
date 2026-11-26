"""Shared test helpers and in-memory Redis fake for unit tests."""

from fnmatch import fnmatch
from typing import Any


class FakeRedis:
    """Minimal async Redis fake supporting get, set, incr, delete, scan_iter, and info."""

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
