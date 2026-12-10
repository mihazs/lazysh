import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {vi} from 'vitest';
import {SshFixture} from '../../../tests/support/sshFixture';
import {paneIdentity,type PaneProbe} from './tmuxPane';

export const rmuxProbe:PaneProbe={
  command:tag=>`printf 'PANE<%s:%s:${tag}>\\n' "$RMUX_PANE" "$$"\n`,
  identity:paneIdentity,
};

/** Commands address only the fixture's private socket and never start a server. */
export const rmux=(ssh:SshFixture,args:string[])=>ssh.rmuxServer(['-u','-L','default','-N',...args]).finish('owned rmux observation',5000);
export const rmuxClients=async(ssh:SshFixture)=>(await rmux(ssh,['list-clients','-F','#{client_pid}'])).split('\n').filter(Boolean).length;
export const rmuxSocket=(ssh:SshFixture)=>join(ssh.environment!.RMUX_TMPDIR!,`rmux-${process.getuid!()}`,'default');
export const rmuxSocketExists=(ssh:SshFixture)=>lstat(rmuxSocket(ssh)).then(()=>true,(error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return false;throw error;});

/** A foreground server and SSH host with an owned socket, retired together even after recreation. */
export async function ownedRmux() {
  const binary=process.env.LAZYSH_TEST_RMUX;
  if(!binary?.startsWith('/'))throw new Error('The pinned rmux binary (LAZYSH_TEST_RMUX) is required');
  const ssh=await SshFixture.start(undefined,{privateTtyGroup:true,rmuxBinary:binary});
  // rmux resolves the display TTY via /proc; a sibling user namespace cannot see it.
  const server=await ssh.client(true,'exec rmux -u -L default -f /dev/null -D').catch(async error=>{await ssh.stop();throw error;});
  const stop=async()=>{
    try {
      if(await rmuxSocketExists(ssh)) {
        await rmux(ssh,['kill-server']);
        await vi.waitFor(async()=>{if(await rmuxSocketExists(ssh))throw new Error('Owned rmux socket survived cleanup');},{timeout:5000,interval:25});
      }
    } finally {try {await server.stop();} finally {await ssh.stop();}}
  };
  try {
    await vi.waitFor(async()=>{if(!(await lstat(rmuxSocket(ssh))).isSocket())throw new Error('Owned rmux socket unavailable');},{timeout:5000,interval:25});
    if(!await server.liveIdentity())throw new Error('Owned rmux server exited during startup');
    return {ssh,stop};
  } catch(error) {await stop();throw error;}
}
