"""Bounded attribution of rejected rule inputs, without echoing input values.

Only a declared key already present in the caller's bindings is attributed.
Authorization, changing context and execution-outcome failures retain their
original handling. Structural program diagnostics remain a separate contract.
"""
from __future__ import annotations

import re

FORMAT = 'openepm-rule-input-diagnostics-v1'
FUNCTION = 'application.rule.run'
_PARAMETER = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,199}\Z')
_RECOVERY = {
    'APPLICATION_RULE_PARAMETER_BINDING_INVALID':
        'Enter a value matching this parameter\'s declared type.',
    'DEFINITION_NOT_ACTIVE':
        'The member list is inactive. Choose an active member list.',
    'MEMBER_LIST_NOT_FOUND':
        'The member list is unavailable. Choose an available member list.',
    'APPLICATION_RULE_MEMBER_LIST_NOT_PUBLISHED':
        'Choose an active member list.',
    'APPLICATION_RULE_MEMBER_LIST_DIMENSION_MISMATCH':
        'Choose a member list in this parameter\'s dimension.',
    'MEMBER_LIST_PARAMETERS_INVALID':
        'Correct the inputs for this member list.',
    'MEMBER_LIST_PARAMETER_UNDECLARED':
        'Remove inputs not declared by this member list.',
    'MEMBER_LIST_PARAMETER_REQUIRED':
        'Provide the required inputs for this member list.',
    'MEMBER_LIST_PARAMETER_MEMBER_INVALID':
        'Choose an available member for this member list\'s input.',
    'MEMBER_LIST_PARAMETER_VALUE_INVALID':
        'Correct the input values for this member list.',
}
CODES = frozenset(_RECOVERY)


def diagnostic(code: str, parameter: str) -> dict:
    if (type(code) is not str or code not in CODES
            or type(parameter) is not str or _PARAMETER.fullmatch(parameter) is None):
        raise ValueError('RULE_INPUT_DIAGNOSTIC_INVALID')
    return {'format': FORMAT, 'function': FUNCTION, 'code': code, 'parameter': parameter}


def validate_diagnostic(value: object) -> dict:
    if type(value) is not dict:
        raise ValueError('RULE_INPUT_DIAGNOSTIC_INVALID')
    expected = diagnostic(value.get('code'), value.get('parameter'))
    if value != expected:
        raise ValueError('RULE_INPUT_DIAGNOSTIC_INVALID')
    return expected


def message(value: object) -> str:
    checked = validate_diagnostic(value)
    return f"{checked['parameter']}: {_RECOVERY[checked['code']]}"


class RuleInputError(ValueError):
    def __init__(self, code: str, parameter: str):
        self.diagnostics = diagnostic(code, parameter)
        self.code = code
        super().__init__(code)


def attribute_input(error: ValueError, parameter: str, supplied: object) -> ValueError:
    # AccessDenied is also a ValueError. Never transform it, even if its text
    # happens to equal a recognized input failure.
    if (type(error) is ValueError and str(error) in CODES
            and type(supplied) is dict and parameter in supplied):
        return RuleInputError(str(error), parameter)
    return error
