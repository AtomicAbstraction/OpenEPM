"""Literal search text shared by the two scope-authoring catalogues."""
import re

_INVALID_TEXT = r'(^\s|\s$|[\u0000-\u001f\u007f\uD800-\uDFFF])'
QUERY = {'type': 'string', 'minLength': 1, 'maxLength': 128,
         'not': {'pattern': _INVALID_TEXT}}


def compile_query(arguments, invalid):
    if 'query' not in arguments:
        return None
    value = arguments['query']
    if (not isinstance(value, str) or not 1 <= len(value) <= 128
            or re.search(_INVALID_TEXT, value)):
        raise ValueError(invalid)
    return value
