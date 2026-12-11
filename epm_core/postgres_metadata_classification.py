"""Bounded target discovery for the existing application-wide classifier.

This directory exposes only active identities, names and classification tags.
It is deliberately separate from policy-filtered model and business reads.
"""
from __future__ import annotations

from dataclasses import asdict
from functools import lru_cache

from jsonschema import Draft202012Validator
from psycopg import sql
from psycopg.rows import dict_row

from .metadata_read_contract import read_contract, read_example
from .metadata_read_context import metadata_read_context
from .postgres_access import PostgresAccessChecker, SECURITY_READ_AUTHORIZATION_STALE
from .postgres_connection import connect_postgres
from .postgres_dimensional_scope import (
    metadata_page_token, validate_metadata_page_token, resolve_effective_dimensional_scope)
from .postgres_jobs import _canonical_digest
from .postgres_numeric_catalog import obj, program_schema
from .postgres_processing_limits import configure_statement_timeout

FUNCTION = 'metadata.classification.list'
INVALID = 'METADATA_CLASSIFICATION_ARGUMENTS_INVALID'
STALE = 'METADATA_CLASSIFICATION_SNAPSHOT_STALE'
_ID = {'type': 'string', 'minLength': 1, 'maxLength': 200,
       'not': {'pattern': r'(^\s|\s$|[\u0000-\u001f\u007f\uD800-\uDFFF])'}}
_REV = {'type': 'integer', 'minimum': 0}
_TOKEN = {'type': 'string', 'pattern': r'^[0-9]{1,12}\.[0-9a-f]{64}$'}
_ARGS = obj({
    'targetKind': {'enum': ['Dimension', 'Member']}, 'dimensionId': _ID,
    'query': {**_ID, 'maxLength': 128}, 'untaggedOnly': {'type': 'boolean'},
    'limit': {'type': 'integer', 'minimum': 1, 'maximum': 100},
    'afterId': _ID, 'expectedMetadataRevision': _REV, 'expectedPageToken': _TOKEN,
}, ['targetKind'])
_ARGS['allOf'] = [
    {'if': {'properties': {'targetKind': {'const': 'Member'}}},
     'then': {'required': ['dimensionId']}, 'else': {'not': {'required': ['dimensionId']}}},
]
_ARGS['dependentRequired'] = {
    key: [other for other in ('afterId', 'expectedMetadataRevision', 'expectedPageToken') if other != key]
    for key in ('afterId', 'expectedMetadataRevision', 'expectedPageToken')
}


def catalog_entry():
    tags = {'type': 'array', 'items': {'type': 'string'}}
    row = obj({'dimensionId': _ID, 'targetId': _ID, 'name': {'type': 'string'},
               'readTags': tags, 'writeTags': tags})
    result = obj({'workspaceId': {'type': 'string'}, 'applicationId': {'type': 'string'},
        'targetKind': _ARGS['properties']['targetKind'],
        'dimensionId': {'anyOf': [_ID, {'type': 'null'}]},
        'dimensionName': {'type': ['string', 'null']},
        'rows': {'type': 'array', 'maxItems': 100, 'items': row},
        'metadataRevision': _REV, 'securityRevision': _REV,
        'readContext': {'type': 'string', 'pattern': '^[0-9a-f]{64}$'},
        'hasMore': {'type': 'boolean'},
        'nextAfterId': {'anyOf': [_ID, {'type': 'null'}]},
        'nextPageToken': {'anyOf': [_TOKEN, {'type': 'null'}]}})
    contract = read_contract(FUNCTION, _ARGS, result, owner='PostgresMetadataClassification',
        examples=[read_example(FUNCTION, {'targetKind': 'Dimension', 'limit': 50},
                    name='Find dimensions for access classification',
                    binding='Use returned dimension IDs with existing tag-catalogue and classification operations.'),
                  read_example(FUNCTION, {'targetKind': 'Member', 'dimensionId': 'Entity',
                                           'untaggedOnly': True, 'limit': 50},
                    name='Find members without read tags',
                    binding='Use a dimensionId returned by the classifier dimension page.')],
        semantic_rules=[
            'Requires metadata.classify in group-assigned applications, or Administrator in legacy applications. It does not grant metadata browsing or business-data access.',
            'Only active dimensions and active members of active dimensions are listed. Untagged objects are discoverable for their first classification.',
            'Rows contain only identity, name and current read/write tags; no descriptions, attributes, hierarchy, facts or effective-user-access report is exposed.',
            'query is a literal case-insensitive substring of the name or stable ID. untaggedOnly selects objects with no read tags.',
            'Continue with nextAfterId, metadataRevision and nextPageToken using the same target, query, filter and limit. The cursor binds the application, actor, current authority and state, and expires after fifteen minutes.',
            'Every page rechecks current classifier authority and application state before returning. After stale state or access, restart from the first page.',
            'readContext uses the same current-authority and metadata-state binding as the application catalogue metadataReadContext. Equality identifies a catalogue catching up to an already authorized page; it is not a grant, continuation token or permission to skip a current server check.'])
    return {'mode': 'read', 'permission': 'admin', 'previewRequired': False,
            'idempotencyRequired': False, 'workClass': 'short',
            'arguments': list(_ARGS['properties']),
            'result': 'bounded active classification targets and exact tags', **contract}


