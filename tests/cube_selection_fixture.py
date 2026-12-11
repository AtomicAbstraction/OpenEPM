"""Generic two-axis/shared-path source cube, built through fixed functions."""
from decimal import Decimal
from epm_core.persistence_contract import Coordinate,NumericMutation,MutationKind,TextMutation,TextMutationKind
from epm_core.postgres_text_store import PostgresTextFactStore
from epm_core.postgres_metadata import PostgresMetadataStore


def fixture(t):
    language=t.scale_language();revision=0
    disable={'languageVersion':2,'function':'application.capabilities.configure','arguments':{
        'enabledCapabilities':[],'expectedCapabilityRevision':0,'reason':'Generic member-set query fixture'}}
    preview=language.preview(t.scope,disable)
    language.submit(t.scope,disable,preview_token=preview['previewToken'],idempotency_key='selector-core-capabilities')
    def metadata(fn,args):
        nonlocal revision
        result=language.execute_metadata(t.scope,{'languageVersion':2,'function':fn,'arguments':{**args,'expectedMetadataRevision':revision}},
            idempotency_key='select-meta-'+str(revision))
        revision+=1
        return result
    for member in ('Root','Branch1','Branch2','LeafClear','Outside'):
        metadata('metadata.member.create',{'dimensionId':'custom-axis','memberId':member,'name':member})
    metadata('metadata.dimension.create',{'dimensionId':'scenario','name':'Scenario','modelRole':'Custom'})
    for member in ('Plan','Actual'):metadata('metadata.member.create',{'dimensionId':'scenario','memberId':member,'name':member})
    metadata('metadata.dimension.create',{'dimensionId':'currency-registry','name':'Currency Registry','modelRole':'Currency'})
    metadata('metadata.member.create',{'dimensionId':'currency-registry','memberId':'CU','name':'CU'})
    for number,(parent,child) in enumerate((('Root','Branch1'),('Root','Branch2'),('Branch1','member-a'),
            ('Branch2','member-a'),('Root','member-b'),('Branch2','LeafClear'))):
        metadata('metadata.relationship.create',{'dimensionId':'custom-axis','relationshipId':'select-edge-'+str(number),
            'parentMemberId':parent,'childMemberId':child})
    def point(member,scenario='Plan'):return Coordinate.from_mapping({'custom-axis':member,'scenario':scenario})
    t.store.apply(t.scope,[NumericMutation(point(member,scenario),MutationKind.SET,Decimal(amount),'')
        for member,scenario,amount in [('member-a','Plan','0'),('Root','Plan','100'),('Branch1','Plan','11'),
            ('Outside','Plan','9'),('LeafClear','Plan','3'),('member-a','Actual','7'),('member-b','Actual','8')]],
        operation_id='select-input-values',command_digest='a'*64,actor_id=t.test_identity.subject_id,expected_metadata_revision=revision)
    clear=t.store.read_current(t.scope,point('LeafClear'))
    t.store.apply(t.scope,[NumericMutation(point('LeafClear'),MutationKind.CLEAR,None,clear.change_id)],
        operation_id='select-clear-leaf',command_digest='b'*64,actor_id=t.test_identity.subject_id,expected_metadata_revision=revision)
    text=PostgresTextFactStore(t.runtime_dsn,identity=t.test_identity)
    text.apply(t.scope,[TextMutation(point('member-b'),TextMutationKind.SET,'','')],
        operation_id='select-empty-text',command_digest='c'*64,actor_id=t.test_identity.subject_id,expected_metadata_revision=revision)
    store=PostgresMetadataStore(t.runtime_dsn,identity=t.test_identity)
    hierarchy_state_token=None
    def build(key):
        nonlocal hierarchy_state_token
        result=store.build_hierarchy(t.scope,dimension_id='custom-axis',operation_id=key,
            command_digest='d'*64,actor_id=t.test_identity.subject_id,expected_metadata_revision=revision,
            expected_state_token=hierarchy_state_token)
        hierarchy_state_token=result['stateToken']
        return result
    built=build('select-hierarchy-one')
    return language,revision,point,text,build,built,metadata


def request(kind='Leaves',*,root='Root',include_self=False,missing=False,limit=100):
    selector=({'kind':'Members','memberIds':[root]} if kind=='Members' else
        {'kind':kind,'rootMemberId':root,'includeSelf':include_self})
    return {'languageVersion':2,'function':'facts.cube.select','arguments':{
        'grain':{'mode':'full_coordinate','dimensions':['custom-axis','scenario']},
        'selectors':{'custom-axis':selector,'scenario':{'kind':'Members','memberIds':['Plan']}},
        'includeMissing':missing,'limit':limit}}


def read(language,scope,raw):return language.execute_read(scope,raw)['result']

def page(language,scope,cursor):return read(language,scope,{'languageVersion':2,'function':'facts.cube.select','arguments':{'cursor':cursor}})
