"""Qualify documented owned-rule source, private Test and business execution."""

import ast
from base64 import b64decode
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
from secrets import token_hex
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time


from epm_core.postgres_worker_service import PostgresWorkerService
from scripts.serve_openepm_postgres_worker import _configuration
from tests.qualify_postgres_compose_signed import _program


@contextmanager
def managed_build_worker(test, scope, coordinator, profiles_file, secret):
    """Run the real private broker with only its deployment credentials."""
    with TemporaryDirectory(prefix="openepm-docs-build-credentials-") as directory:
        secrets = {
            "EPM_PG_RUNTIME_DSN_FILE": test.runtime_dsn,
            "EPM_PG_WORKER_DSN_FILE": test.worker_dsn,
            "EPM_PG_PREVIEW_SECRET_FILE": secret.hex(),
            "EPM_PYTHON_COORDINATOR_DSN_FILE": coordinator,
            "EPM_PYTHON_BUILD_CAPABILITY_KEY_FILE": token_hex(32),
        }
        env = {"EPM_PYTHON_BUILDER_PROFILES_FILE": str(profiles_file)}
        for name, value in secrets.items():
            path = Path(directory) / name
            path.touch(mode=0o600)
            path.write_text(value, encoding="utf-8")
            env[name] = str(path)
        worker_dsn, runtime_dsn, preview_secret, builder = _configuration({
            **env,
            "EPM_SANDBOX_CONTROL_SOCKET": os.environ["EPM_SANDBOX_CONTROL_SOCKET"],
            "EPM_SANDBOX_CONTROL_KEY_FILE": os.environ["EPM_SANDBOX_CONTROL_KEY_FILE"],
        })
        service = PostgresWorkerService(worker_dsn=worker_dsn, runtime_dsn=runtime_dsn,
            preview_secret=preview_secret, scope=scope, python_build_worker=builder)
        service.assert_roles()
        broker_env = {key: env[key] for key in (
            "EPM_PG_RUNTIME_DSN_FILE", "EPM_PYTHON_COORDINATOR_DSN_FILE",
            "EPM_PYTHON_BUILD_CAPABILITY_KEY_FILE", "EPM_PYTHON_BUILDER_PROFILES_FILE",
        )}
        with subprocess.Popen([sys.executable, "-m", "scripts.serve_openepm_python_build_broker"],
                              env=broker_env, stdin=subprocess.DEVNULL) as broker:
            try:
                deadline = time.monotonic() + 10
                while True:
                    if broker.poll() is not None or time.monotonic() >= deadline:
                        test.fail("The disposable Python capability broker did not start")
                    try:
                        with socket.create_connection(("127.0.0.1", 5198), timeout=0.3):
                            break
                    except OSError:
                        time.sleep(0.1)
                yield service
            finally:
                broker.terminate()
                try:
                    broker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    broker.kill()
                    broker.wait(timeout=5)


