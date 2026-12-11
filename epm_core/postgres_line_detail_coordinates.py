"""Compact, snapshot-pinned coordinate browsing for supporting detail."""
from __future__ import annotations

from .persistence_contract import ApplicationScope
from .postgres_access import VerifiedIdentity
from .postgres_cube_query import MAX_CURSOR_CHARACTERS, PostgresCubeQuery, cube_member_filter_schema


FUNCTION = 'facts.line-detail.list'
MAX_PAGE_SIZE = 50


def list_program_contract() -> dict:
    from .metadata_read_contract import obj, read_contract, read_example

    revision = {'type': 'integer', 'minimum': 0}
    cursor = {'type': 'string', 'minLength': 1, 'maxLength': MAX_CURSOR_CHARACTERS}
    nullable_cursor = {**cursor, 'type': ['string', 'null']}
    arguments = obj({
        'members': cube_member_filter_schema(),
        'limit': {'type': 'integer', 'minimum': 1, 'maximum': MAX_PAGE_SIZE,
                  'default': MAX_PAGE_SIZE},
        'cursor': nullable_cursor,
        'snapshotRevision': {**revision, 'type': ['integer', 'null']},
    }, [])
    arguments['if'] = {'required': ['cursor'], 'properties': {'cursor': {'type': 'string'}}}
    arguments['then'] = {'properties': {'members': {'type': 'null'}, 'snapshotRevision': {'type': 'null'}}}
    row = obj({
        'seriesKey': {'type': 'string', 'pattern': r'^[0-9a-f]{64}(?![\s\S])'},
        'members': {'type': 'object', 'minProperties': 1,
                    'additionalProperties': {'type': 'string'}},
        'amount': {'type': 'string', 'pattern': r'^-?[0-9]{1,20}\.[0-9]{8}(?![\s\S])'},
        'detailCount': {'type': ['integer', 'null'], 'minimum': 0, 'maximum': 500},
    })
    result = obj({
        'rows': {'type': 'array', 'maxItems': MAX_PAGE_SIZE, 'items': row},
        'nextCursor': nullable_cursor, 'hasMore': {'type': 'boolean'},
        'snapshotRevision': revision, 'metadataRevision': revision, 'securityRevision': revision,
        'source': {'enum': ['postgres_current', 'postgres_event_history']},
    })
    result['if'] = {'properties': {'hasMore': {'const': True}}}
    result['then'] = {'properties': {'nextCursor': cursor, 'rows': {'minItems': 1}}}
    result['else'] = {'properties': {'nextCursor': {'type': 'null'}}}
    return read_contract(FUNCTION, arguments, result,
        owner='PostgresLineDetailCoordinates.page', examples=[
            read_example(FUNCTION, {'limit': 10}, name='Browse numeric coordinates and supporting-detail counts',
                binding='Choose the authorized application. Omit members for a bounded page of visible numeric cells.'),
            read_example(FUNCTION, {'cursor': 'example-cursor', 'limit': 10}, name='Continue the coordinate list',
                binding='Copy nextCursor from this operation in the same application and verified identity, retaining the original limit.'),
        ], semantic_rules=[
            'Each row is a present numeric cell at the pinned committed revision, including numeric zero. Text and missing cells do not consume page slots.',
            'amount is the exact stored numeric amount. detailCount is null when no supporting detail is present and zero for a present empty breakdown. No detail descriptions or line amounts are transferred.',
            'The numeric amount, detail total and change identity must agree at the same snapshot. A mismatch refuses the entire response.',
            'This browse read retains the existing export-plus-read duty in group-assigned applications. Current facts.read assignments bound every row before pagination; current authority is rechecked before returning the composed page.',
            'A continuation belongs only to this operation. Restart after stale metadata, security or authority; do not use a raw or export cursor.',
            'Opening a coordinate uses a fresh current read. List results are not a write-concurrency token or a transfer artifact.',
        ])


class PostgresLineDetailCoordinates:
    def __init__(self, dsn: str, *, identity: VerifiedIdentity, cursor_secret: bytes):
        self.cube = PostgresCubeQuery(dsn, identity=identity, cursor_secret=cursor_secret)

    def read(self, scope: ApplicationScope, program: dict) -> dict:
        if (not isinstance(program, dict)
                or set(program) != {'languageVersion', 'function', 'arguments'}
                or type(program['languageVersion']) is not int or program['languageVersion'] != 2
                or program['function'] != FUNCTION or not isinstance(program['arguments'], dict)
                or set(program['arguments']) - {'members', 'limit', 'cursor', 'snapshotRevision'}):
            raise ValueError('LINE_DETAIL_LIST_ARGUMENTS_INVALID')
        args = program['arguments']
        return self.page(scope, members=args.get('members'), limit=args.get('limit', MAX_PAGE_SIZE),
                         cursor=args.get('cursor'), snapshot_revision=args.get('snapshotRevision'))

    def page(self, scope: ApplicationScope, *, members: dict[str, str] | None = None,
             limit: int = MAX_PAGE_SIZE, cursor: str | None = None,
             snapshot_revision: int | None = None) -> dict:
        if type(limit) is not int or not 1 <= limit <= MAX_PAGE_SIZE:
            raise ValueError('LINE_DETAIL_LIST_BOUNDS_INVALID')
        with self.cube._scan_page(scope, members=members, limit=limit, cursor=cursor,
                snapshot_revision=snapshot_revision, operation=FUNCTION) as (db, page):
            keys = [row['seriesKey'] for row in page['rows']]
            detail = self._read_counts(db, scope, keys, page['snapshotRevision']) if keys else {}
            return self._summarize(page, detail)

    @staticmethod
    def _read_counts(db, scope, keys, snapshot_revision):
        # Aggregate in PostgreSQL: the list never transfers or decodes item JSON.
        # Immutable events keep counts/totals aligned with the raw page even if
        # a concurrent writer publishes before this second statement.
        rows = db.execute('''SELECT DISTINCT ON (c.series_key)
            c.series_key,jsonb_array_length(d.items) AS detail_count,
            d.total,d.change_id,d.present
            FROM epm.coordinate c JOIN epm.line_detail_event d
            ON d.workspace_id=c.workspace_id AND d.application_id=c.application_id
            AND d.coordinate_id=c.coordinate_id
            WHERE c.workspace_id=%s AND c.application_id=%s
            AND c.series_key=ANY(%s) AND d.committed_revision<=%s
            ORDER BY c.series_key,d.committed_revision DESC,d.event_id DESC''',
            (scope.workspace_id, scope.application_id, keys, snapshot_revision)).fetchall()
        return {row['series_key']: row for row in rows}

    @staticmethod
    def _summarize(page, detail):
        rows = []
        for row in page['rows']:
            source = detail.get(row['seriesKey'])
            if row['kind'] != 'numeric' or not row['present']:
                raise ValueError('LINE_DETAIL_LIST_NUMERIC_REQUIRED')
            count = None
            if source and source['present']:
                count = source['detail_count']
                if (row['amount'] != format(source['total'], 'f')
                        or row['changeId'] != source['change_id']
                        or type(count) is not int or not 0 <= count <= 500):
                    raise ValueError('LINE_DETAIL_LIST_NUMERIC_INCONSISTENT')
            rows.append({'seriesKey': row['seriesKey'], 'members': row['members'],
                         'amount': row['amount'], 'detailCount': count})
        return {**page, 'rows': rows}
