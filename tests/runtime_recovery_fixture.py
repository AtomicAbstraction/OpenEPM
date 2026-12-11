"""Physical/PITR and portable recovery of a disposable signed EPM stack only."""
from __future__ import annotations
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import time


def qualify(*,base,compose,values,directory,readback,run,service_images,
            technical_readback=None, expected_versions=None):
    if os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE')!='1' or not base[2].startswith('epm-signed-'):
        raise ValueError('Disposable signed project required for recovery qualification')
    from tests.qualified_artifact_fixture import observed_images
    verified_images={}
    # The probe is outside EPM business metadata; all application data was seeded
    # and is read back through the authorized signed application workflow.
    def sql(factory,service,query):return factory('exec','-T',service,'psql','-U','postgres','-Atc',query)
    def wait(factory,service):
        for _ in range(100):
            try:
                factory('exec','-T',service,'pg_isready','-U','postgres','-d','postgres');return
            except RuntimeError:time.sleep(.2)
        raise RuntimeError('Disposable recovery server did not become ready')
    def rejected(factory,*args,reason):
        try:factory(*args)
        except RuntimeError as error:
            if reason not in str(error):raise
            return
        raise AssertionError('Recovery guard did not reject the invalid operation')
    sql(compose,'db',"CREATE TABLE public.epm_runtime_probe(value text PRIMARY KEY); INSERT INTO public.epm_runtime_probe VALUES ('base')")
    output=compose('exec','-T','db','bash','/usr/local/bin/openepm-backup')
    backup=next(line for line in output.splitlines() if re.fullmatch(r'base-[0-9]{8}T[0-9]{6}Z-[0-9]+',line))
    sql(compose,'db',"INSERT INTO public.epm_runtime_probe VALUES ('before-target')")
    target=sql(compose,'db',"SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')")
    sql(compose,'db',"INSERT INTO public.epm_runtime_probe VALUES ('after-target')")
    segment=sql(compose,'db','SELECT pg_walfile_name(pg_current_wal_lsn())')
    sql(compose,'db','SELECT pg_switch_wal()')
    for _ in range(100):
        try:
            compose('exec','-T','db','test','-f','/var/lib/postgresql/wal_archive/'+segment);break
        except RuntimeError:time.sleep(.2)
    else:raise RuntimeError('Disposable WAL segment was not archived')
    compose('--profile','restore-init','run','--rm','recovery-init',backup,target)
    rejected(compose,'--profile','restore-init','run','--rm','recovery-init',backup,target,reason='Recovery refuses nonempty PGDATA')
    compose('--profile','recovery','up','-d','recovery-db');wait(compose,'recovery-db')
    verified_images['physicalDatabase']=observed_images(compose,('recovery-db',),service_images,run=run)
    expected='base,before-target'
    if sql(compose,'recovery-db',"SELECT string_agg(value,',' ORDER BY value) FROM public.epm_runtime_probe")!=expected:
        raise AssertionError('PITR did not stop before the later commit')
    recovery_override=directory/'recovery-router.json'
    credentials={
        'EPM_PG_RUNTIME_DSN':('epm_runtime_login','EPM_PG_RUNTIME_PASSWORD'),
        'EPM_PG_ACCESS_DSN':('epm_access_login','EPM_PG_ACCESS_PASSWORD'),
        'EPM_PG_SECURITY_DSN':('epm_security_login','EPM_PG_SECURITY_PASSWORD')}
    recovery_override.write_text(json.dumps({'services':{'router':{'environment':{
        name:'host=recovery-db port=5432 user='+user+' password='+values[key]+' dbname=postgres'
        for name,(user,key) in credentials.items()}},'workspace':{'environment':{
        'EPM_PG_LIFECYCLE_DSN':'host=recovery-db port=5432 user=epm_lifecycle_login password='+values['EPM_PG_LIFECYCLE_PASSWORD']+' dbname=postgres',
        'EPM_PG_SECURITY_DSN':'host=recovery-db port=5432 user=epm_security_login password='+values['EPM_PG_SECURITY_PASSWORD']+' dbname=postgres'}},
        'migrate':{'environment':{'EPM_POSTGRES_ADMIN_DSN':
            'host=recovery-db port=5432 user=postgres password='+values['EPM_POSTGRES_PASSWORD']+' dbname=postgres'}}}}))
    recovery_override.chmod(0o600)
    def routed(*args):return run(base+['-f',str(recovery_override),*args])
    routed('--profile','v2','--profile','workspace','up','-d','--no-deps','--force-recreate','router','workspace')
    time.sleep(.5)
    # Poll the actual health endpoint; do not treat a container creation as proof.
    def readers_ready(factory):
        for service,variable in (('router','EPM_PG_RUNTIME_DSN'),('workspace','EPM_PG_LIFECYCLE_DSN')):
            identity=factory('ps','-q',service)
            for _ in range(100):
                status=run(['docker','inspect','-f','{{.State.Health.Status}}',identity])
                if status=='healthy':break
                if status=='unhealthy':raise RuntimeError('Recovered reader is unhealthy')
                time.sleep(.2)
            else:raise RuntimeError('Recovered reader health timed out')
            environment=json.loads(run(['docker','inspect','-f','{{json .Config.Env}}',identity]))
            if not any(value.startswith(variable+'=host=recovery-db ') for value in environment):
                raise AssertionError('Recovered reader is still bound to source database')
    readers_ready(routed)
    verified_images['physicalReaders']=observed_images(routed,('router','workspace'),service_images,run=run)
    if technical_readback:technical_readback(routed,'recovery-db')
    asyncio.run(readback())
    compose('--profile','v2','--profile','workspace','stop','router','workspace')
    compose('--profile','recovery','stop','recovery-db')
    # ``directory`` is created by the caller under its verified Docker-visible
    # Git-common root.  A bundle under a /private/tmp worktree is not visible
    # to Docker Desktop and is materialized as an empty directory instead.
    host_root=directory/'runtime-recovery'
    host_root.mkdir(mode=0o700)
    bundle=host_root/'bundle';bundle.mkdir(mode=0o700);(bundle/'.openepm-host-visible').touch()
    projects=[]
    def factory(suffix,route=False):
        args=list(base);args[2]=base[2]+'-'+suffix
        if route:args+=['-f',str(recovery_override)]
        def invoke(*parts):return run(args+list(parts))
        return invoke
    fresh=factory('portable',True);bad=factory('corrupt')
    projects.extend((fresh,bad))
    try:
        exported=compose('--profile','backup-transfer','run','--rm','-v',str(bundle)+':/bundle',
            '-e','EPM_BUNDLE_UID='+str(os.getuid()),'-e','EPM_BUNDLE_GID='+str(os.getgid()),'backup-export',backup)
        name=next(line for line in exported.splitlines() if re.fullmatch(r'openepm-base-[0-9]{8}T[0-9]{6}Z-[0-9]+',line))
        if not (bundle/name/'SHA256SUMS').is_file():raise AssertionError('Recovery bundle was not host-visible')
        fresh('up','backup-volume-init')
        verified_images['portableVolumeInit']=observed_images(fresh,('backup-volume-init',),service_images,run=run)
        rejected(fresh,'--profile','recovery','run','--rm','--no-deps','recovery-db',reason='Verified recovery initialization required')
        fresh('--profile','backup-transfer','run','--rm','-v',str(bundle)+':/bundle:ro','backup-import',name)
        fresh('--profile','restore-init','run','--rm','recovery-init',backup,target)
        fresh('--profile','recovery','up','-d','recovery-db');wait(fresh,'recovery-db')
        verified_images['portableDatabase']=observed_images(fresh,('recovery-db',),service_images,run=run)
        if sql(fresh,'recovery-db',"SELECT string_agg(value,',' ORDER BY value) FROM public.epm_runtime_probe")!=expected:
            raise AssertionError('Portable restored data did not match the PITR target')
        fresh('--profile','v2','--profile','workspace','up','-d','--no-deps','router','workspace')
        readers_ready(fresh)
        verified_images['portableReaders']=observed_images(fresh,('router','workspace'),service_images,run=run)
        if technical_readback:technical_readback(fresh,'recovery-db')
        asyncio.run(readback())
        verification=fresh('--profile','setup','run','--rm','--no-deps','migrate')
        expected_versions=([str(value).zfill(4) for value in expected_versions]
                           if expected_versions is not None
                           else sorted(p.name[:4] for p in
                           (Path(__file__).resolve().parents[1]/'schema/postgres').glob('*.sql')))
        verified_versions=re.findall(r'(?m)^(\d{4}) verified\s*$',verification)
        if verified_versions!=expected_versions or 'applied' in verification:raise AssertionError('Restored migrations were not all verified')
        bad('up','backup-volume-init')
        manifest=bundle/name/'MANIFEST';original=manifest.read_bytes();manifest.write_bytes(original+b'tampered\n')
        rejected(bad,'--profile','backup-transfer','run','--rm','-v',str(bundle)+':/bundle:ro','backup-import',name,
            reason='Recovery bundle manifest does not match')
        manifest.write_bytes(original)
        sums=bundle/name/'SHA256SUMS';original_sums=sums.read_bytes();sums.write_bytes(original_sums+b'bad entry\n')
        rejected(bad,'--profile','backup-transfer','run','--rm','-v',str(bundle)+':/bundle:ro','backup-import',name,
            reason='Recovery bundle checksum manifest is inconsistent')
        sums.write_bytes(original_sums)
        bad('--profile','backup-transfer','run','--rm','--entrypoint','/bin/bash','backup-import','-ec',
            'test -z "$(find /var/lib/postgresql/base_backups /var/lib/postgresql/wal_archive -mindepth 1 -print -quit)"')
        return {'physicalBackupVerified':True,'pitrTarget':target,'beforeTargetPresent':True,'afterTargetAbsent':True,
            'nonemptyRecoveryRejected':True,'uninitializedRecoveryRejected':True,'hostVisibleBundle':True,
            'independentProjectRestore':True,'manifestTamperRejected':True,'checksumTamperRejected':True,
            'rejectedTargetsEmpty':True,'signedApplicationReadbackAfterPitr':True,'signedApplicationReadbackAfterPortableRestore':True,
            'migrationChecksumsVerified':len(verified_versions),'verifiedServiceImageIds':verified_images,
            'workspaceReaderBoundToRestoredDatabase':True}
    finally:
        for project in reversed(projects):project('--profile','setup','--profile','v2','--profile','workspace','--profile','recovery',
            '--profile','restore-init','--profile','backup-transfer','down','-v','--remove-orphans')
        shutil.rmtree(host_root)
