import {expect,type Locator,type Page} from '@playwright/test';
import {installNativeBridge} from './nativeBridge';
import {tmuxChatBound,tmuxChatSnapshot} from '../../src/test/tmuxChat';
import {opencodeDiscovery,opencodePage,opencodeSession} from '../../src/test/opencodeRecorded';

export type AgentViewOptions={
  /** Restore an attached local tmux session instead of the synthetic SSH host. */
  local?:boolean;
  /** `kimi-code` is read-only records in a pane that runs `kimi-code`, the process name of Kimi Code 2.11.0 and later. */
  agent?:'claude'|'codex'|'opencode'|'gemini'|'grok-acp'|'kimi-code';
  messages:unknown[];
  state?:'working'|'needs_attention'|'done';
  /** The `session` object of the page: model, mode, context and where the agent works. */
  session?:Record<string,unknown>;
  /** The title the agent reported for the session; the header names the session by it. */
  title?:string;
  /** The app theme preference: `forest` (default, dark), `midnight` (dark) or `paper` (light). */
  theme?:'forest'|'midnight'|'paper';
  /** What the recorded turn says the agent is doing; `working` makes the last call of the turn a running one. */
  activity?:'working'|'waiting'|'idle';
  /** Sub-agents, background commands and monitors of the conversation. */
  work?:unknown[];
  /** Messages the agent has not taken yet. */
  queued?:{text:string;timestamp?:string}[];
  /** What the terminal shows once attached (as the pane's output); the shell prompt by default. */
  terminal?:string;
  /** The agent's input box starts with this text, and the terminal then behaves as that box: `clear_input` empties it and `insert` pastes at its end, each redrawing the pane. */
  box?:string;
  /** The whole draft the host proves in a clipped Claude editor (`terminal` draws it); without one the read is refused. */
  clippedDraft?:string;
  /** The box draws this text back whenever it is emptied, as Claude Code draws its suggested next prompt (here plain text, as a screen with no faint cells reads it). */
  suggestion?:string;
  /** The pane redraws this many ms after a key (a slow link), not at once. */
  slow?:number;
  quickOutput?:{receipt:string;text:string;truncated:boolean};
  echoStream?:boolean;
  /** Hold the host's final acknowledgement while the browser reloads. */
  commitDelay?:number;
  /** The pane is the agent's own process (`freshPid`) and reports nothing until `reportFresh` is called, unless it already has (`reported`). */
  fresh?:{pid:number;reported?:boolean};
};
declare global {interface Window {agentViewDesign:{connectionCalls:string[];inputs:{kind:string;input?:{kind:string;text?:string}}[];/** Quick-command calls. The run answers when `finishTab` is called. */tabCalls:{command:string;args:unknown}[];finishTab:()=>void;/** What the fixture's input box holds (`box` option); `typeInTerminal` is a person typing in it in the terminal. */box:string;submitted:string[];watchReady:boolean;typeInTerminal:(text:string)=>void;/** Draws raw terminal output, such as a dialog. */screen:(data:string)=>void;/** Sends a frame down the open live stream, as the companion's watch would. */emit:(frame:unknown)=>void;/** Called with every `tmux_chat` action: a stand-in agent that reacts to the keys the app presses. */onAction?:(action:{kind:string;input?:unknown})=>void;/** The fresh pane's agent reports its conversation, as its hook would. */reportFresh:()=>void;reportPartial:()=>void;watchStarts:number;failReports:(failing:boolean)=>void;/** The pane's process is replaced by another one. */replaceFreshProcess:(pid:number)=>void;/** Another program takes the fresh pane's foreground (no `freshPid`) until called with nothing. */foreground:(program?:string)=>void;paneReads:number}}}
const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310';

