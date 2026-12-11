"""Exact typed ordered-expression goldens, including near-halfway division."""
from copy import deepcopy
from decimal import Decimal
from fractions import Fraction
import uuid

from epm_core.persistence_contract import Coordinate
from epm_core.postgres_jobs import PostgresFixedJobRunner, PostgresJobWorker, PostgresNumericJobPublisher
from epm_core import postgres_numeric_sequence as core


def amount(value):return {'op':'AmountLiteral','decimal':value}
def ratio(value):return {'op':'RatioLiteral','decimal':value}
def binary(op,left,right):return {'op':op,'left':left,'right':right}
def prior(index):return {'op':'StatementAmount','statementIndex':index}
def conditional(test,yes,no):return {'op':'If','test':test,'then':yes,'else':no}


def near_half(negative=False,below=False):
    numerator='9999999999999999999.99999999' if below else '10000000000000000000.00000001'
    return binary('Multiply',amount('-0.00000001' if negative else '0.00000001'),
        binary('Divide',amount(numerator),amount('20000000000000000000')))


def fixture_program(axis='custom-axis',a='member-a',b='member-b'):
    def row(member,op,value=None,first=False):
        result={'coordinate':{axis:member},'op':op}
        if first:result['expectedChangeId']=''
        if value is not None:result['value']=value
        return result
    def expression(node):return {'type':'NumericExpression','expression':node}
    lazy_zero=binary('Multiply',amount('3'),binary('Divide',amount('1'),binary('Subtract',amount('1'),amount('1'))))
    rows=[row(a,'set',{'type':'AmountLiteral','decimal':'0.00000001'},True),
        row(a,'add',expression(binary('Multiply',amount('0.00000001'),ratio('0.5')))),
        row(b,'set',expression(conditional({'op':'CurrentPresent'},{'op':'CurrentAmount'},amount('7.25'))),True),
        row(a,'clear'),
        row(a,'set',expression(conditional({'op':'StatementPresent','statementIndex':3},prior(3),binary('Add',prior(2),amount('2.75'))))),
        row(b,'set',expression(conditional({'op':'Compare','operator':'eq','left':prior(4),'right':amount('10')},amount('9'),lazy_zero))),
        row(a,'set',expression(near_half())),row(b,'set',expression(near_half(negative=True))),
        row(a,'set',expression(near_half(below=True))),
        row(b,'set',expression(conditional({'op':'CurrentPresent'},binary('Add',{'op':'CurrentAmount'},amount('1')),amount('0')))),
        row(a,'set',expression(binary('Divide',amount('1'),ratio('3')))),
        row(a,'add',expression(binary('Divide',amount('1'),ratio('6')))),
        row(b,'set',expression(binary('Subtract',prior(10),prior(11))))]
    return {'languageVersion':2,'function':core.FUNCTION,'arguments':{'statements':rows,'rounding':'half_even_8'}}


EXPECTED=['0.00000001','0.00000002','7.25000000',None,'10.00000000','9.00000000',
    '0.00000001','-0.00000001','0.00000000','0.99999999','0.33333333','0.50000000','-0.16666667']


BOUNDARY_MAXIMUM = '99999999999999999999.99999999'
BOUNDARY_EXPECTED = [
    BOUNDARY_MAXIMUM, '-' + BOUNDARY_MAXIMUM,
    '12345678901234567890.12345678', '-12345678901234567890.12345678',
    '12345678901234567890.12345672', '12345678901234567890.12345674',
    '-12345678901234567890.12345672', '-12345678901234567890.12345674',
    '12345678901234567890.12345671', '12345678901234567890.12345672',
    '12345678901234567890.12345672', BOUNDARY_MAXIMUM,
    '99999999999999999999.99999998', '99999999999999999999.99999998',
    '-' + BOUNDARY_MAXIMUM, '-99999999999999999999.99999998',
    '-99999999999999999999.99999998',
]


def boundary_program(*, expected_change_id=''):
    """Large exact amounts, signed halfway ties and publication-time adds."""
    half = binary('Multiply', amount('0.00000001'), ratio('0.5'))
    negative_half = binary('Multiply', amount('-0.00000001'), ratio('0.5'))
    expressions = [
        ('set', amount(BOUNDARY_MAXIMUM)), ('set', amount('-' + BOUNDARY_MAXIMUM)),
        ('set', amount('12345678901234567890.12345678')),
        ('set', amount('-12345678901234567890.12345678')),
        ('set', binary('Add', amount('12345678901234567890.12345672'), half)),
        ('set', binary('Add', amount('12345678901234567890.12345673'), half)),
        ('set', binary('Add', amount('-12345678901234567890.12345672'), negative_half)),
        ('set', binary('Add', amount('-12345678901234567890.12345673'), negative_half)),
        ('set', amount('12345678901234567890.12345671')), ('add', half),
        ('set', {'op': 'CurrentAmount'}), ('set', prior(0)),
        ('add', amount('-0.00000001')), ('add', negative_half),
        ('set', amount('-' + BOUNDARY_MAXIMUM)),
        ('add', amount('0.00000001')), ('add', half),
    ]
    return {'languageVersion': 2, 'function': core.FUNCTION, 'arguments': {
        'rounding': 'half_even_8', 'statements': [
            {'coordinate': {'custom-axis': 'member-a'}, 'op': operation,
                **({'expectedChangeId': expected_change_id} if index == 0 else {}),
                'value': {'type': 'NumericExpression', 'expression': deepcopy(expression)}}
            for index, (operation, expression) in enumerate(expressions)]}}


