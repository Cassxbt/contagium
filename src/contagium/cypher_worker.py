"""Run one read-only Cypher statement from stdin and print its rows as JSON.

The MCP server runs each statement in this separate process so it can kill a runaway query
outright; Relate's own statement timeout is checked between operators and can overshoot.
"""

from __future__ import annotations

import datetime
import json
import math
import sys

import relate

from contagium import STORE

MAX_ROWS = 200
MAX_BYTES = 1_000_000


def plain(value):
    """Rows as JSON: graph elements as their labels or type, ids and properties, at any depth."""
    if isinstance(value, dict):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [plain(item) for item in value]
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, datetime.date | datetime.time | datetime.timedelta):
        return str(value)
    if hasattr(value, "to_dict"):
        record = value.to_dict()
        if "nodes" in record:
            return {
                "path": {
                    "nodes": plain(record["nodes"]),
                    "relationships": plain(record["relationships"]),
                }
            }
        if "labels" in record:
            return {
                "id": record["id"],
                "labels": record["labels"],
                "properties": plain(record["properties"]),
            }
        return {
            "id": record["id"],
            "type": record["type"],
            "start": record["start_node"],
            "end": record["end_node"],
            "properties": plain(record["properties"]),
        }
    if isinstance(value, int | float | str | bool) or value is None:
        return value
    return str(value)


def main() -> None:
    request = json.load(sys.stdin)
    db = relate.connect(str(STORE), read_only=True)
    db.statement_timeout = request["seconds"]
    try:
        rows = db.execute(request["query"], request.get("params") or {}).fetchmany(MAX_ROWS + 1)
        result = {
            "rows": [plain(row) for row in rows[:MAX_ROWS]],
            "truncated": len(rows) > MAX_ROWS,
        }
    except relate.Error as error:
        result = {"error": str(error)}
    finally:
        db.close()
    out = json.dumps(result)
    if len(out) > MAX_BYTES:
        out = json.dumps({"error": "result is over 1 MB; aggregate or return fewer columns"})
    sys.stdout.write(out)


if __name__ == "__main__":
    main()
