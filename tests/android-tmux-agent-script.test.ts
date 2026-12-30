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

const script=resolve(import.meta.dir,'../apps/client/src-tauri/src/tmux_agent_session_agent.sh');
/** Runs the stand-in in a pty with the Python `steps` (it can `wait`, write to `master` and read `log` and `root`) and returns what they printed. */
async function drive(steps:string,report=false,companion='/bin/true') {
  const driver=`import json,os,pty,subprocess,sys,tempfile,time
with tempfile.TemporaryDirectory(prefix='lazysh-owned-agent-') as root:
    log=os.path.join(root,'agent.log')
    master,slave=pty.openpty()
    env={k:v for k,v in os.environ.items() if not k.startswith('HERDR_') and k not in ('TMUX','TMUX_PANE')}
    env['HOME']=root
    env['LC_ALL']='C.UTF-8'
    child=subprocess.Popen(['/bin/bash',sys.argv[1],os.path.join(root,'session.jsonl'),log,sys.argv[2],root,sys.argv[3]],stdin=slave,stdout=slave,stderr=slave,env=env,start_new_session=True)
    os.close(slave)
    def rows():
        try:
            with open(log,errors='replace') as f: return f.read().splitlines()
        except FileNotFoundError: return []
    def wait(predicate):
        deadline=time.monotonic()+5
        while time.monotonic()<deadline:
            result=rows()
            if predicate(result): return result
            if child.poll() is not None: raise RuntimeError('owned stand-in exited')
            time.sleep(.01)
        raise RuntimeError('owned stand-in did not produce expected event: '+repr(rows()))
${steps}    finally:
        child.terminate()
        try: child.wait(timeout=3)
        except subprocess.TimeoutExpired: child.kill();child.wait()
        os.close(master)`;
  const run=Bun.spawn(['python3','-I','-c',driver,script,companion,report?'report':'keys'],{stdout:'pipe',stderr:'pipe'});
  const [out,err,code]=await Promise.all([new Response(run.stdout).text(),new Response(run.stderr).text(),run.exited]);
  expect({code,err}).toEqual({code:0,err:''});
  return JSON.parse(out);
}

// Exercise actual terminal bytes; neither the user's multiplexer nor a provider is involved.
test.skipIf(process.platform!=='linux')('the stand-in handles Escape, stops a held turn, and preserves terminal sequences',async()=>{
  expect(await drive(`    try:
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
`)).toEqual(['INTERRUPT','SUBMIT add a test','SUBMIT paste text','MODE accept edits on','INTERRUPT','SUBMIT hold task','HOLD','INTERRUPT','SUBMIT next prompt']);
},15_000);

test.skipIf(process.platform!=='linux')('the stand-in keeps a split UTF-8 prompt when a timed read returns data',async()=>{
  expect(await drive(`    try:
        wait(lambda x:'READY' in x)
        os.write(master,b'\\x1b[Z')
        wait(lambda x:'MODE accept edits on' in x)
        os.write(master,b'caf\\xc3')
        wait(lambda x:'READ_TIMEOUT other' in x)
        os.write(master,b'\\xa9 layout\\r')
        result=wait(lambda x:any(s.startswith('SUBMIT ') for s in x))
        print(json.dumps([s for s in result if s.startswith(('READ_TIMEOUT ', 'MODE ', 'SUBMIT '))]))
`)).toEqual(['MODE accept edits on','READ_TIMEOUT other','SUBMIT café layout']);
},15_000);

test.skipIf(process.platform!=='linux')('the stand-in queues a prompt typed during a held turn and takes it once the turn ends',async()=>{
  const seen=await drive(`    try:
        wait(lambda x:'READY' in x)
        os.write(master,b'hold the build and queue\\r')
        wait(lambda x:'HOLD' in x)
        os.write(master,b'then run the tests\\r')
        def ops():
            with open(os.path.join(root,'session.jsonl')) as f: return [json.loads(l) for l in f if '"queue-operation"' in l]
        wait(lambda x:'QUEUED then run the tests' in x and ops())
        queued=[(o['operation'],o['content']) for o in ops()]
        submitted=[s for s in rows() if s.startswith('SUBMIT ')]
        open(log+'.release','w').close()
        wait(lambda x:'SUBMIT then run the tests' in x)
        print(json.dumps({'queued':queued,'submittedWhileHeld':submitted,'after':[(o['operation'],o['content']) for o in ops()],'ended':rows().index('HOLD_ENDED')<rows().index('SUBMIT then run the tests')}))
`);
  expect(seen).toEqual({queued:[['enqueue','then run the tests']],submittedWhileHeld:['SUBMIT hold the build and queue'],after:[['enqueue','then run the tests'],['dequeue','then run the tests']],ended:true});
},15_000);

test.skipIf(process.platform!=='linux')('the reporting stand-in records Claude hook exit codes without payloads',async()=>{
  for (const [companion,code] of [['/bin/true',0],['/bin/false',1]] as const) {
    const receipt=await drive(`    try:
        wait(lambda x:'READY' in x)
        os.write(master,b'first question\\r')
        result=wait(lambda x:any(s.startswith('CLAUDE_REPORT_EXIT Stop ') for s in x))
        print(json.dumps([s for s in result if s.startswith('CLAUDE_REPORT_EXIT ')]))
`,true,companion);
    expect(receipt).toEqual(['SessionStart','UserPromptSubmit','Stop'].map(event=>`CLAUDE_REPORT_EXIT ${event} ${code}`));
  }
},15_000);

test.skipIf(process.platform!=='linux')('the stand-in edits a file and records the command it ran on it with its own exit code',async()=>{
  expect(await drive(`    try:
        wait(lambda x:'READY' in x)
        os.write(master,b'change notes\\r')
        wait(lambda x:'CHANGED_NOTES' in x)
        def done():
            with open(os.path.join(root,'session.jsonl')) as f: return 'Changed the notes.' in f.read()
        wait(lambda x:done())
        with open(os.path.join(root,'session.jsonl')) as f: records=[json.loads(l)['message']['content'] for l in f]
        blocks=[b for content in records if isinstance(content,list) for b in content]
        with open(os.path.join(root,'notes.txt')) as f: notes=f.read()
        print(json.dumps({'notes':notes,'tools':[b['name'] for b in blocks if b['type']=='tool_use'],'edit':[b['input'] for b in blocks if b.get('name')=='Edit'][0]['new_string'],'run':[b['content'] for b in blocks if b.get('is_error')]}))
`)).toEqual({notes:'alpha\ngamma\ndelta\n',tools:['TodoWrite','Edit','Bash'],edit:'gamma\ndelta',run:['Exit code 1\n0']});
},15_000);