@lru_cache(maxsize=1)
def _validator():
    return Draft202012Validator(program_schema(FUNCTION, _ARGS))


def compile_program(program):
    if not _validator().is_valid(program) or type(program['languageVersion']) is not int:
        raise ValueError(INVALID)
    args = program['arguments']
    if (type(args.get('limit', 50)) is not int or
            ('expectedMetadataRevision' in args and type(args['expectedMetadataRevision']) is not int)):
        raise ValueError(INVALID)
    return args


def _state(db, scope):
    # Read only ordinary runtime-owned application state. Security-audit and
    # directory-report tables belong to the separate security service role.
    row = db.execute('''SELECT a.authorization_model,a.created_at::text,
        s.metadata_revision,s.security_revision,s.policy_revision,s.schema_epoch
        FROM epm.application a JOIN epm.application_state s USING(workspace_id,application_id)
        WHERE a.workspace_id=%s AND a.application_id=%s''',
        (scope.workspace_id, scope.application_id)).fetchone()
    if row is None:
        raise ValueError('APPLICATION_UNAVAILABLE')
    return dict(row)


def read_targets(dsn, scope, actor, program, *, secret):
    args = compile_program(program)
    if not isinstance(secret, bytes) or len(secret) < 32:
        raise ValueError('METADATA_DIRECTORY_CURSOR_UNAVAILABLE')
    kind, limit = args['targetKind'], args.get('limit', 50)
    dimension = args.get('dimensionId')
    query, untagged = args.get('query'), args.get('untaggedOnly', False)
    with connect_postgres(dsn, row_factory=dict_row) as db:
        with PostgresAccessChecker.application_security_read(db, actor, scope, function=FUNCTION) as access:
            configure_statement_timeout(db, 5000)
            state = _state(db, scope)
            if state['authorization_model'] != access.authorization_model:
                raise ValueError(SECURITY_READ_AUTHORIZATION_STALE)
            authority = resolve_effective_dimensional_scope(db, actor, scope, access=access)
            context = [FUNCTION, scope.workspace_id, scope.application_id,
                       actor.issuer, actor.subject_id, asdict(access), authority.scope_digest, state,
                       kind, dimension, query, untagged, limit]
            binding = _canonical_digest(context)
            if 'afterId' in args:
                if args['expectedMetadataRevision'] != state['metadata_revision']:
                    raise ValueError(STALE)
                validate_metadata_page_token(secret, binding, args['afterId'], args['expectedPageToken'])
            key = 'dimension_id' if kind == 'Dimension' else 'member_id'
            table = 'dimension' if kind == 'Dimension' else 'member'
            dimension_name = None
            predicate = sql.SQL('')
            values = [scope.workspace_id, scope.application_id]
            if kind == 'Member':
                current_dimension = db.execute('''SELECT name FROM epm.dimension
                    WHERE workspace_id=%s AND application_id=%s AND dimension_id=%s AND status='Active' ''',
                    (scope.workspace_id, scope.application_id, dimension)).fetchone()
                if current_dimension is None:
                    raise ValueError('DIMENSION_UNAVAILABLE')
                dimension_name = current_dimension['name']
                predicate = sql.SQL('''AND m.dimension_id=%s AND EXISTS (
                    SELECT 1 FROM epm.dimension d WHERE d.workspace_id=m.workspace_id
                        AND d.application_id=m.application_id AND d.dimension_id=m.dimension_id
                        AND d.status='Active')''')
                values.append(dimension)
            rows = db.execute(sql.SQL('''SELECT m.dimension_id AS "dimensionId",
                {key} AS "targetId",m.name,m.read_security_tags AS "readTags",
                m.write_security_tags AS "writeTags" FROM {table} m
                WHERE m.workspace_id=%s AND m.application_id=%s AND m.status='Active' {predicate}
                  AND (%s::text IS NULL OR {key} COLLATE "C">%s::text COLLATE "C")
                  AND (%s::text IS NULL OR position(lower(%s) in lower(m.name))>0
                       OR position(lower(%s) in lower({key}))>0)
                  AND (NOT %s OR cardinality(m.read_security_tags)=0)
                ORDER BY {key} COLLATE "C" LIMIT %s''').format(
                    key=sql.Identifier('m', key), table=sql.Identifier('epm', table), predicate=predicate),
                (*values, args.get('afterId'), args.get('afterId'), query, query, query, untagged, limit + 1)).fetchall()
            if _state(db, scope) != state:
                raise ValueError(STALE)
            page = [dict(row) for row in rows[:limit]]
            more = len(rows) > limit
            after = page[-1]['targetId'] if more else None
            result = {'workspaceId': scope.workspace_id, 'applicationId': scope.application_id,
                'targetKind': kind, 'rows': page, 'metadataRevision': state['metadata_revision'],
                'dimensionId': dimension, 'dimensionName': dimension_name,
                'securityRevision': state['security_revision'], 'hasMore': more,
                'readContext': metadata_read_context(secret, scope, actor, authority,
                    revision=state['metadata_revision'], schema_epoch=state['schema_epoch']),
                'nextAfterId': after, 'nextPageToken': metadata_page_token(secret, binding, after) if more else None}
    return result
