"""Disposable loopback MCP fault: consume one upstream response, deliver none."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import os
import socket
from threading import Event,Lock,Thread
import httpx

class LostAcknowledgement:
    def __init__(self,upstream_port,tool,key,scope,*,upstream_tls=None):
        signed = (os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE')=='1'
                  and scope.get('workspace_id','').startswith('signed-w-')
                  and scope.get('application_id','').startswith('signed-ack-'))
        documentation = (os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE')=='1'
                         and scope.get('workspace_id','').startswith('qual-w-')
                         and scope.get('application_id')=='operating-cube'
                         and upstream_tls is not None)
        if (not (signed or documentation) or type(upstream_port) is not int
                or not 1024<=upstream_port<=65535):
            raise ValueError('Disposable loopback MCP scope required')
        scheme = 'https' if upstream_tls is not None else 'http'
        self.url=f'{scheme}://127.0.0.1:{upstream_port}/mcp'
        self.upstream_tls=upstream_tls if upstream_tls is not None else True
        self.tool,self.key,self.scope=tool,key,scope
        self.attempts=0;self.result=None;self.error=None
        self.completed=Event();self.lock=Lock()

    def matches(self,request):
        if not isinstance(request,dict) or request.get('method')!='tools/call':return False
        params=request.get('params',{});args=params.get('arguments',{})
        request_key=args.get('idempotency_key')
        source_program=args.get('program')
        if (request_key is None and isinstance(source_program,dict)
                and source_program.get('function')=='facts.source.publish'):
            source_arguments=source_program.get('arguments',{})
            if isinstance(source_arguments,dict):
                request_key=source_arguments.get('batchId')
        return (params.get('name')==self.tool and request_key==self.key
            and all(args.get(k)==v for k,v in self.scope.items()))

    def handler(self):
        fault=self
        class Handler(BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def log_message(self,*args):pass
            def do_GET(self):self.send_error(405)
            def do_DELETE(self):self.send_error(405)
            def do_POST(self):
                if self.path!='/mcp':self.send_error(404);return
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=12_000_000:self.send_error(413);return
                body=self.rfile.read(size)
                request=json.loads(body)
                matched=fault.matches(request)
                if matched:
                    with fault.lock:
                        fault.attempts+=1
                        if fault.attempts>1:
                            fault.error='Client retried the deliberately lost acknowledgement'
                            self.send_error(503);return
                try:
                    headers={k:v for k,v in self.headers.items() if k.lower() not in
                        ('host','content-length','connection','transfer-encoding')}
                    with httpx.Client(timeout=40,trust_env=False,verify=fault.upstream_tls) as http:
                        response=http.post(fault.url,content=body,headers=headers)
                    if matched:
                        payload=response.json()
                        result=payload.get('result',{})
                        if response.status_code!=200 or result.get('isError') or not result:
                            error_code=None
                            error_text=None
                            if isinstance(result,dict):
                                structured=result.get('structuredContent')
                                if isinstance(structured,dict):
                                    error_value=structured.get('error')
                                    error_code=(structured.get('code') or
                                        (error_value.get('code')
                                         if isinstance(error_value,dict) else error_value))
                                if error_code is None:
                                    content=result.get('content')
                                    if (isinstance(content,list) and content and
                                            isinstance(content[0],dict)):
                                        raw_text=content[0].get('text','')
                                        if isinstance(raw_text,str):
                                            error_text=raw_text[:500]
                                        try:
                                            decoded=json.loads(raw_text)
                                        except (TypeError,ValueError):
                                            decoded={}
                                        if isinstance(decoded,dict):
                                            error_value=decoded.get('error')
                                            error_code=(decoded.get('code') or
                                                (error_value.get('code')
                                                 if isinstance(error_value,dict)
                                                 else error_value))
                            raise RuntimeError(
                                'Upstream tool result was unsuccessful'
                                f' (HTTP {response.status_code}, code={error_code!r}, '
                                f'detail={error_text!r})')
                        value=result.get('structuredContent')
                        if value is None:value=json.loads(result['content'][0]['text'])
                        with fault.lock:fault.result=value
                        # Observe success only after the real upstream completed.
                        # Send neither status line nor headers/body to the client.
                        self.close_connection=True
                        self.connection.shutdown(socket.SHUT_RDWR)
                        self.connection.close()
                        fault.completed.set()
                        return
                    self.send_response(response.status_code)
                    for key,value in response.headers.items():
                        if key.lower() not in ('content-length','connection','transfer-encoding','content-encoding'):
                            self.send_header(key,value)
                    self.send_header('Content-Length',str(len(response.content)))
                    self.end_headers();self.wfile.write(response.content)
                except Exception as error:
                    if matched:
                        fault.error=(
                            'Lost-ack fixture failed before proving successful upstream completion: '
                            f'{type(error).__name__}: {error}')
                        fault.completed.set()
                    self.close_connection=True
        return Handler

@contextmanager
def lost_ack_proxy(upstream_port,tool,key,scope,*,upstream_tls=None,server_tls=None):
    fault=LostAcknowledgement(upstream_port,tool,key,scope,upstream_tls=upstream_tls)
    server=ThreadingHTTPServer(('127.0.0.1',0),fault.handler());server.daemon_threads=True
    if server_tls is not None:
        server.socket=server_tls.wrap_socket(server.socket,server_side=True)
    thread=Thread(target=lambda:server.serve_forever(poll_interval=.05),daemon=True);thread.start()
    try:yield server.server_port,fault
    finally:
        server.shutdown();server.server_close();thread.join(2)
        if thread.is_alive():raise RuntimeError('Disposable fault listener did not terminate')
