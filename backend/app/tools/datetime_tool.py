"""Demo read-only tool and template for writing custom check tools.

How to add your own custom check tool:
1. Create a new module in `backend/app/tools/` (e.g. `check_order.py`).
2. Define a Pydantic `BaseModel` for arguments and subclass `BaseTool`.
3. Implement `async def execute(self, args, ctx: ToolContext) -> Any` using
   `ctx.http_client` for external API calls or `ctx.db_session` for DB lookups.
4. Register an instance inside `create_default_registry()` in `registry.py`.

Example:
    class CheckOrderStatusArgs(BaseModel):
        order_id: str = Field(description="Order ID to check")

    class CheckOrderStatusTool(BaseTool):
        name = "check_order_status"
        description = "Check real-time order status from internal backend API."
        args_schema = CheckOrderStatusArgs

        async def execute(self, args: CheckOrderStatusArgs, ctx: ToolContext) -> dict[str, Any]:
            assert ctx.http_client is not None
            resp = await ctx.http_client.get(f"https://internal-api/orders/{args.order_id}")
            resp.raise_for_status()
            return resp.json()
"""

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, Field

from app.tools.base import BaseTool, ToolContext


class GetCurrentDateTimeArgs(BaseModel):
    """Input schema for checking the current date and time."""

    timezone: str = Field(
        default="Asia/Bangkok",
        description="IANA timezone name, e.g. Asia/Bangkok or UTC",
    )


class GetCurrentDateTimeTool(BaseTool):
    """Return current date, time, weekday, and Thai Buddhist year (B.E.)."""

    name = "get_current_datetime"
    description = (
        "Check the current date, time, day of week, and Thai Buddhist year (B.E.) "
        "for a given IANA timezone (default Asia/Bangkok). Use when the user asks "
        "what date/time it is now or needs to compare dates/deadlines against today."
    )
    args_schema = GetCurrentDateTimeArgs

    async def execute(self, args: GetCurrentDateTimeArgs, ctx: ToolContext) -> dict[str, Any]:
        """Compute current date and time for the requested timezone."""
        _ = ctx
        tz_name = args.timezone.strip() or "Asia/Bangkok"
        try:
            tz = ZoneInfo(tz_name)
        except ZoneInfoNotFoundError as exc:
            raise ValueError(f"Unknown timezone: {tz_name}") from exc

        now = datetime.now(tz)
        return {
            "timezone": tz_name,
            "iso_datetime": now.isoformat(),
            "date": now.strftime("%Y-%m-%d"),
            "time": now.strftime("%H:%M:%S"),
            "weekday": now.strftime("%A"),
            "buddhist_year": now.year + 543,
        }
