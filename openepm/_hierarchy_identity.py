"""Named hierarchy identity vocabulary shared by constructors and fixed validation.

The fixed core always validates again. Identity is never trimmed, case-folded
or Unicode-normalized; these are existing persisted object keys.
"""


def hierarchy_identifier(value: object, *, error: str = "HIERARCHY_ID_INVALID") -> str:
    if (not isinstance(value, str) or not 1 <= len(value) <= 200
            or value != value.strip() or any(ord(c) < 32 for c in value)):
        raise ValueError(error)
    return value


def hierarchy_identifier_schema() -> dict:
    return {'type': 'string', 'minLength': 1, 'maxLength': 200,
        'description': 'Use a nonempty value without leading or trailing whitespace or control characters.'}
