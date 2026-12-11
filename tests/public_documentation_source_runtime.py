"""Disposable source execution fixture; qualifies fixed core, not OS isolation.

Authored source is fetched through the real capability broker and executed by
builder_runtime. Only reviewed test sources run in this process. The deployed
runsc/sandbox boundary has a separate release qualification.
"""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
import uuid
from unittest import mock
from unittest.mock import patch

from psycopg import sql
from psycopg.conninfo import make_conninfo

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_python_build_validator import PostgresPythonBuildOperationValidator
from epm_core.postgres_python_program_repository import PostgresPythonProgramRepository
from epm_core.python_build_capability import SignedBuildCapabilityProvider,PythonBuildReadBroker
from epm_core.python_build_worker import PythonBuildWorker
from epm_core.python_sandbox_launcher import SandboxBuildOutput


class RuntimeLauncher:
    """Execute only the helper's reviewed source through the real builder.

    Keeping this narrow launcher here prevents a release qualification helper
    from importing an unrelated PostgreSQL test-case hierarchy merely to reuse
    three sandbox protocol methods. Packaged OS isolation remains a separate
    release gate, as stated by this module's boundary.
    """

    def __init__(self, broker):
        self.broker = broker
        self.request = None

    def start(self, **values):
        self.request = {
            "workspaceId": values["workspace_id"],
            "applicationId": values["application_id"],
            "buildId": values["build_id"],
            "claimGeneration": values["claim_generation"],
            "capabilityToken": values["capability_token"],
            "brokerUrl": "http://qualification-only",
        }

    def collect(self, **_values):
        from openepm import builder_runtime

        def read(request, action):
            return self.broker.read(
                request["capabilityToken"],
                scope=ApplicationScope(
                    request["workspaceId"], request["applicationId"]),
                build_id=request["buildId"],
                action=action,
                claim_generation=request["claimGeneration"],
            )

        with mock.patch.object(builder_runtime, "_broker", side_effect=read):
            output = builder_runtime.execute(self.request)
        return SandboxBuildOutput(
            output["plan"], output["sourceMap"], output["buildLog"])

    def terminate(self, **_values):
        pass


@contextmanager
def source_runtime(test,*,subject='fixture-owner',secret):
    role='epm_python_disposable_'+uuid.uuid4().hex
    password=secrets.token_hex(24)
    with test.psycopg.connect(test.test_dsn) as db:
        database=db.execute('SELECT current_database()').fetchone()[0]
    if not database.startswith('epm_disposable_'):
        raise ValueError('DOCUMENTATION_SOURCE_FIXTURE_REQUIRES_DISPOSABLE_DATABASE')
    try:
        with test.psycopg.connect(test.admin_dsn,autocommit=True) as db:
            db.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {}').format(sql.Identifier(role),sql.Literal(password)))
            db.execute(sql.SQL('GRANT epm_python_coordinator TO {}').format(sql.Identifier(role)))
        coordinator=make_conninfo(test.test_dsn,user=role,password=password)
        managed=os.environ.get('EPM_DOCUMENTATION_MANAGED_PYTHON_PROFILES')
        if managed:
            from tests.public_documentation_python_example import managed_build_worker
            with patch.dict(os.environ,{'EPM_PYTHON_BUILDER_PROFILES_FILE':managed}), \
                    managed_build_worker(test,None,coordinator,managed,secret) as service:
                yield lambda _scope,_build_id: service.tick()
            return
        identity=VerifiedIdentity(test.test_identity.issuer,subject,issued_at=1)
        repository=PostgresPythonProgramRepository(test.runtime_dsn,coordinator,identity=identity)
        provider=SignedBuildCapabilityProvider(secrets.token_bytes(48))
        launcher=RuntimeLauncher(PythonBuildReadBroker(provider,repository.broker_context))
        def validator(scope,identity,context):
            return PostgresPythonBuildOperationValidator(test.runtime_dsn,identity=identity,
                preview_secret=secret,metadata_revision=context['metadataRevision'],
                policy_revision=context['policyRevision'],schema_epoch=context['schemaEpoch'],
                source_program=(context['programId'],context['programSourceToken']),
                build_purpose=context['purpose'], build_id=context['record'].build_id)
        class DeferredValidator:
            def validate_operation(self,*_args):raise AssertionError('Missing exact build context')
        def impact_factory(scope,identity,context):
            from epm_core.postgres_python_impact import PostgresPythonImpactEvaluator
            evaluator=PostgresPythonImpactEvaluator(test.runtime_dsn,identity=identity)
            return lambda target,plan:evaluator.evaluate(target,plan,
                metadata_revision=context['metadataRevision'],policy_revision=context['policyRevision'],
                schema_epoch=context['schemaEpoch'],definition_parameters=context['definitionParameters'])
        worker=PythonBuildWorker(repository,launcher,DeferredValidator(),provider,
            worker_id='documentation-source-worker',compiler_version='openepm-python-v1',registry_factory=validator,
            impact_evaluator_factory=impact_factory)
        def drive(scope,build_id):
            from openepm.diagnostics import SourceValidationError
            try:
                return worker.run_one(scope,build_id)
            except SourceValidationError:
                # The worker persisted fixed diagnostics. The next public read
                # must report that terminal failure to the authoring helper.
                return None
        profile={'environmentId':'documentation-fixture','environmentVersion':1,
            'image':'sha256:'+'3'*64,'network':'documentation-isolated-fixture',
            'compilerVersions':['openepm-python-v1']}
        with TemporaryDirectory(prefix='epm-documentation-source-') as directory:
            path=Path(directory)/'profiles.json';path.touch(mode=0o600)
            path.write_text(json.dumps({'profiles':[profile]}))
            with patch.dict(os.environ,{'EPM_PYTHON_BUILDER_PROFILES_FILE':str(path)}):
                yield drive
    finally:
        with test.psycopg.connect(test.admin_dsn,autocommit=True) as db:
            db.execute(sql.SQL('DROP ROLE IF EXISTS {}').format(sql.Identifier(role)))
            if db.execute('SELECT count(*) FROM pg_roles WHERE rolname=%s',(role,)).fetchone()[0]:
                raise AssertionError('Disposable source coordinator role remains')
