"""Complete metadata rows within the fixed worker response budget."""
from __future__ import annotations

import json

from .postgres_execution_policy import MAX_RESPONSE_BYTES


# The protocol reserve covers worker/result framing. Owners with larger scope
# descriptors or signed cursors also subtract their actual response framing.
MAX_METADATA_ROW_BYTES = MAX_RESPONSE_BYTES - 64 * 1024
# A full metadata record can contain 200 long text values. Keep database fetches
# bounded independently of the requested public page size.
METADATA_FETCH_ROWS = 4


class MetadataPageBudget:
    def __init__(self, row_error: str, *, framing_bytes: int = 0):
        if type(framing_bytes) is not int or framing_bytes < 0:
            raise ValueError('METADATA_PAGE_FRAMING_INVALID')
        self.maximum_bytes = MAX_METADATA_ROW_BYTES - framing_bytes
        self.row_error = row_error
        self.encoded_bytes = 0
        self.count = 0

    def include(self, row: dict) -> bool:
        size = len(json.dumps(row, ensure_ascii=False, separators=(',', ':'),
                              allow_nan=False).encode('utf-8'))
        total = self.encoded_bytes + size + bool(self.count)
        if total > self.maximum_bytes:
            if not self.count:
                raise ValueError(self.row_error)
            return False
        self.encoded_bytes = total
        self.count += 1
        return True
