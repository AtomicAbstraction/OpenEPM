"""Fixed, bounded locations for CSV refusals; never include supplied cell values.

Locations refer to logical data records in the submitted chunk, excluding its
header. They do not establish rollback, authority, replay or retry permission.
"""
from __future__ import annotations
import re

FORMAT = 'openepm-source-csv-diagnostics-v1'
FUNCTION = 'facts.source.csv.append'
_FIELDS = {
    'SOURCE_CSV_ROW_INVALID': {None, 'value'},
    'SOURCE_CSV_LITERAL_INVALID': {'literalType'},
    'SOURCE_CSV_INVALID': {None, 'value'},
    'SOURCE_ROW_INVALID': {None, 'sourceRef', 'value'},
    'SOURCE_DETAIL_ROW_INVALID': {'value'},
    'SOURCE_DUPLICATE_COORDINATE': {None},
    'SOURCE_AMOUNT_INVALID': {'value'},
    'SOURCE_COORDINATE_MEMBER_UNAVAILABLE': set(),
}
CODES = frozenset(_FIELDS)
_AXIS = re.compile(r'axis\.[^\x00-\x1f\x7f]{1,200}\Z')
_RECOVERY = {
    'SOURCE_CSV_ROW_INVALID': 'Match the CSV header and use a valid supporting-detail item array.',
    'SOURCE_CSV_LITERAL_INVALID': 'Use AmountLiteral, TextLiteral or LineDetailLiteral.',
    'SOURCE_CSV_INVALID': 'Correct the CSV quoting or supporting-detail JSON syntax.',
    'SOURCE_ROW_INVALID': 'Correct this source row or reference.',
    'SOURCE_DETAIL_ROW_INVALID': 'Use valid supporting-detail descriptions and exact decimal amounts.',
    'SOURCE_DUPLICATE_COORDINATE': 'This coordinate appears more than once. Change or remove the repeated row.',
    'SOURCE_AMOUNT_INVALID': 'Enter a finite exact decimal with at most 20 integer digits and 8 decimal places.',
    'SOURCE_COORDINATE_MEMBER_UNAVAILABLE': 'Choose an active member of this application.',
}


def diagnostic(code: str, chunk_index: int, row_index: int, field: str | None = None) -> dict:
    if (type(code) is not str or code not in CODES
            or type(chunk_index) is not int or not 0 <= chunk_index < 1000
            or type(row_index) is not int or not 1 <= row_index <= 500
            or (code == 'SOURCE_COORDINATE_MEMBER_UNAVAILABLE'
                and (type(field) is not str or _AXIS.fullmatch(field) is None))
            or (code != 'SOURCE_COORDINATE_MEMBER_UNAVAILABLE'
                and (field is not None and type(field) is not str
                     or field not in _FIELDS[code]))):
        raise ValueError('SOURCE_CSV_DIAGNOSTIC_INVALID')
    result = {'format': FORMAT, 'function': FUNCTION, 'code': code,
              'chunkIndex': chunk_index, 'rowIndex': row_index}
    if field is not None:
        result['field'] = field
    return result


def validate_diagnostic(value: object) -> dict:
    if type(value) is not dict:
        raise ValueError('SOURCE_CSV_DIAGNOSTIC_INVALID')
    expected = diagnostic(value.get('code'), value.get('chunkIndex'),
                          value.get('rowIndex'), value.get('field'))
    if value != expected:
        raise ValueError('SOURCE_CSV_DIAGNOSTIC_INVALID')
    return expected


def message(value: object) -> str:
    checked = validate_diagnostic(value)
    field = checked.get('field')
    label = f", {field}" if field else ''
    recovery = _RECOVERY[checked['code']]
    if checked['code'] == 'SOURCE_ROW_INVALID' and field == 'value':
        recovery = 'Use text of at most 32768 characters without NUL.'
    return f"CSV record {checked['rowIndex']} in chunk {checked['chunkIndex'] + 1}{label}: {recovery}"


class SourceCsvInputError(ValueError):
    def __init__(self, code: str, chunk_index: int, row_index: int, field: str | None = None):
        self.diagnostics = diagnostic(code, chunk_index, row_index, field)
        self.code = code
        super().__init__(code)


def attribute_input(error: ValueError, chunk_index: int, row_index: int,
                    field: str | None = None, *, csv_source: bool = True) -> ValueError:
    # Do not transform subclasses such as AccessDenied, or invent a location
    # for malformed chunk indexes and records outside the bounded input.
    if (csv_source and type(error) is ValueError and str(error) in CODES
            and type(chunk_index) is int and 0 <= chunk_index < 1000
            and type(row_index) is int and 1 <= row_index <= 500):
        return SourceCsvInputError(str(error), chunk_index, row_index, field)
    return error
