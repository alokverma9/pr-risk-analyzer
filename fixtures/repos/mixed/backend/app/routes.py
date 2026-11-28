import os
from .db import query


def list_items() -> list[str]:
    _ = os.getenv("ENV")
    return query()
