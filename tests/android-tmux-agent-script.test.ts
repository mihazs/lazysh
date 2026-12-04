import {expect,test} from 'bun:test';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';

// The Appium (wdio) config runs under Node, which has no `import.meta.dir`; loading this module there used to throw
// "The \"path\" argument must be of type string. Received undefined", so every Appium spec failed before it started.
test('the stand-in agent script path resolves when the module is loaded by Node',async()=>{
  const module=resolve(import.meta.dir,'support/androidTmuxAgent.ts');
  const run=Bun.spawn(['node','-e',`import(${JSON.stringify(module)}).then(m=>console.log(m.reportingAgentScript))`],{stdout:'pipe',stderr:'pipe'});
  const [out,err,code]=await Promise.all([new Response(run.stdout).text(),new Response(run.stderr).text(),run.exited]);
  expect({code,failure:err.includes('ERR_INVALID_ARG_TYPE')}).toEqual({code:0,failure:false});
  const script=out.trim();
  expect(script).toBe(resolve(import.meta.dir,'../apps/client/src-tauri/src/tmux_agent_session_agent.sh'));
  expect(existsSync(script)).toBe(true);
});

// Exercise actual terminal bytes; neither the user's multiplexer nor a provider is involved.
test.skipIf(process.platform!=='linux')('the stand-in handles Escape, stops a held turn, and preserves terminal sequences',async()=>{
  const driver=`import json,os,pty,subprocess,sys,tempfile,time
with tempfile.TemporaryDirectory(prefix='lazysh-owned-agent-') as root:
    log=os.path.join(root,'agent.log')
    master,slave=pty.openpty()
    env={k:v for k,v in os.environ.items() if not k.startswith('HERDR_') and k not in ('TMUX','TMUX_PANE')}
    env['HOME']=root
    child=subprocess.Popen(['/bin/bash',sys.argv[1],os.path.join(root,'session.jsonl'),log,'/bin/true',root,'keys'],stdin=slave,stdout=slave,stderr=slave,env=env,start_new_session=True)
    os.close(slave)
    def rows():
        try:
            with open(log) as f: return f.read().splitlines()
        except FileNotFoundError: return []
    def wait(predicate):
        deadline=time.monotonic()+5
        while time.monotonic()<deadline:
            result=rows()
            if predicate(result): return result
            if child.poll() is not None: raise RuntimeError('owned stand-in exited')
            time.sleep(.01)
        raise RuntimeError('owned stand-in did not produce expected event: '+repr(rows()))
    try:
        wait(lambda x:'READY' in x)
        os.write(master,b'\\x1badd a test\\r')
        wait(lambda x:any(s.startswith('SUBMIT ') for s in x))
        os.write(master,b'\\x1b[200~paste text\\x1b[201~\\r')
        wait(lambda x:len([s for s in x if s.startswith('SUBMIT ')])==2)
        os.write(master,b'\\x1b[Z')
        wait(lambda x:any(s.startswith('MODE ') for s in x))
        os.write(master,b'\\x1b')
        wait(lambda x:sum(s=='INTERRUPT' for s in x)>=2)
        os.write(master,b'hold task\\r')
        wait(lambda x:'HOLD' in x)
        os.write(master,b'\\x1b')
        wait(lambda x:sum(s=='INTERRUPT' for s in x)>=3)
        open(log+'.release','w').close()
        os.write(master,b'next prompt\\r')
        result=wait(lambda x:'SUBMIT next prompt' in x)
        print(json.dumps([s for s in result if s in ('INTERRUPT','HOLD','HOLD_ENDED') or s.startswith(('SUBMIT ','MODE '))]))
    finally:
        child.terminate()
        try: child.wait(timeout=3)
        except subprocess.TimeoutExpired: child.kill();child.wait()
        os.close(master)`;
  const run=Bun.spawn(['python3','-I','-c',driver,resolve(import.meta.dir,'../apps/client/src-tauri/src/tmux_agent_session_agent.sh')],{stdout:'pipe',stderr:'pipe'});
  const [out,err,code]=await Promise.all([new Response(run.stdout).text(),new Response(run.stderr).text(),run.exited]);
  expect({code,err}).toEqual({code:0,err:''});
  expect(JSON.parse(out)).toEqual(['INTERRUPT','SUBMIT add a test','SUBMIT paste text','MODE accept edits on','INTERRUPT','SUBMIT hold task','HOLD','INTERRUPT','SUBMIT next prompt']);
},15_000);
