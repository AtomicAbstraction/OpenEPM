import json
from contextlib import redirect_stdout
from datetime import datetime, timezone
from functools import partial
from io import StringIO
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from scripts import openepm_release_operations as release


DATABASE_IDENTITY = '7580346697784031025 16403'


class Runner:
    def __init__(self): self.calls=[]; self.outputs=[]
    def run(self,args,*,stdout=None,env=None):
        self.calls.append(args)
        if '--file' in args:
            Path(args[args.index('--file')+1]).write_bytes(b'fixed database dump')
    def output(self,args,*,env=None):
        self.outputs.append(args)
        sql=args[-1]
        if 'server_version_num' in sql:return '180001'
        if 'max(version)' in sql:return '102'
        if 'json_agg(json_build_array(version,checksum)' in sql:
            migrations=Path(__file__).parents[1]/'schema/postgres'
            return json.dumps(migration_ledger(migrations)[:102])
        if 'pg_catalog.pg_control_system()' in sql:
            return DATABASE_IDENTITY
        if 'has_table_privilege' in sql or 'has_schema_privilege' in sql:
            return '11111'
        if 'count(*)' in sql:return '0'
        return '1'


def migration_ledger(directory):
    return [[int(path.name[:4]), release.sha256(path.read_bytes()).hexdigest()]
            for path in sorted(directory.glob('*.sql'))]


class ReleaseOperationsTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.export=self.root/'export';self.export.mkdir()
        self.key=self.root/'key';self.key.write_bytes(b'k'*32)
        self.secrets=[]
        for label,_,kind in release.DATABASES:
            path=self.root/(label+'.dsn');path.write_text('postgresql://user:pass@db/'+label)
            self.secrets.append((label,path,kind))
        self.database_patch=mock.patch.object(release,'DATABASES',tuple(self.secrets))
        self.database_patch.start();self.addCleanup(self.database_patch.stop)
        self.archive_source=self.root/'archive-source';self.archive_source.mkdir()
        (self.archive_source/'model.ipynb').write_text('{"cells":[]}')
        self.protected=self.root/'protected-source';self.protected.mkdir()
        (self.protected/'tls.key').write_text('protected')
        self.auxiliary=(('protected-config',self.protected),)
        self.auxiliary_patch=mock.patch.object(release,'AUXILIARY',self.auxiliary)
        self.auxiliary_patch.start();self.addCleanup(self.auxiliary_patch.stop)
        self.login_patch=mock.patch.object(release,'ensure_restore_service_logins')
        self.login_mock=self.login_patch.start();self.addCleanup(self.login_patch.stop)

    def restore_targets(self):
        return (('protected-config',self.root/'protected-target'/'current'),)

    def test_operations_image_contains_every_restore_bootstrap_dependency(self):
        dockerfile=(Path(__file__).parents[1]/'deploy/operations/Dockerfile').read_text()
        self.assertIn('scripts/bootstrap_postgres_service_roles.py',dockerfile)
        self.assertIn('scripts/bootstrap_postgres_python_coordinator.py',dockerfile)

    def test_encrypt_round_trip_and_tamper_rejection(self):
        source=self.root/'plain';source.write_bytes(b'x'*2000000)
        encrypted=self.root/'encrypted';decoded=self.root/'decoded'
        release.encrypt(source,encrypted,release.key_from_file(self.key))
        release.decrypt(encrypted,decoded,release.key_from_file(self.key))
        self.assertEqual(source.read_bytes(),decoded.read_bytes())
        raw=bytearray(encrypted.read_bytes());raw[-20]^=1;encrypted.write_bytes(raw)
        with self.assertRaises(Exception):
            release.decrypt(encrypted,self.root/'bad',release.key_from_file(self.key))

    def test_decrypt_refuses_a_different_encryption_of_the_same_plaintext(self):
        plaintext = self.root / 'plaintext'
        plaintext.write_bytes(b'equivalent populated backup')
        original = self.root / 'original.enc'
        alternate = self.root / 'alternate.enc'
        key = release.key_from_file(self.key)
        release.encrypt(plaintext, original, key)
        release.encrypt(plaintext, alternate, key)
        restored = self.root / 'verified'
        release.decrypt(original, restored, key, expected_cipher_sha256=release.digest(original))
        self.assertEqual(plaintext.read_bytes(), restored.read_bytes())
        with self.assertRaisesRegex(ValueError, '^BACKUP_PAYLOAD_DIGEST_MISMATCH$'):
            release.decrypt(alternate, self.root / 'rejected', key,
                            expected_cipher_sha256=release.digest(original))

    def test_restore_and_verify_reject_another_authentic_backup_with_the_same_name(self):
        alternate = self.root / 'alternate'
        alternate.mkdir()
        options = {'key_file': self.key, 'pid': 19,
                   'clock': lambda: datetime(2026, 10, 28, tzinfo=timezone.utc)}
        name = release.backup(runner=Runner(), root=self.export, **options)
        self.assertEqual(name, release.backup(runner=Runner(), root=alternate, **options))
        expected = release.digest(self.export / name / 'manifest.json')
        release.validate_bundle(name, alternate, self.key)
        for operation in (release.restore, release.verify):
            with self.subTest(operation=operation.__name__):
                runner = Runner()
                with self.assertRaisesRegex(ValueError, '^BACKUP_MANIFEST_DIGEST_MISMATCH$'):
                    operation(name, runner=runner, root=alternate, key_file=self.key,
                              expected_manifest_sha256=expected)
                self.assertEqual([], runner.calls)
                self.assertEqual([], runner.outputs)

    def test_backup_is_canonical_encrypted_and_atomically_visible(self):
        runner=Runner();name=release.backup(runner=runner,root=self.export,
            key_file=self.key,clock=lambda:datetime(2026,10,28,12,tzinfo=timezone.utc),pid=7)
        self.assertEqual('openepm-base-20261028T120000Z-7',name)
        bundle=self.export/name;value=release.manifest(bundle,release.key_from_file(self.key))
        self.assertEqual(['control.dump.enc','epm.dump.enc','identity.dump.enc',
                          'protected-config.tar.enc'],
                         [item['name'] for item in value['payloads']])
        self.assertFalse(any(bundle.glob('*.dump')))
        self.assertFalse(any(self.export.glob('*.partial')))
        cleanup=json.loads((self.export/f'.{name}.cleanup.json').read_text())
        self.assertEqual('succeeded',cleanup['outcome'])
        self.assertTrue(cleanup['cleanupVerified'])
        self.assertFalse(cleanup['ownedStageRemaining'])
        self.assertEqual([],cleanup['plaintextScratchRemaining'])
        dumps = [call for call in runner.calls if call[0] == 'pg_dump']
        self.assertEqual(3, len(dumps))
        control = next(call for call in dumps if '--format=plain' in call)
        self.assertNotIn('--clean', control)
        self.assertNotIn('--if-exists', control)
        self.assertIn('--no-owner', control)
        self.assertIn('--no-acl', control)
        self.assertIn('--dbname', control)
        epm = next(call for call in dumps
                   if any(str(argument).endswith('epm.dump') for argument in call))
        self.assertIn('--no-owner', epm)
        self.assertNotIn('--no-acl', epm)

    def test_upgrade_backup_cli_binds_exported_bytes_source_schema_and_database(self):
        runner = Runner()
        publish = partial(release._publish_backup, runner=runner, root=self.export,
                          key_file=self.key, pid=83)
        validate = partial(release.validate_bundle, root=self.export, key_file=self.key)

        def run(*args):
            output = StringIO()
            with (mock.patch.dict(release.os.environ, {'EPM_IDENTITY_MODE': 'bundled'}),
                  mock.patch('sys.argv', ['openepm-release-backup', *args]),
                  mock.patch.object(release, '_publish_backup', side_effect=publish),
                  mock.patch.object(release, 'validate_bundle', side_effect=validate),
                  redirect_stdout(output)):
                release.main('backup')
            return output.getvalue().strip()

        database_digest = release.migration_database_digest(DATABASE_IDENTITY)
        receipt = run('--report-manifest-sha256', '--expected-source-database', database_digest)
        name, manifest_sha256 = receipt.removeprefix('bundle=').split(' manifest_sha256=')
        bundle = self.export / name
        self.assertEqual(release.digest(bundle / 'manifest.json'), manifest_sha256)
        checks = ('--verify-bundle', name, '--expected-manifest-sha256', manifest_sha256,
                  '--expected-source-schema')
        original_calls, original_queries = len(runner.calls), len(runner.outputs)
        self.assertEqual('', run(*checks, '0102'))
        with self.assertRaisesRegex(ValueError, '^BACKUP_SOURCE_SCHEMA_MISMATCH$'):
            run(*checks, '0103')

        payload = bundle / 'epm.dump.enc'
        content = payload.read_bytes()
        payload.write_bytes(content[:-1] + bytes([content[-1] ^ 1]))
        with self.assertRaisesRegex(ValueError, '^BACKUP_PAYLOAD_DIGEST_MISMATCH$'):
            run(*checks, '0102')
        payload.write_bytes(content)
        self.key.write_bytes(b'z' * 32)
        with self.assertRaisesRegex(ValueError, '^BACKUP_MANIFEST_AUTHENTICATION_FAILED$'):
            run(*checks, '0102')
        self.assertEqual((original_calls, original_queries), (len(runner.calls), len(runner.outputs)))

    def test_upgrade_backup_refuses_a_different_application_database(self):
        recorded = release.migration_database_digest(DATABASE_IDENTITY)
        for failed_read in (1, 2, 3):
            runner = Runner()
            original = runner.output
            reads = iter(range(1, 4))

            def observe(args, *, env=None):
                if 'pg_catalog.pg_control_system()' in args[-1] and next(reads) == failed_read:
                    return '7580346697784031025 18436'
                return original(args, env=env)

            runner.output = observe
            with self.subTest(read=failed_read), self.assertRaisesRegex(
                    ValueError, '^BACKUP_SOURCE_DATABASE_CHANGED$'):
                release._publish_backup(runner=runner, root=self.export, key_file=self.key,
                                        pid=failed_read, expected_source_database=recorded)
            self.assertEqual([], list(self.export.glob('openepm-base-*')))
            self.assertEqual([], list(self.export.glob('*.partial')))
            if failed_read == 1:
                self.assertEqual([], runner.calls)

    def test_archive_tree_digest_is_bound_to_exact_archived_bytes(self):
        archive = self.root / 'source.tar'
        archived_digest = release.archive_tree(self.archive_source, archive)
        (self.archive_source / 'model.ipynb').write_text('{"cells":[{"changed":true}]}')
        restored = self.root / 'archive-readback'
        release.extract_tree(archive, restored)
        self.assertEqual(archived_digest, release.tree_digest(restored))
        self.assertNotEqual(archived_digest, release.tree_digest(self.archive_source))





    def test_retired_backup_formats_fail_before_database_changes(self):
        name = release.backup(runner=Runner(), root=self.export,
            key_file=self.key, pid=71)
        path = self.export / name / 'manifest.json'
        original = json.loads(path.read_text()); path.chmod(0o600)
        for version in (2, 3, 4):
            value = {**original, 'format': f'openepm-release-backup-v{version}'}
            path.write_bytes(release.canonical(value) + b'\n')
            runner = Runner()
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, 'MANIFEST_INVALID'):
                release.restore(name, runner=runner, root=self.export,
                    key_file=self.key, auxiliary=self.restore_targets())
            self.assertEqual([], runner.calls)
            self.assertEqual([], runner.outputs)

    def test_unknown_auxiliary_storage_is_rejected_before_backup(self):
        runner = Runner()
        with self.assertRaisesRegex(ValueError, 'AUXILIARY_SOURCE_INVALID'):
            release.backup(runner=runner, root=self.export, key_file=self.key,
                auxiliary=(('retired-storage', self.archive_source),))
        self.assertEqual([], runner.calls)
        self.assertEqual([], list(self.export.iterdir()))

    def test_current_backup_restores_only_exact_protected_configuration(self):
        name = release.backup(runner=Runner(), root=self.export, key_file=self.key, pid=72)
        value = release.manifest(self.export / name, release.key_from_file(self.key))
        self.assertEqual({'identityMode': 'bundled'}, value['deployment'])
        targets = self.restore_targets()
        release.restore(name, runner=Runner(), root=self.export,
            key_file=self.key, auxiliary=targets)
        self.assertEqual('protected', (targets[0][1] / 'tls.key').read_text())
        release.verify(name, runner=Runner(), root=self.export,
            key_file=self.key, auxiliary=targets)
        (targets[0][1] / 'tls.key').write_text('changed after recovery')
        with self.assertRaisesRegex(ValueError, 'RESTORE_AUXILIARY_VERIFICATION_FAILED'):
            release.verify(name, runner=Runner(), root=self.export,
                key_file=self.key, auxiliary=targets)

    def test_current_backup_rejects_retired_external_identity_profile(self):
        with self.assertRaisesRegex(ValueError, 'BACKUP_IDENTITY_MODE_INVALID'):
            release.backup(runner=Runner(), root=self.export,
                           key_file=self.key, pid=74,
                           identity_mode='external')
        self.assertEqual([], list(self.export.iterdir()))

    def test_failed_backup_removes_partial_bundle(self):
        class Broken(Runner):
            def run(self,args,*,stdout=None,env=None):raise RuntimeError('failed')
        with self.assertRaises(RuntimeError):release.backup(runner=Broken(),
            root=self.export,key_file=self.key,pid=9)
        evidence=self.export/'.openepm-base-20261106T000000Z-9.cleanup.json'
        # The clock is not fixed here; locate only the exact run-owned record.
        records=list(self.export.glob('.openepm-base-*-9.cleanup.json'))
        self.assertEqual(1,len(records))
        cleanup=json.loads(records[0].read_text())
        self.assertEqual('failed',cleanup['outcome'])
        self.assertTrue(cleanup['cleanupVerified'])
        self.assertFalse(cleanup['publishedBundleExists'])
        self.assertEqual([],cleanup['plaintextScratchRemaining'])
        self.assertFalse(any(self.export.glob('*.partial')))

    def test_backup_key_failure_leaves_no_stage_or_database_work(self):
        for invalid in (b'too short', None):
            with self.subTest(missing=invalid is None):
                if invalid is None:
                    self.key.unlink()
                else:
                    self.key.write_bytes(invalid)
                runner = Runner()
                error = FileNotFoundError if invalid is None else ValueError
                with self.assertRaises(error):
                    release.backup(runner=runner, root=self.export,
                                   key_file=self.key, pid=91)
                self.assertEqual([], runner.calls)
                self.assertEqual([], runner.outputs)
                self.assertEqual([], list(self.export.iterdir()))

    def test_backup_cleanup_refuses_unowned_or_conflicting_targets(self):
        stage=self.export/'.wrong.partial';final=self.export/'wrong'
        with self.assertRaisesRegex(ValueError,'OWNERSHIP_INVALID'):
            release.backup_cleanup_evidence(self.export,
                'openepm-base-20261106T000000Z-10',outcome='failed',
                stage=stage,final=final)
        name='openepm-base-20261106T000000Z-11'
        conflict=self.export/f'.{name}.cleanup.json';conflict.write_text('owned elsewhere')
        with self.assertRaisesRegex(ValueError,'BACKUP_ID_CONFLICT'):
            release.backup(runner=Runner(),root=self.export,
                key_file=self.key,pid=11,
                clock=lambda:datetime(2026,11,6,tzinfo=timezone.utc))
        self.assertEqual('owned elsewhere',conflict.read_text())

    def test_restore_verifies_everything_before_fixed_commands(self):
        runner=Runner();name=release.backup(runner=runner,root=self.export,
            key_file=self.key,pid=11)
        targets=self.restore_targets()
        restore_runner=Runner();release.restore(name,runner=restore_runner,
            root=self.export,key_file=self.key,auxiliary=targets)
        commands=[call[0] for call in restore_runner.calls]
        self.assertEqual(['psql','pg_restore','psql','pg_restore'],commands)
        self.assertIn('RESTORE_ROLE_CONFIGURATION_CONFLICT',restore_runner.calls[0][-1])
        epm_restore = next(call for call in restore_runner.calls
            if call[0]=='pg_restore'
            and any(str(argument).endswith('epm.dump') for argument in call))
        self.assertNotIn('--no-acl', epm_restore)
        self.login_mock.assert_called_once()
        self.assertEqual('protected',targets[0][1].joinpath('tls.key').read_text())
        release.verify(name,runner=restore_runner,root=self.export,
                       key_file=self.key,auxiliary=targets)
        payload=self.export/name/'epm.dump.enc'
        raw=bytearray(payload.read_bytes());raw[-18]^=1;payload.write_bytes(raw)
        untouched=Runner()
        with self.assertRaisesRegex(ValueError,'DIGEST_MISMATCH'):
            release.restore(name,runner=untouched,root=self.export,key_file=self.key,
                            auxiliary=self.restore_targets())
        self.assertEqual([],untouched.calls)

    def test_verify_rejects_missing_runtime_privileges(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=119)
        class NoPrivileges(Runner):
            def output(self,args,*,env=None):
                if 'has_table_privilege' in args[-1]:
                    return '10111'
                return Runner.output(self,args,env=env)
        with self.assertRaisesRegex(ValueError,
                                    'RUNTIME_APPLICATION_READ_PRIVILEGE_MISSING'):
            release.verify(name,runner=NoPrivileges(),root=self.export,
                key_file=self.key,auxiliary=self.restore_targets())

    def test_restore_rejects_nonempty_target_before_decryption(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=12)
        runner=Runner()
        def output(args,*,env=None):return '1' if 'count(*)' in args[-1] else Runner.output(runner,args,env=env)
        runner.output=output
        with self.assertRaisesRegex(ValueError,'TARGET_NOT_EMPTY'):
            release.restore(name,runner=runner,root=self.export,key_file=self.key,
                            auxiliary=self.restore_targets())
        self.assertEqual([],runner.calls)

    def test_restore_rejects_insufficient_owned_staging_before_decryption(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=122)
        with mock.patch.object(release.shutil,'disk_usage',
                               return_value=SimpleNamespace(free=0)), \
                mock.patch.object(release,'decrypt') as decrypt:
            with self.assertRaisesRegex(ValueError,
                                        'STAGING_CAPACITY_INSUFFICIENT'):
                release.restore(name,runner=Runner(),root=self.export,
                    key_file=self.key,auxiliary=self.restore_targets())
        decrypt.assert_not_called()

    def test_empty_target_guard_allows_only_empty_vendor_schema(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=120)
        runner=Runner();targets=self.restore_targets()
        release.restore(name,runner=runner,root=self.export,key_file=self.key,
                        auxiliary=targets)
        guard=next(call[-1] for call in runner.outputs if 'pg_namespace n' in call[-1])
        self.assertIn("d.classid='pg_namespace'::regclass",guard)
        self.assertIn("d.objid=n.oid",guard)
        self.assertIn("e.extname='pg_duckdb'",guard)
        role_bootstrap=next(call[-1] for call in runner.calls
                            if call[0]=='psql' and 'RESTORE_ROLE_CONFIGURATION_CONFLICT' in call[-1])
        for role in release.RESTORE_GROUP_ROLES:
            self.assertIn("'"+role+"'",role_bootstrap)
        self.assertIn('NOLOGIN INHERIT NOSUPERUSER',role_bootstrap)

    def test_bundle_requires_current_identity_payload(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,
            pid=121,identity_mode='bundled')
        value=release.manifest(self.export/name,release.key_from_file(self.key))
        self.assertEqual({'identityMode':'bundled'},
                         value['deployment'])
        self.assertEqual(['control.dump.enc','epm.dump.enc','identity.dump.enc','protected-config.tar.enc'],
            [item['name'] for item in value['payloads']])
        runner=Runner()
        with self.assertRaisesRegex(ValueError,'TARGET_IDENTITY_MODE_INVALID'):
            release.restore(name,runner=runner,root=self.export,key_file=self.key,
                auxiliary=self.restore_targets(),identity_mode='external')
        self.assertEqual([],runner.calls)
        self.assertEqual([],runner.outputs)

    def test_auxiliary_backup_rejects_symlinks_and_restore_rejects_existing_target(self):
        (self.protected/'escape').symlink_to(self.key)
        with self.assertRaisesRegex(ValueError,'AUXILIARY_ENTRY_INVALID'):
            release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=15)
        (self.protected/'escape').unlink()
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=16)
        targets=self.restore_targets();targets[0][1].mkdir(parents=True)
        with self.assertRaisesRegex(ValueError,'AUXILIARY_TARGET_NOT_EMPTY'):
            release.restore(name,runner=Runner(),root=self.export,key_file=self.key,
                            auxiliary=targets)

    def test_auxiliary_never_archives_recovery_key_and_failed_restore_cleans_stages(self):
        forbidden=self.protected/'backup_encryption_key';forbidden.write_bytes(b'x'*32)
        with self.assertRaisesRegex(ValueError,'AUXILIARY_ENTRY_INVALID'):
            release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=17)
        forbidden.unlink()
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=18)
        class BrokenRestore(Runner):
            def run(self,args,*,stdout=None,env=None):
                raise RuntimeError('database restore failed')
        targets=self.restore_targets()
        with self.assertRaisesRegex(RuntimeError,'database restore failed'):
            release.restore(name,runner=BrokenRestore(),root=self.export,
                            key_file=self.key,auxiliary=targets)
        self.assertFalse(targets[0][1].parent.joinpath('.current.restore-partial').exists())
        self.assertFalse(targets[0][1].parent.joinpath('.current.restore-partial').exists())

    def test_standard_secret_tree_excludes_recovery_key_without_losing_other_config(self):
        secrets = self.protected / 'secrets'; secrets.mkdir()
        (secrets / 'backup_encryption_key').write_bytes(b'r' * 32)
        (secrets / 'oidc_client_secret').write_text('retained')
        name = release.backup(runner=Runner(), root=self.export,
                              key_file=self.key, pid=19)
        targets = self.restore_targets()
        release.restore(name, runner=Runner(), root=self.export,
                        key_file=self.key, auxiliary=targets)
        restored = targets[0][1] / 'secrets'
        self.assertFalse((restored / 'backup_encryption_key').exists())
        self.assertEqual('retained', (restored / 'oidc_client_secret').read_text())

    def test_preflight_rejects_future_database_and_wrong_server(self):
        migrations=self.root/'schema';migrations.mkdir()
        for n in range(1,4):(migrations/f'{n:04d}_x.sql').write_text('-- x')
        ledger = migration_ledger(migrations)
        runner=Runner()
        runner.output=lambda args,env=None:(json.dumps(ledger)
            if 'json_agg(' in args[-1] else '180001')
        release.preflight(runner=runner,migrations=migrations)
        runner.output=lambda args,env=None:(json.dumps([*ledger, [4, '0'*64]])
            if 'json_agg(' in args[-1] else '180001')
        with self.assertRaisesRegex(ValueError,'NEWER_THAN_RELEASE'):
            release.preflight(runner=runner,migrations=migrations)
        runner.output=lambda args,env=None:(json.dumps(ledger)
            if 'json_agg(' in args[-1] else '170001')
        with self.assertRaisesRegex(ValueError,'VERSION_UNSUPPORTED'):
            release.preflight(runner=runner,migrations=migrations)

    def test_preflight_checks_every_migration_before_querying_durable_work(self):
        migrations = self.root/'schema'; migrations.mkdir()
        for version in range(1, 4):
            (migrations/f'{version:04d}_x.sql').write_text(f'-- migration {version}\n')
        ledger = migration_ledger(migrations)
        for recorded, expected in (
                (ledger[:2], None),
                ([[1, '0'*64], ledger[1]], 'UPGRADE_MIGRATION_CHAIN_MISMATCH'),
                ([ledger[1]], 'UPGRADE_MIGRATION_CHAIN_MISMATCH'),
                ([], 'UPGRADE_MIGRATION_LEDGER_INVALID')):
            with self.subTest(expected=expected):
                queries = []
                runner = Runner()

                def output(args, env=None):
                    sql = args[-1]
                    queries.append(sql)
                    if 'json_agg(' in sql:
                        return json.dumps(recorded)
                    return '180001'

                runner.output = output
                if expected:
                    with self.assertRaisesRegex(ValueError, '^' + expected + '$'):
                        release.preflight(runner=runner, migrations=migrations)
                    self.assertFalse(any('epm.job' in sql or 'epm.task' in sql for sql in queries))
                else:
                    release.preflight(runner=runner, migrations=migrations)
                self.assertFalse(runner.calls)
        (migrations/'invalid-name.sql').write_text('-- invalid package member')
        runner = Runner()
        with self.assertRaisesRegex(ValueError, '^UPGRADE_MIGRATION_SET_INVALID$'):
            release.preflight(runner=runner, migrations=migrations)
        self.assertEqual([], runner.outputs)

    def test_upgrade_binds_the_exact_target_and_requires_a_complete_final_ledger(self):
        migrations = self.root / 'schema'
        migrations.mkdir()
        (migrations / '0001_source.sql').write_text('-- retained\n')
        (migrations / '0002_target.sql').write_text('-- target\n')
        ledger = migration_ledger(migrations)
        runner = Runner()
        runner.output = lambda args, env=None: (
            json.dumps(ledger[:1]) if 'json_agg(' in args[-1] else '180001')
        with self.assertRaisesRegex(ValueError, '^UPGRADE_MIGRATION_SET_INVALID$') as mismatch:
            release.preflight(runner=runner, migrations=migrations,
                              expected_final_migration='0002_different.sql')
        self.assertEqual(str(mismatch.exception.__cause__), 'MIGRATION_TARGET_DIFFERS_FROM_RELEASE')
        initial_version, initial_digest = release.preflight(
            runner=runner, migrations=migrations, expected_final_migration='0002_target.sql')
        self.assertEqual(1, initial_version)
        self.assertEqual(
            release.canonical_chain_digest([{'version': 1, 'sha256': ledger[0][1]}]),
            initial_digest)
        with self.assertRaisesRegex(ValueError, '^UPGRADE_MIGRATION_CHAIN_MISMATCH$'):
            release._verify_migration_chain(
                runner, self.secrets[0][1], migrations, operation='UPGRADE',
                expected_final_migration='0002_target.sql', require_final=True)
        runner.output = lambda args, env=None: json.dumps(ledger)
        final_version, final_digest = release._verify_migration_chain(
            runner, self.secrets[0][1], migrations, operation='UPGRADE',
            expected_final_migration='0002_target.sql', require_final=True)
        self.assertEqual(2, final_version)
        self.assertNotEqual(initial_digest, final_digest)

    def test_upgrade_observes_database_identity_in_the_same_query_as_the_ledger(self):
        migrations = self.root / 'schema'
        migrations.mkdir()
        (migrations / '0001_source.sql').write_text('-- retained\n')
        ledger = migration_ledger(migrations)
        runner = Runner()

        def observe(args, *, env=None):
            if 'json_agg(' not in args[-1]:
                return runner_output(args, env=env)
            self.assertIn('pg_catalog.pg_control_system()', args[-1])
            self.assertIn('pg_catalog.current_database()', args[-1])
            return json.dumps([DATABASE_IDENTITY, ledger])

        runner_output = runner.output
        runner.output = observe
        version, ledger_digest, database_digest = release.preflight(
            runner=runner, migrations=migrations, bind_database=True)
        self.assertEqual(1, version)
        self.assertEqual(release.canonical_chain_digest([{'version': 1, 'sha256': ledger[0][1]}]),
                         ledger_digest)
        self.assertEqual(release.migration_database_digest(DATABASE_IDENTITY), database_digest)

    def test_preflight_requires_drain_and_classification_of_durable_work(self):
        migrations=self.root/'schema';migrations.mkdir()
        for n in range(1,13):(migrations/f'{n:04d}_x.sql').write_text('-- x')
        runner=Runner()
        def result(value):
            runner.output=lambda args,env=None:(json.dumps(migration_ledger(migrations)) if 'json_agg(' in args[-1]
                else value if 'FROM epm.job' in args[-1] else '180001')
        result('1:0:0:0')
        with self.assertRaisesRegex(ValueError,'REQUIRES_DRAIN'):
            release.preflight(runner=runner,migrations=migrations)
        result('0:1:0:0')
        with self.assertRaisesRegex(ValueError,'REQUIRES_CLASSIFICATION'):
            release.preflight(runner=runner,migrations=migrations)
        result('not-a-count')
        with self.assertRaisesRegex(ValueError,'PROBE_INVALID'):
            release.preflight(runner=runner,migrations=migrations)

        for n in range(13,277):
            (migrations/f'{n:04d}_x.sql').write_text('-- x')
        runner.output=lambda args,env=None:(json.dumps(migration_ledger(migrations)) if 'json_agg(' in args[-1]
            else '1:0:0:0' if 'FROM epm.task' in args[-1] else '180001')
        with self.assertRaisesRegex(ValueError,'REQUIRES_DRAIN'):
            release.preflight(runner=runner,migrations=migrations)

    def test_preflight_checks_the_pending_definition_owner_gate_before_producers_stop(self):
        migrations = release.MIGRATIONS
        ledger = migration_ledger(migrations)
        for current, relation, result, error in (
                (42, None, None, None),
                (43, 'epm.expression_rule_version', '1', 'UPGRADE_DEFINITION_OWNER_0366_REQUIRES_REVIEW'),
                (308, 'epm.expression_rule_definition', '0', None),
                (365, 'epm.expression_rule_definition', 'not-a-flag', 'UPGRADE_DEFINITION_OWNER_0366_PROBE_INVALID'),
                (366, None, None, None)):
            with self.subTest(current=current):
                queries = []
                runner = Runner()

                def output(args, env=None):
                    sql = args[-1]
                    queries.append(sql)
                    if 'json_agg(' in sql:
                        return json.dumps(ledger[:current])
                    if 'definition_kind' in sql or "CASE program->>'function'" in sql:
                        self.assertIsNotNone(relation)
                        self.assertIn('FROM ' + relation, sql)
                        self.assertEqual(current < 308, 'newer.version > rule.version' in sql)
                        return result
                    if 'PRODUCER_0368_AMBIGUOUS_CHILD' in sql:
                        return '0'
                    if 'SELECT concat(' in sql:
                        return '0:0:0:0'
                    return '180001'

                runner.output = output
                if error:
                    with self.assertRaisesRegex(ValueError, '^' + error + '$'):
                        release.preflight(runner=runner, migrations=migrations)
                else:
                    self.assertEqual(current, release.preflight(runner=runner, migrations=migrations)[0])
                self.assertEqual(relation is not None, any("CASE program->>'function'" in sql for sql in queries))
                self.assertFalse(runner.calls)

    def test_preflight_rejects_an_unrecognized_definition_owner_classifier(self):
        migrations = self.root / 'schema'
        migrations.mkdir()
        (migrations / '0366_fixture.sql').write_text(
            "UPDATE epm.expression_rule_definition SET definition_kind="
            "CASE program->>'function' WHEN 'test.rule' THEN 'Rule' ELSE 'Other' END;")
        runner = Runner()
        with self.assertRaisesRegex(ValueError, '^UPGRADE_DEFINITION_OWNER_0366_PROBE_INVALID$'):
            release._check_definition_owner_upgrade(runner, 365, migrations)
        self.assertEqual([], runner.outputs)

    def test_preflight_sees_calculation_impacts_without_an_unsettled_task(self):
        migrations=release.MIGRATIONS
        ledger=migration_ledger(migrations)
        for result, code in (
                ('0:0:0:0', None),
                ('0:0:1:0', 'UPGRADE_CALCULATION_IMPACT_REQUIRES_DRAIN'),
                ('0:0:1:1', 'UPGRADE_CALCULATION_IMPACT_REQUIRES_REVIEW')):
            with self.subTest(code=code):
                runner=Runner()
                def output(args, env=None):
                    sql=args[-1]
                    if 'json_agg(' in sql: return json.dumps(ledger)
                    if 'FROM epm.task' in sql:
                        return result if 'epm.calculation_impact_progress' in sql else '0:0:0:0'
                    return '180001'
                runner.output=output
                if code:
                    with self.assertRaisesRegex(ValueError,'^'+code+'$'):
                        release.preflight(runner=runner,migrations=migrations)
                else:
                    release.preflight(runner=runner,migrations=migrations)

    def test_preflight_inspects_the_pending_producer_migration_without_stopping_the_source(self):
        migrations = release.MIGRATIONS
        ledger = migration_ledger(migrations)
        for current, blocked in ((216, None), (217, 'AMBIGUOUS_CHILD'), (355, None),
                                 (356, 'CURRENT_HEAD_JOB_UNPROVEN'), (367, 'ACTIVE_LEGACY_WORK'),
                                 (368, None)):
            with self.subTest(source=current, blocked=blocked):
                inspected = []
                runner = Runner()

                def output(args, env=None):
                    sql = args[-1]
                    if 'json_agg(' in sql:
                        return json.dumps(ledger[:current])
                    if "CASE program->>'function'" in sql:
                        return '0'
                    if 'PRODUCER_0368_AMBIGUOUS_CHILD' in sql:
                        inspected.append(sql)
                        return 'PRODUCER_0368_' + blocked if blocked else '0'
                    if 'SELECT concat(' in sql:
                        return '0:0:0:0'
                    return '180001'

                runner.output = output
                if blocked:
                    with self.assertRaisesRegex(ValueError, '^UPGRADE_PRODUCER_0368_' + blocked + '$'):
                        release.preflight(runner=runner, migrations=migrations)
                else:
                    self.assertEqual(current, release.preflight(runner=runner, migrations=migrations)[0])
                self.assertEqual(len(inspected), int(217 <= current < 368))
                if inspected:
                    self.assertEqual('calculation_result_state' in inspected[0], current >= 356)
                self.assertFalse(runner.calls)

    def test_manifest_rejects_unknown_fields_and_noncanonical_json(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=13)
        path=self.export/name/'manifest.json';value=json.loads(path.read_text())
        path.chmod(0o600)
        value['extra']=True;path.write_text(json.dumps(value))
        with self.assertRaisesRegex(ValueError,'MANIFEST_INVALID'):
            release.validate_bundle(name,self.export,self.key)

    def test_manifest_authentication_rejects_metadata_tampering(self):
        name=release.backup(runner=Runner(),root=self.export,key_file=self.key,pid=14)
        path=self.export/name/'manifest.json';path.chmod(0o600)
        value=json.loads(path.read_text());value['source']['schemaMigration']='999'
        path.write_bytes(release.canonical(value)+b'\n')
        with self.assertRaisesRegex(ValueError,'AUTHENTICATION_FAILED'):
            release.validate_bundle(name,self.export,self.key)

    def test_restore_verification_rejects_migration_checksum_drift(self):
        migrations=self.root/'migrations';migrations.mkdir()
        (migrations/'0001_first.sql').write_text('-- immutable first')
        runner=Runner()
        runner.output=lambda args,env=None: json.dumps([[1,'0'*64]])
        with self.assertRaisesRegex(ValueError,'MIGRATION_CHAIN_MISMATCH'):
            release.verify_migration_chain(runner,self.secrets[0][1],1,
                                           migrations)


if __name__=='__main__':unittest.main()