def qualify(t, *, faults=False):
    from unittest import mock
    from tests.numeric_sequence_fixture import qualify_restore
    language=t.scale_language();request=fixture_program()
    # Standard-library rational oracle: the decisive excess over halfway is
    # smaller than a finite decimal division's ordinary working precision.
    exact=Fraction(1,10**8)*Fraction(1000000000000000000000000001,2000000000000000000000000000)
    t.assertEqual(round(exact*10**8),1)
    preview=language.preview(t.scope,request)
    t.assertEqual([r['amount'] for r in preview['statementResults']],EXPECTED)
    t.assertEqual(preview['compilerVersion'],'ordered-numeric-expressions-v2')
    accepted=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='ordered-expression-'+uuid.uuid4().hex)
    if faults:
        claim=PostgresJobWorker(t.worker_dsn).claim('expression-fault-worker',scope=t.scope,function_name=core.FUNCTION)
        publisher=PostgresNumericJobPublisher(t.runtime_dsn,identity=t.test_identity)
        original=core._prepare_sequence
        def expire(db,scope,normalized):
            result=original(db,scope,normalized)
            db.execute("UPDATE epm.job SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=%s AND application_id=%s AND job_id=%s",
                (scope.workspace_id,scope.application_id,claim['job_id']))
            return result
        with mock.patch.object(core,'_prepare_sequence',side_effect=expire),t.assertRaisesRegex(ValueError,'STALE_WORKER_FENCE'):
            publisher.publish(claim)
        with t.psycopg.connect(t.test_dsn) as db:
            for table in ('coordinate','numeric_fact_event'):
                t.assertEqual(db.execute('SELECT count(*) FROM epm.'+table+' WHERE workspace_id=%s AND application_id=%s',
                    (t.scope.workspace_id,t.scope.application_id)).fetchone()[0],0)
        publisher.publish(claim)
    else:
        import os
        if os.environ.get('EPM_TEST_POSTGRES_RESTORE_CONTAINER'):
            qualify_restore(t,accepted['jobId'],expected='0.50000000')
        result=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn).run_once('ordered-expression-worker',scope=t.scope)
        t.assertEqual(result['status'],'published',result)
    for member,value in (('member-a','0.50000000'),('member-b','-0.16666667')):
        t.assertEqual(t.store.read_current(t.scope,Coordinate.from_mapping({'custom-axis':member})).amount,Decimal(value))
    with t.psycopg.connect(t.test_dsn) as db:
        events=db.execute('''SELECT line_ordinal,resulting_amount,present FROM epm.numeric_fact_event
            WHERE workspace_id=%s AND application_id=%s AND operation_id=%s ORDER BY line_ordinal''',
            (t.scope.workspace_id,t.scope.application_id,accepted['jobId'])).fetchall()
        t.assertEqual([format(row[1],'.8f') if row[2] else None for row in events],EXPECTED)
    print('Typed ordered rational expressions:13events, lazy missing/zero branches, 5e-36 halfway distinction and add-boundary half-even verified')


def qualify_active_errors(t):
    language=t.scale_language();base=fixture_program();base['arguments']['statements']=base['arguments']['statements'][:1]
    def rejected(expression,error):
        request=deepcopy(base)
        request['arguments']['statements'][0]['value']={'type':'NumericExpression','expression':expression}
        with t.assertRaisesRegex(ValueError,error):language.preview(t.scope,request)
    rejected({'op':'CurrentAmount'},'REFERENCED_VALUE_MISSING')
    rejected(binary('Multiply',amount('1'),binary('Divide',amount('1'),binary('Subtract',amount('1'),amount('1')))),'DIVISION_BY_ZERO')
    rejected(binary('Multiply',amount('99999999999999999999.99999999'),ratio('2')),'AMOUNT_OUT_OF_RANGE')


def qualify_budget(t):
    language=t.scale_language();tree=amount('1')
    for _ in range(5):tree=binary('Add',deepcopy(tree),deepcopy(tree))
    for count,member,expression,expected in ((32,'member-a',tree,'32'),(500,'member-b',amount('0.00000001'),'0.00000500')):
        rows=[{'coordinate':{'custom-axis':member},'op':'set' if count==32 else 'add',
            **({'expectedChangeId':''} if index==0 else {}),
            'value':{'type':'NumericExpression','expression':deepcopy(expression)}} for index in range(count)]
        request={'languageVersion':2,'function':core.FUNCTION,'arguments':{'statements':rows,'rounding':'half_even_8'}}
        preview=language.preview(t.scope,request)
        language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='ordered-expression-bound-'+uuid.uuid4().hex)
        outcome=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn).run_once('ordered-expression-bounded',scope=t.scope)
        t.assertEqual(outcome['status'],'published',outcome)
        t.assertEqual(t.store.read_current(t.scope,Coordinate.from_mapping({'custom-axis':member})).amount,Decimal(expected))
    print('Typed ordered work bounds:2016 expression nodes and500statement adds publish exactly')