/** The real app on a synthetic host: one tmux terminal whose pane a hook report ties to a recorded conversation, shown in the Agent view. */
export async function openAgentView(page:Page,options:AgentViewOptions):Promise<Locator> {
  await installNativeBridge(page,undefined,{codexPages:true});
  await page.addInitScript(({snapshot,bound,reference,options,opencodeDiscovery,opencodePage,opencodeSession})=>{
    const agent=options.agent??'claude',opencode=agent==='opencode',kimi=agent==='kimi-code';
    const kimiPath='/owned/.kimi-code/sessions/work/design-thread/agents/main/wire.jsonl';
    const rule='─'.repeat(30);
    const draw=(text:string)=>`\x1b[2J\x1b[H${(opencode?['','  ┃',...(text?text.split('\n').map(line=>`  ┃  ${line}`):['  ┃']),'  ┃','  ┃  Build · Big Pickle OpenCode',`  ╹${'▀'.repeat(29)}`,'  /owned   ctrl+p commands']:agent==='codex'?['',rule,`› ${text||'\x1b[2mAsk Codex to do anything\x1b[0m'}`,rule,'  gpt-5.4 default · /owned','  ← for agents · ? for shortcuts']:['',rule,...text.split('\n').map((line,index)=>`${index===0?'❯ ':'  '}${line}`),rule,'  ⏵⏵ auto mode on']).join('\r\n')}`;
    let output:(data:string)=>void=()=>{throw new Error('The terminal is not attached yet');};
    const design=window.agentViewDesign={connectionCalls:[],inputs:[],tabCalls:[],finishTab:()=>{},box:options.box??'',submitted:[],watchReady:false,screen:data=>output(data),typeInTerminal:text=>{design.box=text;output(draw(text));},emit:()=>{throw new Error('The live stream is not open yet');},reportFresh:()=>{reported=true;transcript=true;sessionStorage.setItem('fresh-reported','1');},/** The report arrives while the agent has written no transcript yet. */reportPartial:()=>{reported=true;transcript=false;},watchStarts:0,failReports:failing=>{offline=failing;},replaceFreshProcess:pid=>{freshPid=pid;sessionStorage.setItem('fresh-pid',String(pid));},foreground:program=>{editor=program;},paneReads:0};
    let editor:string|undefined;
    // The host outlives a reload of the app: a report or a replaced process stays.
    let reported=!options.fresh||!!options.fresh.reported||!!sessionStorage.getItem('fresh-reported'),transcript=true,freshPid=options.fresh&&Number(sessionStorage.getItem('fresh-pid')??options.fresh.pid),offline=false;
    let connections=0,pageReads=0,staged:string|undefined,watchSequence=0,stagedSealed=false;
    const digestOf=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('');
    // Keep the top bar so the same header shows on a phone and on the desktop project.
    localStorage.setItem('lazysh.show-top-bar.v1','true');
    if(options.theme)localStorage.setItem('lazysh.preferences.v1',JSON.stringify({version:1,appTheme:options.theme}));
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{...(options.local?{local:true}:{hostId:'fixture'}),attached:{kind:'tmux',name:'work'}}]));
    window.nativeFixtureInvoke=async(command,args)=>{
      switch(command) {
        case 'list_hosts':return [{id:'fixture',name:'Fixture',hostname:'fixture.invalid',username:'owner',port:22}];
        case 'local_capability':return options.local?{available:true,reason:'Synthetic local tmux',targets:[{id:'default',label:'sh',tools:{tmux:true,companion:true}}]}:{available:false,reason:'Synthetic Agent view fixture.'};
        case 'apple_status_capability':return {available:false,reason:'Synthetic Agent view fixture.'};
        case 'transport_capabilities':return {mosh:false,et:false};
        case 'has_credentials':return false;
        case 'connect':design.connectionCalls.push(command);return {sessionId:`ssh-${++connections}`};
        case 'local_connect':case 'attach_tmux':{
          design.connectionCalls.push(command);
          if(command==='local_connect' && (!options.local || (args.attach as {kind?:string;name?:string})?.kind!=='tmux' || (args.attach as {name?:string})?.name!=='work'))throw new Error('Unexpected local attachment');
          const session=options.local?'local:12345678-1234-4234-8234-123456789abc':`display-${String(args.name)}`,events=args.events as {onmessage:(event:unknown)=>void};
          output=data=>events.onmessage({type:'data',data:[...new TextEncoder().encode(data)]});
          setTimeout(()=>output(options.box!==undefined?draw(options.box):options.terminal??'$ claude\r\n'));
          return {sessionId:session};
        }
        case 'tmux_chat':{
          const action=args.action as {kind:string;operation?:number;input?:{kind:string;text?:string;start?:boolean;last?:boolean}};
          window.agentViewDesign.inputs.push(action);
          window.agentViewDesign.onAction?.(action);
          if(action.input?.kind==='read_mirrored_prompt'){
            if(!options.clippedDraft)throw {kind:'tmux_chat_screen',message:'Owned fixture cannot prove the draft'};
            design.box=options.clippedDraft;
            return {kind:'delivered',nextOperation:action.operation!+1,draft:design.box};
          }
          if(action.kind==='input' && (options.box!==undefined||options.clippedDraft!==undefined)){
            const redraw=(text:string)=>options.slow?setTimeout(()=>design.typeInTerminal(text),options.slow):design.typeInTerminal(text);
            if(action.input?.kind==='clear_input')redraw(options.suggestion??'');
            // Text typed into the box replaces the suggestion it shows.
            if(action.input?.kind==='insert')redraw((design.box===options.suggestion?'':design.box)+action.input.text);
            if(action.input?.kind==='stage_prompt'){
              if(action.input.start!==(staged===undefined)||stagedSealed)throw {kind:'tmux_chat_stale'};
              staged=(staged??'')+action.input.text;
              if(options.slow)await new Promise(resolve=>setTimeout(resolve,options.slow));
              if(action.input.last){stagedSealed=true;return {kind:'delivered',nextOperation:action.operation!+1,stagedSha256:await digestOf(staged)};}
            }
            if(action.input?.kind==='commit_prompt'){
              const completed=staged,wasSealed=stagedSealed;staged=undefined;stagedSealed=false;
              if(completed===undefined||!wasSealed||design.box)throw {kind:'tmux_chat_screen'};
              const promptSha256=await digestOf(completed);
              design.submitted.push(completed);redraw('');
              if(options.echoStream){
                // The companion keeps its display pages bounded; the digest names the entire persisted prompt.
                const display=completed.length>200_000?`${completed.slice(0,200_000)}\n… [more bytes not shown]`:completed;
                const message={id:`owned-stream-${design.submitted.length}`,role:'user',promptSha256,blocks:[{type:'text',text:display}]};
                options.messages.push(message);
                if(watchSequence)design.emit({type:'delta',gen:1,seq:++watchSequence,upserts:[{id:message.id,rev:1,message}],drops:[]});
              }
              if(options.commitDelay)await new Promise(resolve=>setTimeout(resolve,options.commitDelay));
              return {kind:'delivered',nextOperation:action.operation!+1,promptSha256};
            }
            if(action.input?.kind==='cancel_prompt'){staged=undefined;stagedSealed=false;}
            if(action.input?.kind==='discard_claude_input_step'){
              if(agent!=='claude'||!design.box)throw {kind:'tmux_chat_screen'};
              const lines=design.box.split('\n');
              if(lines.at(-1))lines[lines.length-1]='';else lines.pop();
              redraw(lines.join('\n'));
            }
            if(action.input?.kind==='submit_mirrored_prompt'){
              if(action.input.text!==design.box)throw {kind:'tmux_chat_screen',message:'Owned fixture changed'};
              design.submitted.push(design.box);redraw('');
            }
            if(action.input?.kind==='send'||action.input?.kind==='send_long'){design.submitted.push((design.box===options.suggestion?'':design.box)+action.input.text);redraw('');}
          }
          if(action.kind==='snapshot'){design.paneReads++;return {...snapshot,destination:{...snapshot.destination,paneId:'%3'},...(options.fresh?editor?{paneCommand:editor}:{paneCommand:agent,freshPid}:{}),...(kimi?{paneCommand:'kimi-code'}:{})};}
          if(action.kind==='bind')return bound;
          if(action.kind==='release'){staged=undefined;stagedSealed=false;return {kind:'released'};}
          return {kind:'delivered',nextOperation:action.operation!+1};
        }
        case 'agent_reported_startup':return {schemaVersion:1,status:'missing'};
        case 'agent_snapshot':if(offline)throw new Error('Report read unavailable');if(!reported)return {schemaVersion:1,sessions:[]};return {schemaVersion:1,sessions:[{sessionId:opencode?opencodeSession:'design-thread',agent:agent==='claude'?'Claude Code':opencode?'OpenCode':kimi?'Kimi Code':agent==='gemini'?'Gemini CLI':agent==='grok-acp'?'Grok Build':'Codex',project:'/work/lazysh',...(options.title?{title:options.title}:{}),state:options.state??'working',updatedAt:new Date().toISOString(),summary:'Working on your prompt',paneId:'%3',eventCount:4}]};
        case 'agent_reported_history_reference':if(!transcript)return {schemaVersion:1,sessionId:'design-thread',status:'missing'};return {schemaVersion:1,sessionId:'design-thread',status:'available',reference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'};
        case 'agent_transcripts':if(kimi)return {agent,schemaVersion:1,sessions:[{bytes:1,modifiedAt:'2026-12-01T10:00:00Z',name:'design-thread',path:kimiPath,sessionId:'design-thread'}],truncated:false};if(opencode)return opencodeDiscovery;throw new Error('Unexpected transcript discovery');
        case 'agent_transcript':if(kimi)return {agent,schemaVersion:1,view:'record_stream',nextOffset:1,hasMore:false,truncated:false,messages:options.messages};if(opencode)return {...opencodePage,messages:options.messages};throw new Error('Unexpected transcript read');
        case 'agent_reported_conversation':return {schemaVersion:1,agent,view:'active_branch',nextOffset:0,hasMore:false,session:options.session,...(options.activity?{activity:options.activity}:{}),...(options.work?{work:options.work}:{}),...(options.queued?.length?{queued:options.queued}:{}),messages:options.messages};
        case 'repository_status':return {path:'/work',changes:[{path:'src/app.ts',index:' ',worktree:'M',originalPath:null}]};
        case 'repository_history':return [];
        case 'repository_diff':return {binary:false,patch:'@@ -1 +1 @@\n-a\n+b'};
        case 'read_file':return `text of ${String(args.path)}`;
        case 'list_directory':if(args.path==='/work/src')return [{name:'app.ts',isDir:false,size:3}];return [{name:'src',isDir:true,size:0},{name:'README.md',isDir:false,size:12},{name:'package.json',isDir:false,size:80}];
        case 'terminal_tab_run':window.agentViewDesign.tabCalls.push({command,args});await new Promise<void>(resolve=>{window.agentViewDesign.finishTab=resolve;});return {tab:'@4',...(options.quickOutput?{outputReceipt:options.quickOutput.receipt}:{})};
        case 'terminal_tab_output':
          window.agentViewDesign.tabCalls.push({command,args});
          if(args.receipt!==options.quickOutput?.receipt||!options.quickOutput)throw new Error('Unexpected command output receipt');
          return {text:options.quickOutput.text,truncated:options.quickOutput.truncated};
        case 'terminal_tab_focus':window.agentViewDesign.tabCalls.push({command,args});return undefined;
        case 'agent_approvals':return {schemaVersion:1,requests:[]};
        case 'agent_watch_start':{
          // The companion's live stream: it opens, then carries the whole recorded conversation.
          const events=args.events as {onmessage:(event:unknown)=>void},emit=(frame:unknown)=>events.onmessage({type:'frame',frame});
          if(args.page){
            const id=`page-${++pageReads}`;
            setTimeout(async()=>{
              const target=args.target as {reference:string;agent:string;inlineImages?:boolean};
              emit({type:'hello',mode:'page',protocol:1,agent,limit:100,companion:'fixture'});
              const page=await window.nativeFixtureInvoke('agent_reported_conversation',{sessionId:args.sessionId,...target,window:args.page});
              emit({type:'page',page});
            });
            return id;
          }
          window.agentViewDesign.emit=emit;design.watchStarts++;
          setTimeout(()=>{emit({type:'hello',protocol:1,agent});watchSequence=1;emit({type:'snapshot',gen:1,seq:1,entries:options.messages.map(message=>({id:(message as {id:string}).id,rev:1,message})),...(options.work?{work:options.work}:{}),...(options.activity?{activity:options.activity}:{}),session:options.session});design.watchReady=true;});
          return 'watch-1';
        }
        case 'multiplexer_tree':return {tmuxAvailable:true,herdrAvailable:false,zellijAvailable:false,tools:[{kind:'tmux',version:'3.4',support:'full',missing:[]}],sessions:[]};
        case 'disconnect':case 'local_disconnect':design.connectionCalls.push(command);return;
        case 'resize':case 'ack_output':case 'local_resize':case 'local_ack':case 'cancel_credential_auth':case 'agent_watch_stop':return undefined;
        default:if(command.startsWith('plugin:event|'))return undefined;throw new Error(`Unexpected Agent view fixture command: ${command}`);
      }
    };
  },{snapshot:tmuxChatSnapshot,bound:tmuxChatBound,reference,options,opencodeDiscovery,opencodePage,opencodeSession});
  await page.goto('/');
  const agent=await restoreAgentView(page,options);
  // A conversation with messages has turns; an empty one has its timeline and the composer.
  await expect(options.messages.length?agent.getByRole('region',{name:'Turn',exact:true}).first():agent.getByRole('textbox',{name:'Draft for this terminal'})).toBeVisible();
  return agent;
}