async def python_example(test, scope, scoped, read, example_blocks, secret):
    """Execute the documented Budget/Cash Flow/Europe source without broader writes."""
    from scripts.programmable_source_authoring import author_and_activate, read_artifact
    source_text=example_blocks("mcp-prompt-register-builder")[1]
    schema=json.loads(example_blocks("mcp-prompt-register-builder")[2])
    ast.parse(source_text)
    async def invoke(tool, arguments):
        return await scoped(tool, **arguments)
    async def command(tool,function,arguments,key):
        return (await scoped(tool,program=_program(function,arguments),idempotency_key=key))["result"]
    async def metadata(function,arguments,key):
        state=await read("application.state.read",{})
        return await command("execute_v2_metadata_program",function,
            {**arguments,"expectedMetadataRevision":state["metadataRevision"]},key)
    for dimension,member,name in (("Scenario","Budget","Budget"),
            ("Account","CashFlow","Cash Flow"),("Account","CashInput","Cash input"),
            ("Entity","Europe","Europe"),("Entity","EuropePoint","Europe point")):
        await metadata("metadata.member.create",{"dimensionId":dimension,"memberId":member,"name":name},"docs-python-member-"+member)
    for dimension,parent,child in (("Account","CashFlow","CashInput"),("Entity","Europe","EuropePoint")):
        await metadata("metadata.relationship.create",{"dimensionId":dimension,
            "relationshipId":"docs-python-"+child,"parentMemberId":parent,"childMemberId":child},"docs-python-link-"+child)
    for dimension in ("Account","Entity"):
        hierarchies=await read('metadata.hierarchy.list',{'dimensionId':dimension,'limit':500})
        test.assertFalse(hierarchies['hasMore'])
        default=[row for row in hierarchies['rows'] if row['isDefault']]
        test.assertEqual(len(default),1)
        await metadata("metadata.hierarchy.build",{"dimensionId":dimension,
            "hierarchyId":default[0]['hierarchyId'],"expectedStateToken":default[0]['stateToken'],
            "membershipSemantics":"unique_member"},"docs-python-tree-"+dimension)
    initial=json.loads(example_blocks("mcp-first-bounded-read")[0])["program"]["arguments"]["members"]
    chosen={**initial,"Scenario":"Budget","Account":"CashInput","Entity":"EuropePoint"}
    outside=[{**chosen,"Scenario":"Actual"},{**chosen,"Account":"InputA"},{**chosen,"Entity":"PointA"}]
    mutations=[{"coordinate":members,"op":"set","expectedChangeId":"",
        "value":{"type":"AmountLiteral","decimal":"3"}} for members in [chosen,*outside]]
    request=_program("facts.numeric.batch",{"mutations":mutations})
    preview=await scoped("preview_v2_program",program=request)
    await scoped("submit_v2_program",program=request,preview_token=preview["previewToken"],idempotency_key="docs-python-seed")
    worker=PostgresWorkerService(worker_dsn=test.worker_dsn,runtime_dsn=test.runtime_dsn,preview_secret=secret,scope=scope)
    for _ in range(20):
        worker.tick()
        rows=(await read("facts.cube.scan",{"members":chosen,"limit":1}))["rows"]
        if rows:break
    test.assertEqual(rows[0]["amount"],"3.00000000")
    before=(await read("application.state.read",{}))["dataRevision"]
    rule_id="docs.double-europe-cash-flow"
    authored=await author_and_activate(invoke,{},program_id=rule_id,
        source=source_text,key_prefix="docs-python",parameter_schema=schema,
        declared_output={"kind":"ApplicationRule","definitionId":rule_id},
        definition_parameters={})
    test.assertEqual((await read("application.state.read",{}))["dataRevision"],before)
    test.assertFalse(authored['impact']['businessDataChanged'])
    test.assertEqual(authored['impact']['status'],'complete')
    artifact=await read_artifact(invoke,{},authored['validationBuildId'],'Plan')
    owner=artifact['units'][0]['operations'][0]
    test.assertEqual(owner['function'],'application.rule.save')
    test.assertEqual(owner['arguments']['ruleId'],rule_id)
    test.assertEqual(owner['arguments']['definition']['units'][0]['operations'][0]['function'],
                     'facts.numeric.transform')
    current=await read('application.rule.read',{'ruleId':rule_id})
    test.assertTrue(current['valid']);test.assertTrue(current['active'])
    test.assertEqual(current['source']['sourceDigest'],authored['sourceDigest'])
    arguments={'ruleId':rule_id,'bindings':{},'expectedStateToken':current['stateToken'],
               'expectedProgramDigest':current['programDigest']}
    running=await command('execute_v2_expression_rule_program','application.rule.run',
                          arguments,'docs-python-run')
    for _ in range(40):
        worker.tick()
        completed=await read('application.rule.run.read',{'workflowId':running['workflowId']})
        if completed['status'] in ('published','failed','partially_published','needs_inspection'):break
    test.assertEqual(completed['status'],'published',completed)
    test.assertEqual((await read('facts.cube.scan',{'members':chosen,'limit':1}))['rows'][0]['amount'],'6.00000000')
    for members in outside:
        test.assertEqual((await read('facts.cube.scan',{'members':members,'limit':1}))['rows'][0]['amount'],'3.00000000')
    replay=await command('execute_v2_expression_rule_program','application.rule.run',arguments,'docs-python-run')
    test.assertEqual(replay['workflowId'],completed['workflowId'])
