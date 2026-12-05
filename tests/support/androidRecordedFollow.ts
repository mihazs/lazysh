import {appendFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {codexLines,codexRecords,followThread as thread,followTurns as turns} from './recordedConversation';

/** A private mutable source and explicit device-to-host barrier, separate from the immutable corpus. */
export async function androidRecordedFollow(directory:string,nonce:string) {
  const root=join(directory,'recorded-follow'),path=join(root,'follow.jsonl');
  await mkdir(root,{mode:0o700});
  let contents=codexLines(codexRecords(thread,turns.slice(0,2))),step=0,busy=false;
  await writeFile(path,contents,{flag:'wx',mode:0o600});
  const server=createServer(socket=>{
    let received='';socket.setTimeout(5000,()=>socket.destroy());
    socket.on('error',()=>{});
    socket.on('data',chunk=>{
      received+=chunk.toString('utf8');
      if(received.length>128){socket.destroy();return;}
      if(!received.endsWith('\n'))return;
      if(busy || step>=2 || received!==`${nonce}:${step+1}\n`){socket.destroy();return;}
      busy=true;
      const next=codexLines(codexRecords(thread,[turns[step+2]],false),step+4);
      void appendFile(path,next).then(()=>{contents+=next;step++;socket.end('ok\n');},()=>socket.destroy()).finally(()=>{busy=false;});
    });
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
  const address=server.address();if(!address || typeof address==='string')throw new Error('Owned follow listener unavailable');
  return {metadata:{path,port:address.port,messages:turns.map(({role,text})=>({role,text}))},
    verify:async()=>{if(step!==2 || await readFile(path,'utf8')!==contents)throw new Error('Owned follow source differs');},
    stop:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