/** Restore the fixture's saved tmux workspace after opening or reloading the app. */
export async function restoreAgentView(page:Page,options?:AgentViewOptions):Promise<Locator>{
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  // A phone has no tab strip: the restored session is the one shown.
  await page.getByRole('tab',{name:options?.local?'Local terminal / work':'Fixture / work',exact:true}).click({timeout:2000}).catch(()=>undefined);
  await page.getByRole('group',{name:'Session view',exact:true}).getByRole('button',{name:'Agent',exact:true}).click();
  return page.getByRole('region',{name:'Agent view',exact:true}).and(page.locator(':visible'));
}

/** Paste through the actual browser clipboard, including text larger than a normal terminal write. */
export async function pasteAgentDraft(page:Page,field:Locator,text:string) {
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.evaluate(value=>navigator.clipboard.writeText(value),text);
  await field.press('Control+V');
  await expect.poll(async()=> (await field.inputValue()).length,{timeout:15000}).toBe(text.length);
}

/** Reads committed storage rather than the editor's optimistic memory. */
export function persistedAgentDraft(page:Page,text:string) {
  return page.evaluate(value=>new Promise<{phase?:string;sha256?:string}|undefined>((resolve,reject)=>{
    const open=indexedDB.open('lazysh-agent-drafts-v1',1);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const transaction=db.transaction('drafts','readonly');
      const request=transaction.objectStore('drafts').get('state');
      let row:{text:string;streamReceipt?:{phase:string;sha256:string}}|undefined;
      request.onsuccess=()=>{row=Object.values(request.result??{}).find(item=>(item as {text:string}).text===value) as typeof row;};
      transaction.onabort=()=>{db.close();reject(transaction.error);};
      transaction.oncomplete=()=>{db.close();resolve(row?row.streamReceipt??{}:undefined);};
    };
  }),text);
}
