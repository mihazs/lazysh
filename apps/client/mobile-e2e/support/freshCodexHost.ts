import {execFile} from 'node:child_process';
import {chmod,copyFile,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {HerdrFixture,herdrTools} from '../../../../tests/support/androidHerdr';
import {ownedCodexKey,startOwnedCodexProvider,trustOwnedCodexHook} from './freshCodex';

export const freshCodexFolder='owned-first-codex';
export const freshCodexSession='owned-guard';
const run=promisify(execFile);
const shellLiteral=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";

export async function startFreshCodexHost() {
  const binary=process.env.LAZYSH_TEST_CODEX;
  if(!binary?.startsWith('/'))throw new Error('Fresh Codex needs an absolute path to pinned Codex');
  // Only the `lazysh-managed` build advertises the first-prompt stream; the app attaches to the copy installed for it below.
  const tools=herdrTools('LAZYSH_TEST_HERDR_MANAGED');
  const herdr=await HerdrFixture.start(tools,undefined,false,true);
  const {ssh}=herdr,dir=ssh.directory;
  if(herdr.name!==freshCodexSession){await herdr.stop();throw new Error('Owned managed session identity changed');}
  let provider:Awaited<ReturnType<typeof startOwnedCodexProvider>>|undefined;
  const stop=async()=>{try{await herdr.stop();}finally{await provider?.stop();}};
  try {
    await herdr.installManagedBinary(tools.herdrBinary);
    const home=join(dir,'.codex'),real=join(dir,'real'),folder=join(dir,freshCodexFolder);
    await Promise.all([home,real,folder].map(path=>mkdir(path,{mode:0o700})));
    const executable=join(real,'codex'),hook=join(dir,'owned-prompt-hook.py');
    await copyFile(binary,executable);
    await chmod(executable,0o700);
    const env={...ssh.environment,CODEX_HOME:home,LAZYSH_FIXTURE_KEY:ownedCodexKey,
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',
      NO_PROXY:'127.0.0.1,localhost',LANG:'C.UTF-8'};
    await run('/usr/bin/git',['init','--quiet'],{cwd:folder,env,timeout:5000});
    if((await run(executable,['--version'],{cwd:folder,env,timeout:5000})).stdout.trim()!=='codex-cli 0.175.0')
      throw new Error('Fresh Codex fixture requires version 0.175.0');
    provider=await startOwnedCodexProvider(join(dir,'provider.jsonl'));
    await writeFile(join(home,'config.toml'),'check_for_update_on_startup = false\n'+provider.config,{mode:0o600});
    const command='/usr/bin/python3 '+hook;
    await writeFile(join(home,'hooks.json'),JSON.stringify({hooks:{UserPromptSubmit:[{hooks:[{type:'command',command,timeout:60}]}]}}),{mode:0o600});
    await writeFile(hook,`import hashlib, json, os, pathlib, re, subprocess, sys, time
root = pathlib.Path(${JSON.stringify(dir)})
raw = sys.stdin.buffer.read(1024 * 1024)
payload = json.loads(raw)
pane = os.environ.get('HERDR_PANE_ID', '')
session = payload['session_id']
prompt = payload['prompt'].encode()
if payload['hook_event_name'] != 'UserPromptSubmit' or not re.fullmatch(r'w[0-9]+:p[0-9]+', pane) or not re.fullmatch(r'[0-9a-f-]{36}', session):
    raise RuntimeError('Owned first hook identity unavailable')
def receipt(name, value):
    pending = root / (name + '.pending')
    with pending.open('x') as out:
        json.dump(value, out)
    try:
        os.link(pending, root / name)
    finally:
        pending.unlink()
receipt('first-hook.json', dict(pane=pane, bytes=len(prompt), sha256=hashlib.sha256(prompt).hexdigest()))
deadline = time.monotonic() + 45
while not (root / 'allow-first-report').is_file():
    if time.monotonic() >= deadline:
        raise RuntimeError('Owned first report deadline')
    time.sleep(0.05)
subprocess.run([root / 'bin/lazysh-agent', 'ingest', '--agent', 'codex'], input=raw, check=True, capture_output=True, timeout=6)
subprocess.run([root / 'bin/herdr', '--session', ${JSON.stringify(herdr.name)}, 'pane', 'report-agent-session', pane, '--source', 'herdr:codex',
                '--agent', 'codex', '--agent-session-id', session], check=True, capture_output=True, timeout=6)
snapshot = json.loads(subprocess.run([root / 'bin/lazysh-agent', 'snapshot', '--limit', '16'], check=True, capture_output=True, timeout=6).stdout)
matching = [row for row in snapshot['sessions'] if row.get('sessionId') == session and row.get('paneId') == 'herdr:' + ${JSON.stringify(herdr.name)} + ':' + pane]
correlated = len(matching) == 1
receipt('first-report.json', dict(pane=pane, reported=True, correlated=correlated))
`,{mode:0o600});
    await trustOwnedCodexHook(executable,folder,env,command);
    // The owned copy contains the pinned CLI only, so it runs in the foreground without the daemon.
    const vars=Object.entries(env).filter(([name])=>['CODEX_HOME','LAZYSH_FIXTURE_KEY','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','LANG'].includes(name));
    await writeFile(join(dir,'bin/codex'),`#!/bin/sh
export ${vars.map(([name,value])=>name+'='+shellLiteral(value ?? '')).join(' ')}
exec ${shellLiteral(executable)} --no-daemon "$@"
`,{mode:0o700,flag:'wx'});
    return {ssh,stop};
  } catch(error) {
    await stop().catch(()=>undefined);
    throw error;
  }
}
