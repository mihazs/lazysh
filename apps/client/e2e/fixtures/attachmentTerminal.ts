import {expect,type Page,test} from '@playwright/test';
import {installNativeBridge} from './nativeBridge';
import {openLocalFromConnections} from './localTerminal';
import {attachmentReceipt} from '../../src/test/attachmentData';
declare global{interface Window{attachmentTerminal:{writes:{sessionId:unknown;data:unknown;steps:unknown;headers:unknown}[];uploads:unknown[];emit:(text:string)=>void};}}

/**
 * One SSH or local terminal. The upload reports
 * `uploadedPath`, or `/tmp/lazysh/<name>` when none is given, so specs can
 * check that the client uses the path the host returned.
 */
export async function connectAttachmentTerminal(page:Page,{nonce,uploadedPath,ready,local}:{nonce:string;uploadedPath?:string;ready:string;local?:'supported'|'unsupported'}) {
  await installNativeBridge(page,{reason:'Synthetic attachment terminal fixture',generation:'1',supported:true,enabled:true,nonce});
  await page.addInitScript(({receipt,uploadedPath,local})=>{
    window.attachmentTerminal={writes:[],uploads:[],emit:()=>{}};
    window.nativeFixtureInvoke=async(command,args,options)=>{
      if(command==='list_hosts')return local?[]:[{id:'attachment-host',name:'Attachment fixture',hostname:'fixture.invalid',username:'agent',port:22,transport:'ssh'}];
      if(command==='local_capability')return local
        ? {available:true,targets:[{id:'default',label:'bash',kind:'posix',tools:{attachments:local==='supported'}}]}
        : {available:false,reason:'Synthetic fixture; no host process.'};
      if(command==='transport_capabilities')return {mosh:false,et:false};
      if(command==='has_credentials')return false;
      if(command===(local?'local_connect':'connect')){
        const channel=args.events as {onmessage:(event:unknown)=>void};
        window.attachmentTerminal.emit=text=>channel.onmessage({type:'data',data:[...new TextEncoder().encode(text)]});
        return {sessionId:`${local?'local':'ssh'}:attachment-terminal`};
      }
      if(command===(local?'local_write':'write_stdin')){window.attachmentTerminal.writes.push({sessionId:args.sessionId,data:args.data,steps:args.steps,headers:options?.headers});return;}
      if(['resize','ack_output','disconnect','cancel_credential_auth','local_resize','local_ack','local_disconnect'].includes(command))return;
      if(command==='upload_reserve')return {uploadId:receipt};
      if(command==='upload_file'){window.attachmentTerminal.uploads.push({sessionId:args.sessionId,path:args.path,temporary:args.temporary===true});return {path:uploadedPath??`/tmp/lazysh/${String(args.path).split('/').pop()}`};}
      if(command==='upload_cancel')return {outcome:'unknown_or_settled'};
      if(command.startsWith('plugin:event|'))return 1;
      throw new Error(`Unexpected attachment terminal fixture command: ${command}`);
    };
  },{receipt:attachmentReceipt,uploadedPath,local});
  await page.goto('/');
  if(local)await openLocalFromConnections(page,test.info());
  else await openAttachmentTerminal(page);
  await page.evaluate(ready=>window.attachmentTerminal.emit(ready),ready);
}

/** From the connection list (the drawer on a phone) to the connected fixture terminal; also after a reload. */
export async function openAttachmentTerminal(page:Page) {
  if(test.info().project.name==='phone')await page.getByRole('button',{name:'Open hosts',exact:true}).click();
  await page.getByRole('button',{name:'Connect to Attachment fixture',exact:true}).click();
  await page.getByLabel('Password',{exact:true}).fill('synthetic-owned-fixture');
  await page.getByRole('button',{name:'Connect',exact:true}).click();
  await expect(page.getByLabel('Terminal keys',{exact:true})).toBeVisible();
}
