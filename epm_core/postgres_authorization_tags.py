"""Offer active dimensional security tags within an administrator's delegation."""
from __future__ import annotations

import hmac

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .application_authorization_actions import ACTION_SCOPE_KINDS
from .authorization_catalog_query import QUERY, compile_query
from .metadata_read_contract import read_contract, read_example
from .postgres_access import AccessDenied, PostgresAccessChecker, SECURITY_READ_AUTHORIZATION_STALE
from .postgres_authorization_config import configuration_state
from .postgres_connection import connect_postgres
from .postgres_jobs import _canonical_digest
from .postgres_numeric_catalog import obj


FUNCTION = 'security.application.authorization.tags.list'
INVALID = 'APPLICATION_AUTHORIZATION_TAGS_ARGUMENTS_INVALID'
STALE = 'APPLICATION_AUTHORIZATION_TAGS_SNAPSHOT_STALE'
# Only actions that can actually be assigned to a dimensional scope qualify.
_DIMENSION_DELEGATES = tuple('delegate.' + action for action, kinds in ACTION_SCOPE_KINDS.items()
                            if not action.startswith('delegate.') and 'dimension_tags' in kinds)
_TEXT = {'type': 'string', 'minLength': 1}
_IDENTIFIER = {**_TEXT, 'pattern': r'^[^\x00-\x1f\ud800-\udfff]+(?![\s\S])'}
_KEY = obj({'dimensionId': {**_IDENTIFIER, 'maxLength': 200}, 'tagId': {**_IDENTIFIER, 'maxLength': 20}})
_ARGUMENTS = obj({'limit': {'type': 'integer', 'minimum': 1, 'maximum': 100},
                  'query': QUERY,
                  'keys': {'type': 'array', 'minItems': 1, 'maxItems': 100, 'uniqueItems': True, 'items': _KEY},
                  'after': _KEY, 'expectedSnapshot': {'type': 'string', 'pattern': '^[0-9a-f]{64}$'}}, [])
_ARGUMENTS['oneOf'] = [
    {'required': ['keys', 'expectedSnapshot'],
     'not': {'anyOf': [{'required': [key]} for key in ('limit', 'query', 'after')]}},
    {'not': {'required': ['keys']},
     'dependentRequired': {'after': ['expectedSnapshot'], 'expectedSnapshot': ['after']}}]


def catalog_entry():
    item = obj({**_KEY['properties'], 'dimensionName': _TEXT, 'tagName': _TEXT})
    result = obj({'workspaceId': _TEXT, 'applicationId': _TEXT, 'tags': {
        'type': 'array', 'maxItems': 100, 'items': item}, 'snapshotToken': _TEXT,
        'nextAfter': {'oneOf': [_KEY, {'type': 'null'}]}})
    contract = read_contract(FUNCTION, _ARGUMENTS, result, owner='PostgresAuthorizationTags',
        examples=[read_example(FUNCTION, {'limit': 25}, name='Choose tags for a dimensional scope',
                               binding='Use the application in which you administer resource scopes.')],
        semantic_rules=[
            'Group-assigned administrators can discover tag choices from their current applicable delegation.',
            'Individual choices are descriptive. The reviewed assignment must fit one complete action and scope ceiling.',
            'keys with expectedSnapshot resolves up to 100 exact selected dimension/tag pairs in the same catalogue state. It excludes limit, query and after; unavailable identities are omitted and nextAfter is null.',
            'query is a literal case-insensitive substring of a dimension or tag name or ID, applied before pagination.',
            'after is an exclusive dimension/tag key lower bound. Restart from the first page when changing query. The snapshot identifies current catalogue state, independently of the query.',
            'Continue with nextAfter and snapshotToken. On a stale snapshot, restart the list.'])
    return {'mode': 'read', 'permission': 'admin', 'arguments': {
        'limit': 'optional 1-100', 'query': 'optional literal name or ID search',
        'keys': 'optional exact selection lookup with expectedSnapshot; no limit, query or after',
        'after': 'previous nextAfter', 'expectedSnapshot': 'previous snapshotToken'},
        'result': 'eligible scope-authoring tag choices within this application', 'previewRequired': False,
        'idempotencyRequired': False, 'workClass': 'short', **contract}


