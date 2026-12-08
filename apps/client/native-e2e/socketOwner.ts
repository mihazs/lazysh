import {open,readdir,readlink} from 'node:fs/promises';
import type {Socket} from 'node:net';
import {sameIdentity,type OwnedPid} from '../../../tests/support/ownedProcess';
import {listenerInode} from './policy';

function ignoreRetiredProcess(error:unknown):undefined {
  if(!['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code??''))throw error;
}

export async function socketInventory() {
  const file=await open('/proc/net/tcp','r'),buffer=Buffer.alloc(256*1024+1);let length=0;
  try {
    while(length<buffer.length) {
      const {bytesRead}=await file.read(buffer,length,buffer.length-length,null);
      if(!bytesRead)return buffer.subarray(0,length).toString('utf8');
      length+=bytesRead;
    }
    throw new Error('Owned GUI socket inventory bound exceeded');
  } finally {await file.close();}
}

async function ownerOfSocket(inode:string|undefined,members:OwnedPid[]) {
  if(members.length>64)throw new Error('Owned GUI attribution candidate bound exceeded');
  if(!inode||!/^\d+$/.test(inode)||inode==='0')return;
  for(const item of members)try {
    if(!await sameIdentity(item))continue;
    for(const fd of (await readdir(`/proc/${item.pid}/fd`)).slice(0,256)) {
      if(await readlink(`/proc/${item.pid}/fd/${fd}`).catch(ignoreRetiredProcess)!==`socket:[${inode}]`)continue;
      const executable=await readlink(`/proc/${item.pid}/exe`);
      if(await sameIdentity(item))return {identity:item,executable};
    }
  } catch(error) {ignoreRetiredProcess(error);}
}

export async function acceptedConnectionOwner(socket:Socket,ownedMembers:()=>Promise<OwnedPid[]>) {
  const clientPort=socket.remotePort,targetPort=socket.localPort;
  if(clientPort===undefined||targetPort===undefined)return;
  const address=(port:number)=>`0100007F:${port.toString(16).padStart(4,'0').toUpperCase()}`;
  const [table,members]=await Promise.all([socketInventory(),ownedMembers()]);
  const rows=table.split('\n').slice(1).map(line=>line.trim().split(/\s+/)).filter(fields=>fields[1]===address(clientPort)&&fields[2]===address(targetPort)&&fields[3]==='01');
  if(rows.length>1)throw new Error('Ambiguous owned GUI peer socket');
  return ownerOfSocket(rows[0]?.[9],members);
}

export async function listeningConnectionOwner(port:number,ownedMembers:()=>Promise<OwnedPid[]>) {
  const [table,members]=await Promise.all([socketInventory(),ownedMembers()]);
  return ownerOfSocket(listenerInode(table,port),members);
}

export interface PeerEvidence {polls:number;states:string[];inode:'none'|'present';inodeOwner?:{pid:number;executable:string};members:number}

/** Bounded, non-secret receipt for an accepted peer that attribution could not name: re-polls (by ports captured at accept, since the socket may close first) its client-side socket row, then looks for a live process holding the inode. */
export async function peerEvidence(ports:{client?:number;target?:number},ownedMembers:()=>Promise<OwnedPid[]>,polls=5,intervalMs=20):Promise<PeerEvidence> {
  const clientPort=ports.client,targetPort=ports.target;
  const address=(port:number)=>`0100007F:${port.toString(16).padStart(4,'0').toUpperCase()}`;
  const states=new Set<string>();let inode='0',done=0;
  for(;done<polls&&clientPort!==undefined&&targetPort!==undefined;done++) {
    if(done)await new Promise(yes=>setTimeout(yes,intervalMs));
    for(const line of (await socketInventory()).split('\n').slice(1)) {
      const fields=line.trim().split(/\s+/);
      if(fields[1]!==address(clientPort)||fields[2]!==address(targetPort))continue;
      states.add(fields[3]);if(fields[9]&&fields[9]!=='0')inode=fields[9];
    }
  }
  let inodeOwner:PeerEvidence['inodeOwner'];
  if(/^\d+$/.test(inode)&&inode!=='0')for(const entry of (await readdir('/proc')).filter(name=>/^[1-9]\d*$/.test(name)).slice(0,4096)) {
    const found=await readdir(`/proc/${entry}/fd`).then(async fds=>{
      for(const fd of fds.slice(0,256))if(await readlink(`/proc/${entry}/fd/${fd}`).catch(()=>undefined)===`socket:[${inode}]`)return true;
      return false;
    },()=>false);
    if(found){inodeOwner={pid:Number(entry),executable:await readlink(`/proc/${entry}/exe`).catch(()=>'unreadable')};break;}
  }
  return {polls:done,states:[...states].sort(),inode:inode==='0'?'none':'present',inodeOwner,members:(await ownedMembers()).length};
}

export function describePeerEvidence(evidence:PeerEvidence) {
  const owner=evidence.inodeOwner?`pid ${evidence.inodeOwner.pid} ${evidence.inodeOwner.executable}`:'none';
  return `polls=${evidence.polls}; states=${evidence.states.join(',')||'none'}; inode=${evidence.inode}; inodeOwner=${owner}; ownedMembers=${evidence.members}`;
}
