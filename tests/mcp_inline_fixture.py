"""In-process core/schema tests retain their explicitly mocked JWKS provider.

These tests do not qualify process isolation. The separate real-process tests
and signed packaged HTTP qualification exercise the production boundary.
"""
import importlib
from types import SimpleNamespace
import uuid


def dispatch(module, name, arguments, headers, deadline):
    from pydantic_core import to_jsonable_python
    from epm_core.postgres_mcp_execution import (
        WEB_MODULE, _execute, current_verified_principal)
    if module == WEB_MODULE:
        principal=current_verified_principal()
        if principal is None:
            raise AssertionError('Verified web principal missing from fixture')
        # Keep the web worker's JSON boundary, including datetime conversion.
        return to_jsonable_python(_execute(importlib.import_module(module), {
            'id':uuid.uuid4().hex,'kind':'tool','tool':name,
            'arguments':arguments,'headers':headers,'deadline':deadline,
            'verifiedPrincipal':principal.serialized()}))
    target = getattr(importlib.import_module(module), name)
    assert getattr(target, '_epm_fixed_tool', False)
    return target(**arguments, ctx=SimpleNamespace(headers=headers))


def dispatch_control(module, operation, arguments, deadline):
    from epm_core.postgres_mcp_execution import execute_control
    return execute_control(importlib.import_module(module), operation, arguments)