def compile_tags(program):
    if (not isinstance(program, dict) or set(program) != {'function', 'languageVersion', 'arguments'}
            or program['function'] != FUNCTION or type(program['languageVersion']) is not int
            or program['languageVersion'] != 2 or not isinstance(program['arguments'], dict)):
        raise ValueError(INVALID)
    args = program['arguments']
    keys = args.get('keys')
    lookup = 'keys' in args
    if lookup and (set(args) != {'keys', 'expectedSnapshot'} or not isinstance(keys, list)
                   or not 1 <= len(keys) <= 100):
        raise ValueError(INVALID)
    limit = len(keys) if lookup else args.get('limit', 50)
    if (not set(args) <= {'limit', 'query', 'after', 'expectedSnapshot', 'keys'} or
            (not lookup and ('after' in args) != ('expectedSnapshot' in args)) or
            type(limit) is not int or not 1 <= limit <= 100):
        raise ValueError(INVALID)
    after = args.get('after')
    references = keys if lookup else [after] if 'after' in args else []
    seen = set()
    for reference in references:
        if not isinstance(reference, dict) or set(reference) != {'dimensionId', 'tagId'}:
            raise ValueError(INVALID)
        for key, maximum in (('dimensionId', 200), ('tagId', 20)):
            value = reference[key]
            if (not isinstance(value, str) or not 1 <= len(value) <= maximum
                    or any(ord(char) < 32 or 0xd800 <= ord(char) <= 0xdfff for char in value)):
                raise ValueError(INVALID)
        pair = (reference['dimensionId'], reference['tagId'])
        if pair in seen:
            raise ValueError(INVALID)
        seen.add(pair)
    if 'expectedSnapshot' in args:
        token = args['expectedSnapshot']
        if not isinstance(token, str) or len(token) != 64 or any(c not in '0123456789abcdef' for c in token):
            raise ValueError(INVALID)
    return limit, after, args.get('expectedSnapshot'), compile_query(args, INVALID), keys


_TAGS = """
WITH ceilings AS MATERIALIZED (
    SELECT scope_kind,selector FROM epm.application_authorization_privilege
     WHERE workspace_id=%(workspace)s AND application_id=%(app)s AND issuer=%(issuer)s
       AND group_id=ANY(%(groups)s::text[]) AND action=ANY(%(delegates)s::text[])
), unrestricted AS (
    SELECT %(staging)s::boolean OR EXISTS (
        SELECT 1 FROM ceilings WHERE scope_kind='entire_application') AS allowed
), eligible_pairs AS (
    SELECT DISTINCT axis.key AS dimension_id,tag.value AS tag_id
      FROM ceilings c CROSS JOIN LATERAL jsonb_each(c.selector) axis
      CROSS JOIN LATERAL jsonb_array_elements_text(axis.value) tag
     WHERE c.scope_kind='dimension_tags'
)
SELECT t.dimension_id AS "dimensionId",d.name AS "dimensionName",
       t.tag_id AS "tagId",t.display_name AS "tagName"
  FROM epm.security_tag t JOIN epm.dimension d USING(workspace_id,application_id,dimension_id)
 WHERE t.workspace_id=%(workspace)s AND t.application_id=%(app)s
   AND t.status='Active' AND d.status='Active'
   AND ((SELECT allowed FROM unrestricted) OR (t.dimension_id,t.tag_id) IN
        (SELECT dimension_id,tag_id FROM eligible_pairs))
   AND (%(keys)s::jsonb IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_to_recordset(%(keys)s::jsonb) AS selected("dimensionId" text,"tagId" text)
        WHERE selected."dimensionId"=t.dimension_id AND selected."tagId"=t.tag_id))
   AND (%(query)s::text IS NULL OR position(lower(%(query)s) in lower(t.dimension_id))>0
        OR position(lower(%(query)s) in lower(d.name))>0
        OR position(lower(%(query)s) in lower(t.tag_id))>0
        OR position(lower(%(query)s) in lower(t.display_name))>0)
   AND (%(axis)s::text IS NULL OR
        (t.dimension_id COLLATE "C",t.tag_id COLLATE "C") > (%(axis)s::text COLLATE "C",%(tag)s::text COLLATE "C"))
 ORDER BY t.dimension_id COLLATE "C",t.tag_id COLLATE "C" LIMIT %(page_size)s
"""


def read_tags(dsn, scope, actor, program):
    limit, after, expected, query, keys = compile_tags(program)
    params = {'workspace': scope.workspace_id, 'app': scope.application_id, 'issuer': actor.issuer}
    with connect_postgres(dsn, row_factory=dict_row) as db:
        with PostgresAccessChecker.application_security_read(db, actor, scope, function=FUNCTION) as decision:
            state = configuration_state(db, params)
            if state['authorization_model'] != decision.authorization_model:
                raise ValueError(SECURITY_READ_AUTHORIZATION_STALE)
            staging = decision.authorization_model == 'legacy'
            if staging and not decision.workspace_administrator:
                raise AccessDenied('WORKSPACE_ADMIN_REQUIRED')
            snapshot = _canonical_digest([FUNCTION, params, actor.subject_id, list(decision.groups), state])
            if expected is not None and not hmac.compare_digest(expected, snapshot):
                raise ValueError(STALE)
            rows = db.execute(_TAGS, {**params, 'staging': staging, 'groups': list(decision.groups),
                'delegates': list(_DIMENSION_DELEGATES), 'page_size': limit + 1, 'query': query,
                'keys': Jsonb(keys) if keys is not None else None,
                'axis': after['dimensionId'] if after else None, 'tag': after['tagId'] if after else None}).fetchall()
            if configuration_state(db, params) != state:
                raise ValueError(SECURITY_READ_AUTHORIZATION_STALE)
    tags = rows[:limit]
    next_after = {k: tags[-1][k] for k in ('dimensionId', 'tagId')} if len(rows) > limit else None
    return {'languageVersion': 2, 'function': FUNCTION, 'result': {
        'workspaceId': scope.workspace_id, 'applicationId': scope.application_id,
        'tags': tags, 'snapshotToken': snapshot, 'nextAfter': next_after}}
