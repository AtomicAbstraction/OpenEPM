"""Fixed health/admin entrypoints under real packaged connection stalls."""
import json
import os
import re
import subprocess


def qualify(*,compose):
    if os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE')!='1':
        raise ValueError('Explicit disposable deployment required')
    container=compose('ps','-q','worker')
    if not re.fullmatch(r'[0-9a-f]{12,64}',container):raise ValueError('Expected one disposable worker')
    project=subprocess.check_output(['docker','inspect','-f',
        '{{index .Config.Labels "com.docker.compose.project"}}',container],text=True).strip()
    if not project.startswith('epm-signed-'):raise ValueError('Refusing non-disposable container')
    code=r'''
import json,os,socket,subprocess,sys,time
from pathlib import Path
from threading import Thread,Event
from psycopg.conninfo import make_conninfo,conninfo_to_dict
from scripts.check_postgres_worker_health import main as health
assert health()==0
original=os.environ['EPM_PG_WORKER_DSN']
stop=Event();accepted=Event()
connections=[]
with socket.socket() as listener:
 listener.bind(('127.0.0.1',0));listener.listen();listener.settimeout(.1)
 def serve():
  while not stop.is_set():
   try:connection,_=listener.accept()
   except socket.timeout:continue
   connections.append(connection);accepted.set()
 thread=Thread(target=serve);thread.start()
 stalled=make_conninfo(original,host='127.0.0.1',port=listener.getsockname()[1])
 try:
  os.environ['EPM_PG_WORKER_DSN']=stalled
  before=time.monotonic();assert health()==1
  health_seconds=time.monotonic()-before
  assert accepted.is_set() and health_seconds<4.5
  os.environ['EPM_POSTGRES_ADMIN_DSN']=stalled
  accepted.clear()
  before=time.monotonic()
  command=subprocess.Popen([sys.executable,'-m','scripts.apply_postgres_migrations',
   '--timeout-seconds','1'],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
  output,error=command.communicate(timeout=5)
  admin_seconds=time.monotonic()-before
  assert command.returncode==2
  assert accepted.is_set() and .9<=admin_seconds<3
  assert b'ADMIN_COMMAND_DEADLINE_OUTCOME_UNKNOWN' in error
  assert b'inspect migration/bootstrap state' in error
  password=conninfo_to_dict(original).get('password','')
  assert not password or password.encode() not in output+error
  for entry in Path('/proc').glob('[0-9]*/cmdline'):
   try:parts=entry.read_bytes().split(bytes([0]))
   except (OSError,PermissionError):continue
   if b'epm_core.postgres_admin_execution' in parts:
    assert str(command.pid).encode() not in parts
   if b'epm_core.postgres_service_startup' in parts:
    assert str(os.getpid()).encode() not in parts
 finally:
  os.environ['EPM_PG_WORKER_DSN']=original
  stop.set();thread.join(1)
  for connection in connections:connection.close()
assert health()==0
print(json.dumps({'healthyBeforeAndAfter':True,'connectionStallProbeExitOne':True,
 'healthConnectionStallSeconds':round(health_seconds,3),
 'adminConnectionStallSeconds':round(admin_seconds,3),'adminExitTwoUnknownOutcome':True,
 'credentialsAbsentFromOutput':True,'ownHelpersReaped':True}))
'''
    result=subprocess.run(['docker','exec',container,'python','-c',code],
        capture_output=True,text=True,check=True,timeout=15)
    return json.loads(result.stdout)
