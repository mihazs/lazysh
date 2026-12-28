import {expect,test} from 'bun:test';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {networkInterfaces,tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {ownedCodexKey,ownedCodexReply,promptReceipt,startOwnedCodexProvider,trustOwnedCodexHook} from './freshCodex';

const draft='Edited native draft: café 世界';
const run=promisify(execFile);
const binary=process.env.LAZYSH_TEST_CODEX_HOST_PROBE;

async function withOwnedProvider(work:(directory:string,receipt:string,provider:Awaited<ReturnType<typeof startOwnedCodexProvider>>)=>Promise<void>) {
  const directory=await mkdtemp(join(tmpdir(),'lazysh-owned-codex-'));
  const receipt=join(directory,'provider.jsonl');
  const provider=await startOwnedCodexProvider(receipt);
  try {await work(directory,receipt,provider);}
  finally {
    await provider.stop();
    await rm(directory,{recursive:true,force:true});
  }
}

test('the owned Responses endpoint records exact edited text and detects duplicate sends',async()=>{
  await withOwnedProvider(async(_directory,receipt,{baseUrl})=>{
    const input=[{role:'user',content:[{type:'input_text',text:'owned environment context'}]},
      {role:'user',content:[{type:'input_text',text:draft}]}];
    const request=(body:object,key=ownedCodexKey)=>fetch(baseUrl+'/responses',{
      method:'POST',headers:{authorization:'Bearer '+key},body:JSON.stringify(body),
    });
    expect((await request({input},'wrong')).status).toBe(404);
    expect((await request({input:[{role:'user',content:[]}]})).status).toBe(400);
    const titleRequest=await request({input:[{role:'user',content:[{type:'input_text',text:'Generate a concise, single-line task title\n\nUser prompt:\n'+draft}]}],
      text:{format:{type:'json_schema',schema:{required:['title']}}}});
    expect(titleRequest.status).toBe(200);
    expect(await titleRequest.text()).toContain('Owned first prompt');
    const first=await request({input});
    expect(first.status).toBe(200);
    expect(await first.text()).toContain(ownedCodexReply);
    expect((await request({input})).status).toBe(409);
    expect((await readFile(receipt,'utf8')).trimEnd().split('\n').map(line=>JSON.parse(line))).toEqual([
      promptReceipt(draft),promptReceipt(draft),
    ]);
  });
});

test.skipIf(!binary)('normal trust and the private provider work with pinned Codex 0.175.0',async()=>{
  if(!binary?.startsWith('/')||Object.values(networkInterfaces()).flat().some(address=>address&&!address.internal))
    throw new Error('Pinned Codex qualification requires an absolute executable and a loopback-only namespace');
  await withOwnedProvider(async(directory,receipt,{config})=>{
    const codexHome=join(directory,'codex'),hook=join(directory,'observe-hook.py'),captured=join(directory,'hook.json');
    await mkdir(codexHome,{mode:0o700});
    const command='/usr/bin/python3 '+hook;
    const env={HOME:directory,CODEX_HOME:codexHome,PATH:'/usr/bin:/bin',TERM:'xterm-256color',LANG:'C.UTF-8',
      LAZYSH_FIXTURE_KEY:ownedCodexKey};
    expect((await run(binary,['--version'],{env,timeout:5000})).stdout.trim()).toBe('codex-cli 0.175.0');
    await writeFile(hook,'import sys\nwith open('+JSON.stringify(captured)+', "xb") as output: output.write(sys.stdin.buffer.read())\n',{mode:0o600});
    await writeFile(join(codexHome,'hooks.json'),JSON.stringify({hooks:{UserPromptSubmit:[{hooks:[{type:'command',command}]}]}}),{mode:0o600});
    await writeFile(join(codexHome,'config.toml'),config,{mode:0o600});
    await expect(trustOwnedCodexHook(binary,directory,env,command+' wrong')).rejects.toThrow('did not match');
    await trustOwnedCodexHook(binary,directory,env,command);
    const result=Bun.spawn([binary,'exec','--skip-git-repo-check','--json',draft],{cwd:directory,env,stdin:'ignore',stderr:'ignore',timeout:15_000});
    expect(await new Response(result.stdout).text()).toContain(ownedCodexReply);
    expect(await result.exited).toBe(0);
    expect(JSON.parse(await readFile(receipt,'utf8'))).toEqual(promptReceipt(draft));
    expect(JSON.parse(await readFile(captured,'utf8'))).toMatchObject({
      hook_event_name:'UserPromptSubmit',prompt:draft,transcript_path:expect.stringContaining(codexHome),
    });
  });
},35_000);
