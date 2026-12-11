"""Equality binding for separately authorized catalogue and metadata reads.

This opaque response context is not a grant or a reusable read capability.
Callers still execute the native current-authority and revision fences.
"""
from hashlib import sha256
import hmac
import json


def metadata_read_context(secret, scope, identity, authority, *, revision, schema_epoch):
    access = authority.access
    payload = ['openepm-metadata-read-context-v1', scope.workspace_id,
        scope.application_id, identity.issuer, identity.subject_id,
        schema_epoch, revision, authority.scope_digest, access.role,
        access.workspace_administrator, access.authorization_model,
        sorted(access.groups), sorted(access.actions), sorted(access.roles)]
    return hmac.new(secret, json.dumps(payload, ensure_ascii=True,
        separators=(',', ':'), allow_nan=False).encode('ascii'), sha256).hexdigest()


def metadata_view_context(secret, scope, identity, authority, *, schema_epoch):
    """Own presentation preferences, never records, drafts, reads or effects.

    Ordinary metadata edits advance the read scope digest. Preferences instead
    follow the same native permission projection without that data revision.
    Current directory membership and effective privilege bindings remain part
    of ownership even when application revision numbers have not changed.
    """
    access = authority.access
    payload = ['openepm-metadata-view-context-v1', scope.workspace_id,
        scope.application_id, identity.issuer, identity.subject_id, schema_epoch,
        access.role, access.workspace_administrator, access.authorization_model,
        sorted(access.groups), sorted(access.actions), sorted(access.roles),
        authority.policy_state_token, authority.policy_digest,
        authority.read_assignments, authority.write_assignments,
        authority.privileges.digest_input() if authority.privileges is not None else None]
    return hmac.new(secret, json.dumps(payload, ensure_ascii=True, sort_keys=True,
        separators=(',', ':'), allow_nan=False).encode('ascii'), sha256).hexdigest()
