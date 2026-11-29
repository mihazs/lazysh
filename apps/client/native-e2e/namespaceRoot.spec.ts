import {expect,it} from 'vitest';
import {chmod,copyFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {OwnedProcess} from '../../../tests/support/ownedProcess';
import {hostRootEntries} from './fixture';
import {hostRootArguments} from './policy';

// The companion admits a state path only when every ancestor belongs to the user (or root). In a user namespace the host's root-owned `/` reads as unmapped, so the
// namespace needs a root of its own for a local companion to keep state there: the case the bound host root refuses and the native GUI's local companion needs.
const boundHostRoot=['--ro-bind','/','/'];
const sandbox=(root:string[],directory:string,program:string,args:string[],stdin?:string) => {
  const owned=new OwnedProcess('/usr/bin/bwrap',['--unshare-user','--unshare-pid','--die-with-parent',...root,'--proc','/proc','--dev','/dev','--tmpfs','/tmp',
    '--bind',directory,directory,'--',program,...args],directory,{PATH:'/usr/bin:/bin',HOME:join(directory,'home')});
  owned.child.stdin!.end(stdin);
  return owned;
};

it('owns the root of a namespace built from the host entries, where the bound host root reads as unmapped',async()=>{
  const directory=await mkdtemp('/tmp/lazysh-namespace-root-');
  try {
    const uid=String(process.getuid!());
    const owners=async(root:string[])=>(await sandbox(root,directory,'/usr/bin/stat',['-c','%u','/','/tmp']).finish('namespace root owner',10_000)).trim().split('\n');
    expect(await owners(hostRootArguments(await hostRootEntries()))).toEqual([uid,uid]);
    expect((await owners(boundHostRoot))[0]).not.toBe(uid);
  } finally {await rm(directory,{recursive:true,force:true});}
});

it('lets the current-source companion record a hook event and read it back in that namespace, which the bound host root refuses',async()=>{
  const source=process.env.LAZYSH_TEST_AGENT_BIN;
  if(!source?.startsWith('/'))throw new Error('An owned current-source companion binary is required');
  const directory=await mkdtemp('/tmp/lazysh-namespace-root-');
  try {
    await mkdir(join(directory,'home'),{mode:0o700});
    const companion=join(directory,'lazysh-agent');
    await copyFile(source,companion);await chmod(companion,0o700);
    const event=JSON.stringify({hook_event_name:'UserPromptSubmit',session_id:'namespace-root',cwd:join(directory,'home'),prompt:'hello'});
    await expect(sandbox(boundHostRoot,directory,companion,['ingest','--agent','claude'],event).finish('hook in the bound host root',10_000)).rejects.toThrow('exit=1');
    const root=hostRootArguments(await hostRootEntries());
    await sandbox(root,directory,companion,['ingest','--agent','claude'],event).finish('hook in the owned root',10_000);
    const snapshot=JSON.parse(await sandbox(root,directory,companion,['snapshot','--limit','5']).finish('snapshot in the owned root',10_000)) as {sessions:{sessionId:string}[]};
    expect(snapshot.sessions.map(session=>session.sessionId)).toEqual(['namespace-root']);
  } finally {await rm(directory,{recursive:true,force:true});}
});
