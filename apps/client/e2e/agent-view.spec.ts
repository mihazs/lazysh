import {blockingPage,blockingPageNotes,blockingConfirmation,markBlockingOption} from '../src/test/codexBlockingScreens';
import {readFileSync} from 'node:fs';
import {expect,test,type Locator,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';
import {workspaceControl} from './fixtures/workspaceControl';
import {connectHost} from './fixtures/connectHost';
import {fitsWidth} from './fixtures/dialogFit';
import {onAdapter} from './fixtures/terminalState';
import {tmuxChatBound,tmuxChatSnapshot} from '../src/test/tmuxChat';
import {dialogScreen,claudeSignInMethodNarrow,wrappedScreen} from '../src/test/agentDialogScreens';
import {persistedAgentDraft} from './fixtures/agentViewHost';
import {preview} from './fixtures/recorded-images/browser';
import {opencodeDatabase,opencodeDiscovery,opencodePage,opencodeSession} from '../src/test/opencodeRecorded';
import {copilotRecords,droidRecords,kimiRecords,qwenRecords} from '../src/test/recordsOnlyRecorded';

type Fixture={earlier:number;holdEarlier?:Promise<void>;uploads:string[];watchTargets:{kind?:string;path?:string;reference?:string;inlineImages?:boolean;transcriptSessionId?:string}[];/** Every command the page sent, with its arguments as JSON. */ipc:{command:string;args:string}[];listed:string[];queued?:{text:string;timestamp?:string}[];turns:{prompt:string;answer:string}[];typed:string;stdin:string[];inputs:Record<string,unknown>[];attachments:number;state:string;summary?:string;session?:unknown;
  channels:Record<string,{onmessage:(event:unknown)=>void}>;/** Called with every input the guarded terminal accepts, so a test can play the TUI's reaction. */onKeys?:(input:Record<string,unknown>)=>void;polls:number;watchMode:'off'|'stream'|'old';/** What the companion answers to the model list; unset is a companion too old to know the command. */models?:unknown;watch?:{onmessage:(event:unknown)=>void};watchStops:number;
  emit:(frame:unknown)=>void;messages:()=>unknown[]};
declare global {interface Window {approvals:{id:string;decisions:unknown[];gone:boolean};agentView:Fixture;agentViewBase:(command:string)=>{value:unknown}|undefined}}
// The host's transcript path stays on the host: the app only ever holds the companion's opaque reference to it.
const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310';

/** The commands every synthetic host answers the same way; each fixture adds its own on top. */
async function installBaseHost(page:Page) {
  await installNativeBridge(page);
  await page.addInitScript(()=>{
    let connections=0;
    window.agentViewBase=command=>{
      switch(command) {
        case 'list_hosts':return {value:[{id:'fixture',name:'Fixture',hostname:'fixture.invalid',username:'owner',port:22}]};
        case 'local_capability':return {value:{available:false,reason:'Synthetic Agent view fixture.'}};
        case 'transport_capabilities':return {value:{mosh:false,et:false}};
        case 'has_credentials':return {value:false};
        case 'connect':return {value:{sessionId:`ssh-${++connections}`}};
        case 'apple_status_capability':return {value:{available:false,reason:'Synthetic fixture.'}};
        default:return command.startsWith('plugin:event|') || ['resize','ack_output','disconnect','cancel_credential_auth'].includes(command)?{value:undefined}:undefined;
      }
    };
  });
}

/** Two restored tmux terminals; hook reports tie a running Codex conversation to pane %3 of `work` only. */
async function open(page:Page,family:'tmux'|'rmux'='tmux') {
  await installBaseHost(page);
  await page.addInitScript(({snapshot,bound,reference,image,family})=>{
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'fixture',attached:{kind:family,name:'work'}},{hostId:'fixture',attached:{kind:family,name:'other'}}]));
    // A recorded image is attached to the first prompt; it only comes back when the view asked for previews.
    const messages=(images=false)=>fixture.turns.flatMap((turn,index)=>[
      {id:`p${index}`,role:'user',blocks:[{type:'text',text:turn.prompt},...(index===0&&images?[{type:'image',text:'Attachment: view in the host agent terminal',imagePreview:image}]:[])]},
      {id:`t${index}`,role:'assistant',blocks:[{type:'tool_use',name:'shell',text:'ls'}]},
      {id:`a${index}`,role:'assistant',blocks:[{type:'text',text:turn.answer}]},
    ]);
    const fixture:Fixture=window.agentView={earlier:0,turns:[{prompt:'Explain the build',answer:'The build uses Vite.'}],typed:'',stdin:[],inputs:[],attachments:0,state:'working',channels:{},listed:[],uploads:[],watchTargets:[],ipc:[],polls:0,watchMode:'off',watchStops:0,
      emit:frame=>fixture.watch?.onmessage({type:'frame',frame}),messages};
    const encoder=new TextEncoder();
    const echo=(session:string,text:string)=>fixture.channels[session]?.onmessage({type:'data',data:[...encoder.encode(text)]});
    // The synthetic agent answers each submitted prompt; the terminal echoes it once, as a TUI would.
    const submit=(text:string)=>{echo('display-work',`\r\n> ${text}\r\n`);fixture.turns.push({prompt:text,answer:`Answered: ${text}`});};
    window.nativeFixtureInvoke=async(command,args)=>{
      fixture.ipc.push({command,args:JSON.stringify(args??null)});
      const base=window.agentViewBase(command);if(base)return base.value;
      if(command==='attach_tmux' || (family==='rmux' && command==='attach_multiplexer')){
        fixture.attachments++;const session=`display-${String(args.name)}`;
        fixture.channels[session]=args.events as Fixture['channels'][string];
        setTimeout(()=>echo(session,Array.from({length:40},(_,line)=>`${String(args.name)} scrollback ${line+1}\r\n`).join('')+'$ '));
        return {sessionId:session};
      }
      if(command==='tmux_chat'){
        const action=args.action as {kind:string;operation?:number;input?:{kind:string;text?:string}};
        fixture.inputs.push(action);
        if(action.kind==='snapshot')return {...snapshot,...(family==='rmux'?{paneCommand:'codex'}:{}),destination:{...snapshot.destination,paneId:args.sessionId==='display-work'?'%3':'%4'}};
        if(action.kind==='bind')return bound;
        if(action.kind==='release')return {kind:'released'};
        if(action.input)fixture.onKeys?.(action.input);
        if(action.input?.kind==='send' || action.input?.kind==='send_long')submit(action.input.text!);
        return {kind:'delivered',nextOperation:action.operation!+1,...(action.input?.kind==='cycle_mode'?{mode:'acceptEdits'}:{})};
      }
      if(command==='write_stdin'){
        const data=String(args.data);fixture.stdin.push(data);
        for(const key of data){if(key==='\r'){submit(fixture.typed);fixture.typed='';}else{fixture.typed+=key;echo(String(args.sessionId),key);}}
        return;
      }
      // The host stores each upload under /tmp by its file name.
      if(command==='upload_reserve')return {uploadId:'4d1c9ace-94cf-4588-8775-3888061a05bd'};
      if(command==='upload_cancel')return {outcome:'unknown_or_settled'};
      if(command==='upload_file'){fixture.uploads.push(String(args.path));return {path:`/tmp/lazysh-fixture/${String(args.path)}`};}
      // An OpenCode pane keeps its session in one database: the host lists it, and the report names no transcript file.
      const opencode=(window as unknown as {opencodeFixture?:{session:string;database:string;discovery:unknown;page:unknown}}).opencodeFixture;
      // A records-only adapter's pane: the host lists the adapter's records, which name the reported session, and reads them as records.
      const recordsOnly=(window as unknown as {recordsFixture?:{agent:string;adapter:string;session:string;path:string;discovery:unknown;page:unknown}}).recordsFixture;
      // A Codex row mounts the approval dock, which polls the approvals store: nothing is pending in this fixture.
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:opencode?.session??recordsOnly?.session??'codex-thread',agent:opencode?'OpenCode':recordsOnly?.agent??(window as unknown as {reportedAgent?:string}).reportedAgent??'Codex',project:'/work',state:fixture.state,updatedAt:new Date().toISOString(),summary:fixture.summary??'Working on your prompt',paneId:'%3',eventCount:4,...(family==='rmux'?{paneServer:'rmux:default'}:{})}]};
      if(command==='agent_transcripts' && opencode && args.agent==='opencode')return opencode.discovery;
      if(command==='agent_transcripts' && recordsOnly && args.agent===recordsOnly.adapter)return recordsOnly.discovery;
      if(command==='agent_transcript' && recordsOnly){
        if(args.path!==recordsOnly.path || args.agent!==recordsOnly.adapter || args.view!==undefined)throw new Error('Unexpected records read');
        fixture.polls++;return recordsOnly.page;
      }
      if(command==='agent_reported_history_reference' && !opencode && !recordsOnly)return {schemaVersion:1,sessionId:'codex-thread',status:'available',reference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'};
      if(command==='agent_transcript' && opencode){
        if(args.path!==opencode.database || args.agent!=='opencode' || args.view!=='conversation' || args.transcriptSessionId!==opencode.session)throw new Error('Unexpected OpenCode transcript');
        fixture.polls++;return opencode.page;
      }
      if(command==='agent_reported_conversation'){
        if(args.reference!==reference || args.agent!=='codex' || 'path' in args)throw new Error('Unexpected transcript');
        fixture.polls++;
        // Earlier history: `earlier` messages `e0`..`e{n-1}` sit before the newest page, served 20 at a time by `window.before`.
        const before=(args.window as {before?:string}|undefined)?.before;
        if(before){
          await fixture.holdEarlier;
          const end=before.startsWith('e')?Number(before.slice(1)):fixture.earlier,start=Math.max(0,end-20);
          return {schemaVersion:1,agent:'codex',view:'active_branch',nextOffset:0,hasMore:false,truncated:start>0,hasNewer:true,
            messages:Array.from({length:end-start},(_,index)=>({id:`e${start+index}`,role:index%2?'assistant':'user',blocks:[{type:'text',text:`Earlier line ${start+index}`}]}))};
        }
        return {schemaVersion:1,agent:'codex',view:'active_branch',nextOffset:0,hasMore:false,session:fixture.session,...(fixture.earlier?{truncated:true}:{}),...(fixture.queued?.length?{queued:fixture.queued}:{}),messages:messages(args.inlineImages===true)};
      }
      // The synthetic host's `transcript-watch`: off (cannot open), an old companion, or a stream the test drives.
      if(command==='agent_watch_start'){
        if(fixture.watchMode==='off')throw new Error('The channel could not open');
        const events=args.events as {onmessage:(event:unknown)=>void};fixture.watch=events;
        const target=args.target as {inlineImages?:boolean;transcriptSessionId?:string};fixture.watchTargets.push(target);
        setTimeout(()=>{
          if(fixture.watchMode==='old')return events.onmessage({type:'unavailable',reason:'companion_required'});
          // An OpenCode stream carries the messages of its database session.
          const shown=opencode?(opencode.page as {messages:unknown[]}).messages:messages(target.inlineImages===true);
          fixture.emit({type:'hello',protocol:1,agent:opencode?'opencode':'codex'});
          fixture.emit({type:'snapshot',gen:1,seq:1,entries:shown.map(message=>({id:(message as {id:string}).id,rev:1,message}))});
        });
        return 'watch-1';
      }
      if(command==='agent_watch_stop'){fixture.watchStops++;return;}
      if(command==='agent_models_list'){if(!fixture.models)throw new Error("error: unrecognized subcommand 'models'");return fixture.models;}
      if(command==='list_directory'){
        fixture.listed.push(String(args.path));
        return args.path==='/work'?[{name:'src',isDir:true,size:0},{name:'README.md',isDir:false,size:12},{name:'.env',isDir:false,size:1}]:[{name:'app.ts',isDir:false,size:3}];
      }
      if(command==='multiplexer_tree')return family==='rmux'?{tmuxAvailable:false,rmuxAvailable:true,herdrAvailable:false,zellijAvailable:false,tools:[{kind:'rmux',version:'0.11.0',support:'degraded',missing:['history']}],sessions:[]}:{tmuxAvailable:true,herdrAvailable:false,zellijAvailable:false,tools:[{kind:'tmux',version:'3.4',support:'full',missing:[]}],sessions:[]};
      throw new Error(`Unexpected Agent view fixture command: ${command}`);
    };
  },{snapshot:tmuxChatSnapshot,bound:tmuxChatBound,reference,image:preview('regions.png'),family});
  await page.goto('/');
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await page.getByRole('tab',{name:'Fixture / work',exact:true}).click();
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('work scrollback 40');
}
/** A notice stays inside the screen's width, below a modest height, and the page never scrolls sideways. */
async function expectInViewport(page:Page,notice:Locator) {
  const [box,viewport]=await Promise.all([notice.boundingBox(),page.viewportSize()]);
  expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(viewport!.width);expect(box!.height).toBeLessThan(220);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
}
/** Makes the host refuse the next send and sends 'Next step': exactly one notice says the message was not sent. */
async function sendRefused(page:Page,agent:Locator,fixture:'herdrFixture'|'zellijFixture',refusal:unknown) {
  await page.evaluate(({fixture,refusal})=>{(window as unknown as Record<string,{inputError:unknown}>)[fixture].inputError=refusal;},{fixture,refusal});
  await agent.getByRole('textbox',{name:'Draft for this terminal',exact:true}).fill('Next step');
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  const notice=agent.getByRole('alert');
  await expect(notice).toHaveCount(1);await expect(notice).toContainText('Message not sent');
  return notice;
}
const switcher=(page:Page)=>page.getByRole('group',{name:'Session view',exact:true});
const agentView=(page:Page)=>page.getByRole('region',{name:'Agent view',exact:true}).and(page.locator(':visible'));
const terminalText=(page:Page)=>page.locator('.terminal-pane:visible .xterm-rows').innerText();
/** Switches to the Agent view and waits for the bound conversation. */
async function showAgent(page:Page) {
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  return agent;
}
const fixture=(page:Page)=>page.evaluate(()=>({...window.agentView,channels:undefined,watch:undefined,emit:undefined,messages:undefined,holdEarlier:undefined}));

test('keeps the bound empty-conversation editor focused across a failed report read',async({page})=>{
  await open(page);
  await page.evaluate(()=>{
    window.agentView.turns=[];
    const invoke=window.nativeFixtureInvoke;
    const reads={fail:false,swapPane:false,history:false};
    (window as unknown as {draftRecheck:typeof reads}).draftRecheck=reads;
    window.nativeFixtureInvoke=async(command,args)=>{
      if(command===(reads.history?'agent_reported_history_reference':'agent_snapshot')&&reads.fail)throw new Error('Fixture report read failed');
      const result=await invoke(command,args);
      return command==='tmux_chat'&&reads.swapPane&&(args.action as {kind:string})?.kind==='snapshot'
        ? {...result as object,destination:{...(result as typeof tmuxChatSnapshot).destination,paneId:'%4'}}:result;
    };
  });
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  const editor=draftOf(page);
  const send=agent.getByRole('button',{name:'Send to the agent',exact:true});
  await editor.fill('Keep this draft');
  await expect(send).toBeEnabled();
  await editor.evaluate(node=>{
    const field=node as HTMLTextAreaElement;
    field.dataset.recheckOrigin='true';
    field.setSelectionRange(5,5);
  });

  const hold=async(fail:boolean,swapPane=false,history=false)=>page.evaluate(next=>{
    Object.assign((window as unknown as {draftRecheck:object}).draftRecheck,next);
  },{fail,swapPane,history});
  const checking=agent.getByText('Rechecking the conversation. You can keep editing your draft.',{exact:true});
  await hold(true);
  await expect(checking).toBeVisible({timeout:12000});
  await expect(editor).toHaveAttribute('data-recheck-origin','true');
  await expect(editor).toBeFocused();
  expect(await editor.evaluate(node=>(node as HTMLTextAreaElement).selectionStart)).toBe(5);
  await page.keyboard.insertText('all of ');
  await expect(editor).toHaveValue('Keep all of this draft');
  await expect(send).toBeDisabled();
  await editor.press('Control+Enter');
  expect(await typedInputs(page)).toEqual([]);

  await hold(false);
  await expect(send).toBeEnabled({timeout:12000});
  await expect(editor).toHaveAttribute('data-recheck-origin','true');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('Keep all of this draft');

  await hold(true,false,true);
  await expect(checking).toBeVisible({timeout:12000});
  await expect(editor).toHaveAttribute('data-recheck-origin','true');
  await expect(editor).toBeFocused();
  await expect(send).toBeDisabled();
  await hold(true,true,true);
  await expect(editor).toHaveCount(0,{timeout:12000});
  expect(await typedInputs(page)).toEqual([]);
  await hold(false);
  await expect(editor).toHaveValue('Keep all of this draft',{timeout:12000});
  await expect(editor).not.toHaveAttribute('data-recheck-origin','true');
});

test('Transcript returns to the same xterm history position without input or reconnect',async({page})=>{
  await open(page);
  await page.locator('.terminal-pane:visible .xterm').evaluate(node=>node.setAttribute('data-chat-origin',''));
  expect(await onAdapter(page,adapter=>adapter.backend)).toBe('xterm');
  await onAdapter(page,adapter=>adapter.scroll({kind:'lines',delta:-5}));
  const before=await onAdapter(page,adapter=>{const viewport=adapter.viewport();return {viewport,top:adapter.readRows!(viewport.top,1)};});
  expect(before.viewport.following).toBe(false);
  const commands=await fixture(page);
  await (await workspaceControl(page,'Transcript')).click();
  await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
  await page.getByRole('navigation',{name:'Tool navigation'}).getByRole('button',{name:'Return to terminal',exact:true}).click();
  await expect(page.locator('.terminal-pane:visible .xterm[data-chat-origin]')).toHaveCount(1);
  const after=await onAdapter(page,adapter=>{const viewport=adapter.viewport();return {viewport,top:adapter.readRows!(viewport.top,1)};});
  expect(after).toEqual(before);
  const returned=await fixture(page);
  expect({attachments:returned.attachments,stdin:returned.stdin}).toEqual({attachments:commands.attachments,stdin:[]});
  expect(returned.inputs.filter(input=>input.kind==='input')).toEqual([]);
});

for(const narrow of [false,true])for(const short of [false,true])test(`the companion update row in the options menu keeps the ${narrow?'narrow ':''}${short?'short':'regular'} header stable and opens installation by keyboard`,async({page},testInfo)=>{
  test.skip(narrow && testInfo.project.name!=='phone','Narrow phone layout');
  if(short || narrow)await page.setViewportSize({width:narrow?320:page.viewportSize()!.width,height:short?560:844});
  await open(page);
  await page.evaluate(()=>{
    const base=window.agentViewBase;
    const pending=new Promise(resolve=>{(window as Window & {finishNotice?:()=>void}).finishNotice=()=>resolve({version:'1.2.3',available:'1.3.0'});});
    window.agentViewBase=command=>command==='companion_update_notice'?{value:pending}:base(command);
  });
  const agent=await showAgent(page);
  const before=await agent.locator('header').boundingBox();
  expect(before?.height).toBeLessThanOrEqual(short?40:44);
  await page.evaluate(()=>(window as Window & {finishNotice:()=>void}).finishNotice());
  // The header never carries the companion text; the menu does.
  await expect(agent.locator('header').getByText(/Companion 1\.2\.3|Update available/)).toHaveCount(0);
  expect((await agent.locator('header').boundingBox())?.height).toBe(before?.height);
  expect((await agent.locator('.agent-view-heading').boundingBox())!.width).toBeGreaterThanOrEqual(60);
  const optionsButton=agent.getByRole('button',{name:'Agent view options',exact:true});
  await optionsButton.focus();await page.keyboard.press('Enter');
  const options=agent.getByRole('group',{name:'Agent view options'});
  await expect(options.getByText('Companion 1.2.3')).toBeVisible();
  const badge=options.getByRole('button',{name:'Update available: 1.3.0'});
  await expect(badge).toBeVisible();
  const bounds=await badge.evaluate(node=>{const button=node.getBoundingClientRect(),menu=node.parentElement!.getBoundingClientRect();return {left:button.left,right:button.right,from:menu.left,to:menu.right,height:button.height};});
  expect(bounds.left).toBeGreaterThanOrEqual(bounds.from);expect(bounds.right).toBeLessThanOrEqual(bounds.to);expect(bounds.height).toBeGreaterThanOrEqual(44);
  await badge.focus();await expect(badge).toBeFocused();await page.keyboard.press('Enter');
  const install=page.getByRole('group',{name:'Host companion installation'});
  await expect(install).toHaveAttribute('open','');
  await expect(install.getByRole('button',{name:'Update companion'})).toBeFocused();
});

test('switches the same tmux session between Terminal and Agent mid-turn without touching the terminal, and both inputs reach both views',async({page})=>{
  await open(page);
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.locator('.terminal-pane:visible .xterm').evaluate(node=>{node.setAttribute('data-original','');});
  const before=await fixture(page);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(agent.getByRole('region',{name:'Turn',exact:true})).toHaveCount(1);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(agent.locator('header')).toContainText('Codex');await expect(agent.locator('header')).toContainText('Working');
  await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
  // Mid-turn round trip: the same terminal node and scrollback return, nothing reconnects and no byte is written.
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(page.locator('.terminal-pane:visible .xterm[data-original]')).toHaveCount(1);
  expect(await terminalText(page)).toContain('work scrollback 40');
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  const after=await fixture(page);
  expect({attachments:after.attachments,stdin:after.stdin}).toEqual({attachments:before.attachments,stdin:[]});
  // The composer binds to the proven pane by itself; binding is not sending.
  expect(after.inputs.some(input=>input.kind==='input')).toBe(false);expect(after.inputs.some(input=>input.kind==='bind')).toBe(true);

  // A prompt sent from the Agent view reaches the terminal once and becomes a turn in the Agent view.
  await agent.getByRole('textbox',{name:'Draft for this terminal',exact:true}).fill('Add a test');
  await expect(agent.getByRole('button',{name:'Choose terminal destination',exact:true})).toHaveCount(0);
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(agent.getByText('Answered: Add a test',{exact:true})).toBeVisible({timeout:6000});
  await expect(agent.getByRole('region',{name:'Turn',exact:true})).toHaveCount(2);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  expect((await terminalText(page)).split('> Add a test')).toHaveLength(2);
  expect((await fixture(page)).stdin).toEqual([]);

  // A prompt typed in the terminal appears as a new turn in the Agent view within one follow interval.
  await page.locator('.terminal-pane:visible .xterm').click();
  await page.keyboard.type('Typed here');await page.keyboard.press('Enter');
  await expect.poll(async()=>(await fixture(page)).turns.length).toBe(3);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(agent.getByText('Answered: Typed here',{exact:true})).toBeVisible({timeout:6000});
});

test('a bound rmux 0.11 display sends its native Codex prompt through the exact receipt, not raw terminal input',async({page})=>{
  await open(page,'rmux');
  const agent=await showAgent(page);
  const message='owned 界\n'.repeat(700);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill(message);
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect.poll(async()=>(await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([expect.objectContaining({kind:'input',receipt:tmuxChatBound.receipt,operation:1,input:{kind:'send_long',text:message}})]);
  await expect.poll(async()=>(await fixture(page)).turns.length).toBe(2);
  expect((await fixture(page)).stdin).toEqual([]);
  await expect(agent.getByRole('button',{name:'Stage in terminal',exact:true})).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Stop the agent',exact:true})).toHaveCount(0);
});

test('shows an empty chat with its composer for a session with no message yet, and its first prompt appears without reopening',async({page})=>{
  await open(page);
  const top=async()=>(await page.locator('.terminal-pane:visible').boundingBox())!.y;
  const before=await top();
  await page.evaluate(()=>{window.agentView.turns.length=0;});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(agent.getByText('No messages yet',{exact:true})).toBeVisible();
  await expect(agent.getByRole('region',{name:'Last-reported agent sessions'})).toHaveCount(0);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await expect(draft).toBeVisible();
  // With the keyboard up (a short window) the card keeps its title only, so the header and the composer stay on screen.
  const size=page.viewportSize()!;
  await page.setViewportSize({width:size.width,height:420});
  await expect(agent.getByText('No messages yet',{exact:true})).toBeVisible();
  await expect(agent.locator('.agent-empty > p')).toBeHidden();
  const bounds=await agent.boundingBox();
  for(const part of [agent.locator('header'),draft]){const box=(await part.boundingBox())!;expect(box.y).toBeGreaterThanOrEqual(bounds!.y);expect(box.y+box.height).toBeLessThanOrEqual(bounds!.y+bounds!.height+1);}
  await page.setViewportSize(size);
  await draft.fill('First prompt');
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(agent.getByText('Answered: First prompt',{exact:true})).toBeVisible({timeout:6000});
  await expect(agent.getByText('No messages yet',{exact:true})).toHaveCount(0);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(page.locator('.terminal-pane:visible')).toHaveCount(1);
  expect(await top()).toBe(before);
});

test('binds the Codex pane through the companion reference: no host transcript path is received or sent, in the read or the live watch',async({page})=>{
  const agent=await openLive(page,'stream');
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  const {ipc,watchTargets}=await fixture(page);
  const commands=new Set(ipc.map(call=>call.command));
  // The path-taking commands belong to the manual picker; the fixture host would refuse them anyway.
  expect([...commands].filter(command=>['agent_reported_history','agent_transcript'].includes(command))).toEqual([]);
  expect(commands.has('agent_reported_history_reference') && commands.has('agent_reported_conversation')).toBe(true);
  for(const call of ipc.filter(call=>call.command==='agent_reported_conversation'))expect(JSON.parse(call.args)).toMatchObject({agent:'codex',reference});
  expect(watchTargets.length).toBeGreaterThan(0);
  expect(watchTargets.every(target=>target.kind==='reference' && target.reference===reference && target.path===undefined)).toBe(true);
  expect(JSON.stringify(ipc)).not.toMatch(/\.jsonl|\/home\//);
});

test('names what the agent waits for in the header and opens the Agent view from a needs-you notification',async({page})=>{
  await open(page);
  await page.evaluate(()=>{window.agentView.state='needs_attention';window.agentView.summary='AskUserQuestion';});
  // A needs-you notification tap lands on the Agent view of its session, not the terminal.
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lazysh-inbox-open',{detail:{sessionId:'display-work',waiting:true}})));
  const agent=agentView(page);
  await expect(agent.locator('header')).toContainText('Waiting for your answer · ',{timeout:8000});
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
  const bounds=await agent.boundingBox();const header=await agent.locator('header').boundingBox();
  expect(header!.x+header!.width).toBeLessThanOrEqual(bounds!.x+bounds!.width+1);
  // The session list of a terminal without an agent counts the waiting session and names what it waits for.
  await page.getByRole('tab',{name:'Fixture / other',exact:true}).click();
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const list=agentView(page).getByRole('region',{name:'Last-reported agent sessions',exact:true});
  await expect(list.getByRole('status')).toHaveText('1 waiting for you');
  await expect(list.getByRole('button',{name:/Codex · \/work · Waiting for your answer · /})).toBeVisible();
  const row=await list.getByRole('button').first().boundingBox();expect(row!.x+row!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

async function asClaude(page:Page) {
  await page.evaluate(()=>{
    const base=window.nativeFixtureInvoke!;
    window.nativeFixtureInvoke=async(command,args)=>{
      const result=await base(command,command==='agent_reported_conversation'?{...args,agent:'codex'}:args);
      if(command==='agent_snapshot')return {...(result as {sessions:object[]}),sessions:(result as {sessions:object[]}).sessions.map(session=>({...session,agent:'Claude Code',sessionId:'claude-thread'}))};
      if(command==='agent_reported_history_reference')return {...(result as object),sessionId:'claude-thread'};
      if(command==='agent_reported_conversation')return {...(result as object),agent:'claude'};
      return result;
    };
  });
}

/** The pane runs Claude Code, which has one pending permission request (`extra` adds fields, such as `options`). */
async function claudeApproval(page:Page,extra:object={}) {
  await asClaude(page);
  await page.evaluate(extra=>{
    const base=window.nativeFixtureInvoke!;
    window.approvals={id:'11111111-1111-4111-8111-111111111111',decisions:[],gone:false};
    window.nativeFixtureInvoke=async(command,args)=>{
      if(command==='agent_approvals')return {schemaVersion:1,requests:window.approvals.decisions.length||window.approvals.gone?[]:[{id:window.approvals.id,expectedHash:'a'.repeat(64),agent:'claude',sessionId:'claude-thread',project:'/work',paneId:'%3',toolName:'Bash',toolInput:{command:'git push'},options:[],createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300000).toISOString(),...extra}]};
      if(command==='resolve_agent_approval'){window.approvals.decisions.push(args);return {schemaVersion:1,accepted:true};}
      return base(command,args);
    };
  },extra);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const dock=agentView(page).getByRole('region',{name:'Pending approvals',exact:true});
  await expect(dock).toContainText('git push',{timeout:8000});
  return dock;
}
/** An approval is answered through the hook: no key or input reaches the terminal. */
async function expectNoKeys(page:Page,before:Fixture) {
  const after=await fixture(page);
  expect(after.stdin).toEqual(before.stdin);expect(after.inputs.some(input=>input.kind==='input')).toBe(false);
}
const decided=(page:Page)=>page.evaluate(()=>window.approvals.decisions);
const expected={id:'11111111-1111-4111-8111-111111111111',agentSessionId:'claude-thread',paneId:'%3'};

test('answers a Claude permission request from the Agent view through the approval hook and writes no key to the terminal',async({page})=>{
  await open(page);
  const dock=await claudeApproval(page);
  const deny=dock.getByRole('button',{name:'Deny request',exact:true});
  await expect(deny).toBeEnabled();
  const box=await deny.boundingBox();expect(box!.height).toBeGreaterThanOrEqual(36);
  const before=await fixture(page);
  await deny.click();
  await expect(dock).toHaveCount(0);
  expect(await decided(page)).toEqual([expect.objectContaining({...expected,decision:'deny'})]);
  await expectNoKeys(page,before);
});

test('offers the permission updates Claude suggests behind a confirmation that shows the rule',async({page})=>{
  await open(page);
  const options=[
    {type:'addRules',rules:[{toolName:'Bash',ruleContent:'git push:*'}],behavior:'allow',destination:'localSettings'},
    {type:'setMode',mode:'acceptEdits',destination:'session'},
    {type:'setMode',mode:'bypassPermissions',destination:'session'},
  ];
  const dock=await claudeApproval(page,{options});
  const before=await fixture(page);
  // The bypass suggestion is not offered; the others are one tap away from a confirmation, never a default.
  await expect(dock.getByRole('button',{name:/Allow and remember Bash\(git push:\*\)/})).toBeVisible();
  await expect(dock.getByRole('button',{name:/switch to acceptEdits mode/})).toBeVisible();
  await expect(dock.getByRole('button',{name:/bypassPermissions/})).toHaveCount(0);
  await dock.getByRole('button',{name:/Allow and remember Bash\(git push:\*\)/}).click();
  const confirm=dock.getByRole('region',{name:/Allow and remember/});
  await expect(confirm).toContainText('.claude/settings.local.json');
  await expect(confirm.locator('code')).toHaveText('Bash(git push:*)');
  const box=await confirm.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await confirm.getByRole('button',{name:'Cancel',exact:true}).click();
  expect(await decided(page)).toEqual([]);
  await dock.getByRole('button',{name:/Allow and remember Bash\(git push:\*\)/}).click();
  await dock.getByRole('button',{name:'Allow and apply',exact:true}).click();
  await expect(dock).toHaveCount(0);
  expect(await decided(page)).toEqual([expect.objectContaining({...expected,decision:'allow',option:0})]);
  await expectNoKeys(page,before);
});

test('says a Claude permission request was answered in the terminal and sends nothing for the tap that came late',async({page})=>{
  await open(page);
  const dock=await claudeApproval(page);
  const allow=dock.getByRole('button',{name:'Allow this request',exact:true});
  await expect(allow).toBeEnabled();
  await page.evaluate(()=>{window.approvals.gone=true;});
  await allow.click();
  await expect(dock).toContainText('already answered');
  await expect(dock.getByRole('button',{name:'Allow this request',exact:true})).toHaveCount(0);
  expect(await decided(page)).toEqual([]);
});

test('denies a Claude permission request with a message the agent reads',async({page})=>{
  await open(page);
  const dock=await claudeApproval(page);
  await dock.getByRole('button',{name:'Deny with a message',exact:true}).click();
  const send=dock.getByRole('button',{name:'Deny and send message',exact:true});
  await expect(send).toBeDisabled();
  await dock.getByLabel('Message the agent will read').fill('Push to a branch, not main');
  await send.click();
  await expect(dock).toHaveCount(0);
  expect(await decided(page)).toEqual([expect.objectContaining({...expected,decision:'deny',message:'Push to a branch, not main'})]);
});

/** The same pane now runs Claude Code: the base fixture with the agent renamed, optionally already waiting, and its conversation replaced. */
async function claudeHere(page:Page,patch:{state?:string;transcript?:object;as?:{name:string;agent:string;session:string}}={}) {
  await page.evaluate(({state,transcript,as})=>{
    // Claude Code unless `as` names another agent: the name its hooks report, its reader id and its session id.
    const who=as??{name:'Claude Code',agent:'claude',session:'claude-thread'};
    const base=window.nativeFixtureInvoke!;
    window.nativeFixtureInvoke=async(command,args)=>{
      const result=await base(command,command==='agent_reported_conversation'?{...args,agent:'codex'}:args);
      if(command==='agent_snapshot')return {...(result as {sessions:object[]}),sessions:(result as {sessions:object[]}).sessions.map(session=>({...session,agent:who.name,sessionId:who.session,...(state?{state}:{})}))};
      if(command==='agent_reported_history_reference')return {...(result as object),sessionId:who.session};
      if(command==='agent_reported_conversation')return {...(result as object),agent:who.agent,...transcript};
      return result;
    };
  },patch);
}

/** Taps Blue on the open question card: a large target that answers once, and a card that stays inside the screen. */
async function answerBlue(page:Page,card:Locator) {
  const blue=card.getByRole('button',{name:'Blue',exact:true});
  await expect(blue).toBeEnabled();
  expect((await blue.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The choices are drawn once: the buttons, with no second list of the same options above them.
  await expect(card.getByText('Blue',{exact:true})).toHaveCount(1);
  await expect(card.getByRole('listitem')).toHaveCount(2);
  await expect(card.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
  await blue.click();
  await expect(card.getByRole('status')).toContainText('Sent to the terminal');
  const box=await card.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}
/** The open question of `who` (Claude Code unless named) has a card: Blue is tapped once and its digit goes to the pane. */
async function answersOpenQuestion(page:Page,tool:string,as?:{name:string;agent:string;session:string}) {
  await open(page);
  await claudeHere(page,{as,state:'needs_attention',transcript:{activity:'waiting',messages:[
    {id:'p',role:'user',blocks:[{type:'text',text:'Ask me a question'}]},
    {id:'a',role:'assistant',blocks:[{type:'tool_use',id:'q1',name:tool,text:'{}',card:{kind:'question',questions:[{question:'Pick a color',header:'Color',multiple:false,options:[{label:'Red'},{label:'Blue'}]}]}}]}]}});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  const card=agent.getByRole('region',{name:'Question',exact:true});
  await expect(card).toContainText('Pick a color',{timeout:8000});
  // As Codex draws it in a phone's pane: its rows and footer are short enough not to wrap.
  if(as)await drawForm(page,['','','  Question 1/1 (1 unanswered)','  Pick a color','','  › 1. Red','    2. Blue','    3. None of the above','','  tab to add notes | enter to submit answer','  esc to interrupt']);
  else await showQuestionDialog(page,['Pick a color'],[['Red','Blue']],'Color');
  await answerBlue(page,card);
  const fixture=await page.evaluate(()=>window.agentView.inputs);
  expect(fixture.filter(action=>action.kind==='input')).toEqual([expect.objectContaining({input:{kind:'select',option:2,of:2}})]);
  return agent;
}
test('answers the open Claude question with the digit of the chosen option and the pane keeps showing the terminal',async({page})=>{
  await answersOpenQuestion(page,'AskUserQuestion');
});
test('answers the open Codex question card with the digit of the chosen option, which Codex takes as select and submit',async({page})=>{
  const agent=await answersOpenQuestion(page,'request_user_input',{name:'Codex',agent:'codex',session:'codex-thread'});
  // The terminal handoff is not offered next to a card that answers.
  await expect(agent.getByText('This dialog is not recognized yet.')).toHaveCount(0);
});

const colorQuestion={question:'Pick a color',header:'Color',multiple:false,options:[{label:'Red'},{label:'Blue'}]};
const sizeQuestion={question:'Pick a size',multiple:false,options:[{label:'Small'},{label:'Large'}]};
test('shows each recorded Codex answer under its question when the result order differs', async ({page}) => {
  const questions = [{...colorQuestion, id: 'z_color'}, {...sizeQuestion, id: 'a_size'}];
  const result = JSON.stringify({answers: {a_size: {answers: ['26 cm']}, z_color: {answers: ['Blue']}}});
  await open(page);
  await claudeHere(page, {as: {name: 'Codex', agent: 'codex', session: 'codex-thread'}, transcript: {activity: 'idle', messages: [
    {id: 'a', role: 'assistant', blocks: [{type: 'tool_use', id: 'q1', name: 'request_user_input', text: JSON.stringify({questions}),
      card: {kind: 'question', questions: [colorQuestion, sizeQuestion]}}]},
    {id: 'r', role: 'tool', blocks: [{type: 'tool_result', id: 'q1', text: result}]},
  ]}});
  await switcher(page).getByRole('button', {name: 'Agent', exact: true}).click();
  const receipt = agentView(page).getByRole('region', {name: 'Question', exact: true});
  await expect(receipt.getByRole('listitem')).toHaveText([/Pick a color.*Blue/, /Pick a size.*26 cm/]);
  await expect(receipt.getByRole('button', {name: 'Show terminal'})).toHaveCount(0);
});

const askMessages=(questions:object[],result?:string)=>[
  {id:'p',role:'user',blocks:[{type:'text',text:'Ask me a question'}]},
  {id:'a',role:'assistant',blocks:[{type:'tool_use',id:'q1',name:'AskUserQuestion',text:'{}',card:{kind:'question',questions}}]},
  ...(result?[{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:result}]}]:[])];
async function askCard(page:Page,messages:object[],state='needs_attention') {
  await open(page);
  await claudeHere(page,{state,transcript:{activity:'waiting',messages}});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  return agentView(page).getByRole('region',{name:'Question',exact:true});
}
async function openTwoQuestionDialog(page:Page) {
  const questions=[colorQuestion,sizeQuestion];
  const card=await askCard(page,askMessages(questions));
  await showQuestionDialog(page,questions.map(question=>question.question),questions.map(question=>question.options.map(option=>option.label)));
  return card;
}
test('walks a two-question dialog one page at a time and keeps the page already sent as one line',async({page})=>{
  const card=await openTwoQuestionDialog(page);
  await expect(card).toContainText('1 of 3',{timeout:8000});
  await expect(card.getByRole('button',{name:'Small',exact:true})).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Red',exact:true})).toBeEnabled();
  await card.getByRole('button',{name:'Red',exact:true}).click();
  await expect(card).toContainText('2 of 3');
  await expect(card.getByRole('button',{name:'Red',exact:true})).toHaveCount(0);
  await expect(card.getByText('Color: Pick a color Red')).toBeVisible();
  const large=card.getByRole('button',{name:'Large',exact:true});
  await expect(large).toBeEnabled();await large.click();
  await expect.poll(async()=>(await page.evaluate(()=>window.agentView.inputs)).filter(action=>action.kind==='input').map(action=>(action as {input:object}).input))
    .toEqual([{kind:'select',option:1,of:2},{kind:'select',option:2,of:2},{kind:'select',option:1,of:2}]);
  const box=await card.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});
/** Claude Code's tabbed question dialog on the terminal, drawn at a phone's width, that plays the TUI's reaction to the guarded keys: a digit answers
 * and moves on, Left goes back, Right forward, Escape cancels. Every guarded key must carry the page block the screen shows right then, once. */
async function showQuestionDialog(page:Page,titles:string[],options:string[][],singleHeader?:string) {
  await page.evaluate(({titles,options,singleHeader})=>{
    const rule='─'.repeat(32);
    const given:string[]=[];
    let at=0,cancelled=false;
    const rows=():string[]=>{
      if(singleHeader && titles.length===1)return [rule,` ☐ ${singleHeader}`,titles[0],...options[0].map((label,index)=>`${index===0?'❯ ':'  '}${index+1}. ${label}`),'  3. Type something.',rule,'  4. Chat about this','Enter to select · ↑/↓ to','navigate · Esc to cancel'];
      const tabs=`←  ${titles.map((title,index)=>`${index<given.length?'☒':'☐'} ${title.slice(0,5)}`).join('  ')}  ✔ Submit  →`;
      if(at===titles.length)return [rule,tabs,'Review your answers',...titles.flatMap((title,index)=>[` ● ${title}`,`   → ${given[index]}`]),'Ready to submit your answers?','❯ 1. Submit answers','  2. Cancel'];
      return [rule,tabs,title(at),...options[at].map((label,index)=>`${index===0?'❯ ':'  '}${index+1}. ${label}`),'','Enter to select · Esc to cancel'];
    };
    const title=(index:number)=>titles[index];
    const draw=(lines:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${lines.join('\r\n')}`)]});
    const shown=()=>rows().map(row=>row.trimEnd());
    window.agentView.onKeys=input=>{
      if(cancelled)return;
      const seen=input.seen as string[]|undefined;
      if(seen){const screen=shown();const hits=screen.filter((_,start)=>seen.every((row,offset)=>screen[start+offset]===row)).length;if(hits!==1)throw new Error(`guarded key ${input.kind} without its page on screen`);}
      if(input.kind==='select'&&at<titles.length){given[at]=options[at][(input.option as number)-1];at++;}
      else if(input.kind==='back'&&at>0)at--;
      else if(input.kind==='next'&&at<titles.length&&at<given.length)at++;
      else if(input.kind==='dismiss'){cancelled=true;draw(['> ','Question cancelled']);return;}
      draw(rows());
    };
    (window as unknown as {dialogGo:(page:number,answers:string[])=>void}).dialogGo=(to,answers)=>{at=to;given.splice(0,given.length,...answers);draw(rows());};
    draw(rows());
  },{titles,options,singleHeader});
}
const shapeQuestion={question:'Pick a shape',multiple:false,options:[{label:'Round'},{label:'Square'}]};
test('cancels the single Claude question with one guarded Escape without exposing Back or Next',async({page})=>{
  const card=await askCard(page,askMessages([colorQuestion]));
  await showQuestionDialog(page,[colorQuestion.question],[['Red','Blue']],colorQuestion.header);
  const cancel=card.getByRole('button',{name:'Cancel the question',exact:true});
  await expect(cancel).toBeVisible();
  await expect(card.getByRole('button',{name:'Back',exact:true})).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Next',exact:true})).toHaveCount(0);
  await cancel.click();
  await expect(card.getByText(/Cancel sent to the terminal/)).toBeVisible();
  await expect(card.getByRole('button',{name:'Red',exact:true})).toBeDisabled();
  const inputs=await page.evaluate(()=>window.agentView.inputs.filter(action=>action.kind==='input').map(action=>(action as {input:{kind:string}}).input.kind));
  expect(inputs).toEqual(['dismiss']);
});
test('steps back and forward through a three-question dialog and cancels it with a guarded Escape',async({page})=>{
  const questions=[colorQuestion,sizeQuestion,shapeQuestion];
  const card=await askCard(page,askMessages(questions));
  await showQuestionDialog(page,questions.map(question=>question.question),[['Red','Blue'],['Small','Large'],['Round','Square']]);
  await expect(card).toContainText('1 of 4',{timeout:8000});
  await expect(card.getByRole('button',{name:'Back',exact:true})).toHaveCount(0);
  const red=card.getByRole('button',{name:'Red',exact:true});
  await expect(red).toBeEnabled();await red.click();
  await expect(card).toContainText('2 of 4');
  const large=card.getByRole('button',{name:'Large',exact:true});
  await expect(large).toBeEnabled();await large.click();
  await expect(card).toContainText('3 of 4');
  const back=card.getByRole('button',{name:'Back',exact:true});
  await expect(back).toBeEnabled();
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  await back.click();
  await expect(card).toContainText('2 of 4');
  await back.click();
  await expect(card).toContainText('1 of 4');
  await expect(card.getByRole('button',{name:'Back',exact:true})).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Next',exact:true})).toBeVisible();
  await card.getByRole('button',{name:'Next',exact:true}).click();
  await expect(card).toContainText('2 of 4');
  const kinds=async()=>(await page.evaluate(()=>window.agentView.inputs)).filter(action=>action.kind==='input').map(action=>(action as {input:{kind:string}}).input.kind);
  expect(await kinds()).toEqual(['select','select','back','back','next']);
  const box=await card.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await card.getByRole('button',{name:'Cancel the question',exact:true}).click();
  await expect(card.getByText(/Cancel sent to the terminal/)).toBeVisible();
  expect((await kinds()).at(-1)).toBe('dismiss');
});
test('the review page of the terminal lists every answer given, and Back leaves it for the last question',async({page})=>{
  const questions=[colorQuestion,sizeQuestion];
  const card=await askCard(page,askMessages(questions));
  await showQuestionDialog(page,questions.map(question=>question.question),[['Red','Blue'],['Small','Large']]);
  await expect(card).toContainText('1 of 3',{timeout:8000});
  // The person answers both questions in the terminal: the card follows to the review page and lists what the screen shows.
  await page.evaluate(()=>(window as unknown as {dialogGo:(page:number,answers:string[])=>void}).dialogGo(2,['Blue','Large']));
  await expect(card).toContainText('3 of 3');
  await expect(card.getByText('Pick a color → Blue',{exact:true})).toBeVisible();
  await expect(card.getByText('Pick a size → Large',{exact:true})).toBeVisible();
  await expect(card.getByRole('button',{name:'Submit answers',exact:true})).toBeVisible();
  await card.getByRole('button',{name:'Back',exact:true}).click();
  await expect(card).toContainText('2 of 3');
  await expect(card.getByRole('button',{name:'Large',exact:true})).toBeVisible();
});
test('shows the answer the agent recorded, a typed one included, instead of only that one is recorded',async({page})=>{
  const card=await askCard(page,askMessages([colorQuestion],'User has answered your questions: "Pick a color"="Teal".'));
  await expect(card.getByText('Teal',{exact:true})).toBeVisible({timeout:8000});
  await expect(card.getByText(/your answer/)).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(card.getByText('An answer is recorded.')).toHaveCount(0);
  // Nothing is pending any more: the message box is back.
  await expect(agentView(page).getByRole('textbox',{name:'Draft for this terminal',exact:true})).toBeVisible();
});
test('a pending question without live input retains its disabled native options and no terminal handoff',async({page})=>{
  const card=await askCard(page,askMessages([colorQuestion]),'working');
  await expect(card.getByText('Blue',{exact:true})).toHaveCount(1,{timeout:8000});
  await expect(card.getByRole('button',{name:'Blue',exact:true})).toBeDisabled();
  await expect(card.getByRole('textbox',{name:'Or type your own answer'})).toBeDisabled();
  await expect(card.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
  await expect(card.getByText(/Answer in the terminal/)).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
});

test('the question card fits a 360 px phone, also with the keyboard open for the typed answer, and leaves the terminal where it was',async({page})=>{
  await page.setViewportSize({width:360,height:740});
  await open(page);
  const questions=[colorQuestion,{...sizeQuestion,options:[{label:'Small',description:'Fits the narrowest phone screen without scrolling sideways, a_single_unbroken_word_longer_than_the_card_is_wide'},{label:'Large'}]}];
  await claudeHere(page,{state:'needs_attention',transcript:{activity:'waiting',messages:askMessages(questions)}});
  const terminal=page.locator('.terminal-pane:visible');
  const top=(await terminal.boundingBox())!.y;
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Question',exact:true});
  await showQuestionDialog(page,questions.map(question=>question.question),questions.map(question=>question.options.map(option=>option.label)));
  await expect(card).toContainText('1 of 3',{timeout:8000});
  await card.getByRole('button',{name:'Red',exact:true}).click();
  await expect(card).toContainText('2 of 3');
  await expect(card.getByRole('button',{name:'Back',exact:true})).toBeEnabled();
  const other=card.getByRole('textbox',{name:'Or type your own answer'});
  await expect(other).toBeEnabled();await expect(other).not.toBeFocused();
  // The card can be taller than the dock, which scrolls: the dock stays on screen and nothing in it is wider than the phone.
  const dock=page.locator('.agent-dialog-dock:visible');
  const fits=async()=>{
    const view=page.viewportSize()!,box=(await dock.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(view.width);expect(box.y+box.height).toBeLessThanOrEqual(view.height);
    expect(await dock.evaluate(node=>node.scrollWidth<=node.clientWidth&&document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    for(const control of await card.locator('button:visible,input:visible,textarea:visible').all()) {
      const size=(await control.boundingBox())!;
      expect({control:await control.evaluate(node=>node.textContent||node.getAttribute('aria-label')),tall:size.height>=44}).toMatchObject({tall:true});
    }
  };
  await fits();
  await other.focus();
  await page.setViewportSize({width:360,height:420});
  await expect(other).toBeFocused();await expect(other).toBeInViewport({ratio:0.99});
  await fits();
  await page.setViewportSize({width:360,height:740});
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect.poll(async()=>(await terminal.boundingBox())!.y).toBe(top);
});

/** The message box of the open Agent view and the dialog dock that replaces it while the agent has a dialog open. */
const draftOf=(page:Page)=>agentView(page).getByRole('textbox',{name:'Draft for this terminal',exact:true});
/** Every control of the dock is at least 44 px, and the dock stays inside the screen, at any of the sizes a phone has with and without its keyboard. */
async function dockFits(page:Page,dialog:Locator) {
  // Translated coordinates can differ by one floating-point ULP during the entrance; measure the final hit target.
  await dialog.evaluate(async node=>{await Promise.all(node.getAnimations().filter(animation=>animation instanceof CSSAnimation && animation.animationName==='agent-dialog-in').map(animation=>animation.finished));});
  const view=page.viewportSize()!;
  const box=(await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(view.width);expect(box.y+box.height).toBeLessThanOrEqual(view.height);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  for(const control of await dialog.getByRole('button').all()) {
    if(!await control.isVisible())continue;
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
}
test('measures a 44px dialog action after its entrance translation and still rejects a genuinely short action',async({page})=>{
  await page.setViewportSize({width:1280,height:850});
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>
    @keyframes agent-dialog-in {0%,80%{transform:translateY(0.030927835px)}100%{transform:none}}
    section{position:absolute;top:490px;left:50px;animation:agent-dialog-in 1500ms linear forwards}
    button{box-sizing:border-box;height:44px;width:120px;display:block}
    </style><section aria-label="Owned dialog"><button>Action</button></section>`);
  const dialog=page.getByRole('region',{name:'Owned dialog'}),control=dialog.getByRole('button');
  expect(await control.evaluate(node=>getComputedStyle(node).height)).toBe('44px');
  expect((await control.boundingBox())!.height).toBeLessThan(44);
  await dockFits(page,dialog);
  await control.evaluate(node=>node.style.height='43px');
  await expect(dockFits(page,dialog)).rejects.toThrow(/toBeGreaterThanOrEqual/);
});

for(const [width,height] of [[390,844],[390,500],[320,480]]) {
  test(`${width}x${height}: a dialog of the agent replaces the message box until it closes in the terminal, which returns it with the draft and the focus`,async({page})=>{
    await page.setViewportSize({width,height});
    await open(page);await asClaude(page);
    const agent=await showAgent(page);
    const draft=draftOf(page);
    await expect(draft).toBeVisible({timeout:8000});
    await draft.fill('Run the tests');await draft.focus();
    await showDialog(page,1);
    const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
    await expect(dialog.getByRole('heading',{name:'Select model'})).toBeVisible({timeout:8000});
    // The dialog is where the message box was: no text field, no attach, mode or send, and a Stop that stays.
    await expect(draft).toBeHidden();
    await expect(agent.getByRole('button',{name:'Add attachment'})).toBeHidden();
    await expect(agent.getByRole('button',{name:'Send to the agent'})).toBeHidden();
    await expect(dialog.getByRole('button',{name:'Request stop'})).toBeVisible();
    await expect(dialog.getByRole('button',{name:/^Haiku/})).toBeVisible();
    await dockFits(page,dialog);
    // Esc in the terminal closes it: the Agent view follows and the box comes back as it was.
    await page.evaluate(()=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode('\x1b[2J\x1b[H> /model\r\nSet model\r\n$ ')]}));
    await expect(dialog).toHaveCount(0);
    await expect(draft).toBeVisible();await expect(draft).toHaveValue('Run the tests');await expect(draft).toBeFocused();
  });
}
test('a dialog that opens over the full-screen editor takes its place too',async({page})=>{
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  await draftOf(page).fill(Array.from({length:60},(_,line)=>`line ${line+1} of a long prompt`).join('\n'));
  await agent.getByRole('button',{name:'Expand editor'}).click();
  await expect(page.locator('.agent-composer[data-expanded]')).toBeVisible();
  await showDialog(page,1);
  await expect(agent.getByRole('region',{name:'Dialog in the terminal',exact:true}).getByRole('heading',{name:'Select model'})).toBeVisible({timeout:8000});
  await expect(page.locator('.agent-composer[data-expanded]')).toBeHidden();
});
test('a multi-page dialog keeps the message box away through every page, including the review page',async({page})=>{
  const card=await openTwoQuestionDialog(page);
  const draft=draftOf(page);
  await expect(card).toContainText('1 of 3',{timeout:8000});
  await expect(draft).toBeHidden();
  await expect(card.getByRole('button',{name:'Red',exact:true})).toBeEnabled();
  await card.getByRole('button',{name:'Red',exact:true}).click();
  await expect(card).toContainText('2 of 3');await expect(draft).toBeHidden();
  const large=card.getByRole('button',{name:'Large',exact:true});
  await expect(large).toBeEnabled();await large.click();
  await expect(draft).toBeHidden();
});
test('a question offers its own free-text answer and the message box stays away while it is typed',async({page})=>{
  const card=await askCard(page,askMessages([colorQuestion]));
  await showQuestionDialog(page,['Pick a color'],[['Red','Blue']],'Color');
  const other=card.getByRole('textbox',{name:'Or type your own answer'});
  await expect(other).toBeVisible({timeout:8000});
  await expect(other).toHaveAttribute('placeholder','Other…');
  expect((await other.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await other.fill('Teal');await other.press('Enter');
  await expect.poll(async()=>(await page.evaluate(()=>window.agentView.inputs)).filter(action=>action.kind==='input').map(action=>(action as {input:object}).input))
    .toEqual([{kind:'select',option:3,of:3},{kind:'send',text:'Teal'}]);
  await expect(draftOf(page)).toBeHidden();
});

// A conversation-reading agent that is not Claude Code: Terminal and Agent switch without losing the conversation, the unsent draft or the terminal's scrollback, and the one confirmed send is the only byte of input.
for(const {name,agent:agentId,session} of [{name:'Gemini CLI',agent:'gemini',session:'gemini-thread'},{name:'Grok Build',agent:'grok-acp',session:'grok-thread'}])
test(`a ${name} pane binds its conversation, keeps Terminal and Agent switchable and sends a prompt through the confirmed tmux input`,async({page})=>{
  await open(page);
  await claudeHere(page,{as:{name,agent:agentId,session}});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible({timeout:8000});
  await expect(agent.getByText(name,{exact:false}).first()).toBeVisible();
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('Summarise the plan');
  // Terminal and Agent switch without losing the conversation or the unsent draft.
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(draft).toHaveValue('Summarise the plan');
  // On a phone Enter adds a line; the Send button sends.
  if(page.viewportSize()!.width<600)await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  else await draft.press('Enter');
  await expect.poll(async()=>(await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='send')).toEqual([expect.objectContaining({input:{kind:'send',text:'Summarise the plan'},source:expect.objectContaining({agent:agentId,view:'conversation'})})]);
  // The terminal under the Agent view is the same one: its scrollback is there and the view wrote no byte of its own.
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  expect(await terminalText(page)).toContain('work scrollback 40');
  expect((await fixture(page)).stdin).toEqual([]);
  // Nothing else reached the terminal: no key, no dialog answer, only the one confirmed send after its binding.
  expect((await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input && (input as {input:{kind:string}}).input.kind!=='send')).toEqual([]);
});

/** A Claude Code agent in the pane, with the Agent view shown. */
async function showClaudeAgent(page:Page) {
  await open(page);
  await claudeHere(page);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  return agentView(page);
}

test('the mode button sends one Shift+Tab per tap to a Claude pane and names the mode the terminal read back',async({page})=>{
  const agent=await showClaudeAgent(page);
  const button=agent.getByRole('button',{name:'Switch permission mode (Shift+Tab)',exact:true});
  await expect(button).toBeEnabled({timeout:8000});
  const box=(await button.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(36);expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await button.click();
  await expect(agent.getByText('Permission mode: Accept edits',{exact:true})).toBeVisible();
  const inputs=(await fixture(page)).inputs.filter(action=>action.kind==='input');
  expect(inputs).toEqual([expect.objectContaining({operation:1,input:{kind:'cycle_mode'}})]);
});

/** Claude Code answers in the same pane, which has a dialog open on its screen (drawn narrow: a phone terminal is about 45 columns). */
async function showDialog(page:Page,highlighted:number|undefined) {
  await page.evaluate(highlighted=>{
    const rule='─'.repeat(32);
    const names=['Default (recommended)','Opus','Sonnet','Haiku'];
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    const dialog=(at:number)=>[rule,'  Select model','  Pick the model.','',...names.map((name,index)=>`${index===at?'  ❯ ':'    '}${index+1}. ${name}`),'','  Enter to confirm · Esc to cancel'];
    let at=highlighted ?? 0;
    // The TUI reacts to the keys the guarded input delivers: arrows move the highlight, Enter closes the dialog.
    window.agentView.onKeys=input=>{if(input.kind!=='pick')return;if(input.enter)draw(['> /model','Set model','$ ']);else{at+=input.rows as number;draw(dialog(at));}};
    draw(highlighted===undefined?['  Permissions','  Esc to cancel']:dialog(at));
  },highlighted);
}
/** The /model picker card open at Haiku: large targets that fit the screen. Returns the card and the Sonnet option to tap. */
async function modelCard(page:Page,agent:Locator,timeout=10000) {
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:'Select model'})).toBeVisible({timeout});
  await expect(dialog.getByRole('button',{name:/^Haiku/})).toHaveAttribute('aria-current','true');
  const sonnet=dialog.getByRole('button',{name:/^Sonnet/});
  await expect(sonnet).toBeEnabled();
  expect((await sonnet.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  const box=await dialog.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  return {dialog,sonnet};
}
test('answers a list dialog open on the terminal with the keys a person presses, after reading the highlight back',async({page})=>{
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  await showDialog(page,3);
  const {dialog,sonnet}=await modelCard(page,agent);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  await sonnet.click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  const sent=(await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input);
  expect(sent).toEqual([{kind:'pick',rows:-1,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
  // The terminal is untouched by the view switch and shows what the keys did.
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  expect(await terminalText(page)).toContain('Set model');
  expect((await fixture(page)).stdin).toEqual([]);
});

/** Codex (the base fixture's agent) has an approval prompt open, drawn as its TUI draws it at a phone's width. */
test('answers a Codex approval prompt open on the terminal with the keys a person presses, after reading the highlight back',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  await page.evaluate(()=>{
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    const options=['Yes, proceed (y)',"Yes, don't ask again (p)",'No, tell Codex what to do (esc)'];
    const prompt=(at:number)=>['• Running touch note.txt','','','  Would you like to run the following','  command?','','  $ touch note.txt','','',...options.map((name,index)=>`${index===at?'›':' '} ${index+1}. ${name}`),'','  Press enter to confirm or esc to cancel'];
    let at=0;
    window.agentView.onKeys=input=>{if(input.kind!=='pick')return;if(input.enter)draw(['• Ran touch note.txt','  └ (no output)','','› ']);else{at+=input.rows as number;draw(prompt(at));}};
    draw(prompt(at));
  });
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:'Would you like to run the following'})).toBeVisible({timeout:8000});
  await expect(dialog).toContainText('$ touch note.txt');
  await expect(dialog.getByRole('button',{name:/^Yes, proceed/})).toHaveAttribute('aria-current','true');
  const decline=dialog.getByRole('button',{name:/^No, tell Codex/});
  await expect(decline).toBeEnabled();
  const box=await dialog.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  // A choice that keeps a permission rule shows what it keeps first; going back sends nothing.
  await dialog.getByRole('button',{name:/^Yes, don't ask again/}).click();
  const keep=dialog.getByRole('region',{name:'Confirm a choice that is kept',exact:true});
  await expect(keep).toContainText("Yes, don't ask again (p)");
  await keep.getByRole('button',{name:'Back',exact:true}).click();
  await expect(keep).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toHaveLength(before);
  await decline.click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input)).toEqual([{kind:'pick',rows:2,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});

test('picks an option of the open dialog with its digit on a desktop keyboard',async({page},testInfo)=>{
  test.skip(testInfo.project.name==='phone','Hardware digits are covered on desktop.');
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  await showDialog(page,0);
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('button',{name:/^Opus/})).toBeEnabled({timeout:8000});
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  await page.keyboard.press('2');
  await expect(dialog).toHaveCount(0,{timeout:8000});
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input)).toEqual([{kind:'pick',rows:1,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});

test('keeps an unknown dialog native without a terminal handoff or key',async({page})=>{
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  await showDialog(page,undefined);
  const notice=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(notice.getByRole('status')).toHaveText('This dialog is not recognized yet. Waiting for a live update.',{timeout:8000});
  expect(await notice.getByRole('button').allTextContents()).toEqual(['Request stop']);
  await expect(switcher(page).getByRole('button',{name:'Agent',exact:true})).toHaveAttribute('aria-pressed','true');
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toHaveLength(before);
});

/** Codex (the base fixture's agent) asks a request_user_input question, drawn as Codex 0.167.0 draws it at a phone's width (a capture, without the rows
 * that wrap an option's description, which a short terminal would scroll off). */
test('answers a question Codex asks with the keys a person presses and offers no Cancel, since Esc interrupts its turn',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const rows=readFileSync(new URL('../src/test/agentDialogs/codex-question-narrow.txt',import.meta.url),'utf8').split('\n').filter(row=>!/^ {5,}\S/.test(row));
  await page.evaluate(rows=>{
    const draw=(lines:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${lines.join('\r\n')}`)]});
    const at=(index:number)=>rows.map(row=>row.replace(/^( {2}[› ]|    ) ?(\d)\. /,(_,_lead,digit)=>`  ${Number(digit)-1===index?'›':' '} ${digit}. `));
    let current=0;
    window.agentView.onKeys=input=>{if(input.kind!=='pick')return;if(input.enter)draw(['• You selected the answer.','','› ']);else{current+=input.rows as number;draw(at(current));}};
    draw(at(0));
  },rows);
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:/^Which database should the long running/})).toBeVisible({timeout:8000});
  await expect(dialog.getByRole('button',{name:/^PostgreSQL 16/})).toHaveAttribute('aria-current','true');
  expect(await dialog.getByRole('button').allTextContents()).not.toContain('Cancel the dialog');
  const sqlite=dialog.getByRole('button',{name:/^SQLite/});
  await expect(sqlite).toBeEnabled();
  expect((await sqlite.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  const box=await dialog.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  await sqlite.click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  const sent=(await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input);
  expect(sent).toEqual([{kind:'pick',rows:1,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});

/** A tmux pane that no agent has reported from, which runs `command` and draws `rows`: the first page of a freshly started agent. */
async function freshPane(page:Page,command:string,rows:string[]) {
  await open(page);
  await page.evaluate(command=>{
    const base=window.nativeFixtureInvoke!;
    window.nativeFixtureInvoke=async(name,args)=>{
      if(name==='agent_snapshot')return {schemaVersion:1,sessions:[]};
      const result=await base(name,args);
      return name==='tmux_chat' && (args.action as {kind:string}).kind==='snapshot' ? {...(result as object),paneCommand:command} : result;
    };
  },command);
  await page.evaluate(rows=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]}),rows);
}

for(const cols of [32,40])
test(`answers the wrapped Codex sign-in choices through the first-run Agent card (${cols} columns)`,async({page})=>{
  const narrow=dialogScreen(cols===32?'codex-0.175.0-signin-32-cols':'codex-0.175.0-signin-narrow');
  const alternate=dialogScreen(`codex-0.175.0-signin-other-${cols}-cols`);
  const selected=narrow.map(row=>row.replace(/^> 1\./,'  1.').replace(/^ {2}3\./,'> 3.'));
  await freshPane(page,'codex',narrow);
  await page.evaluate(({narrow,selected,alternate})=>{
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    window.agentView.onKeys=input=>{
      if(input.kind==='pick')draw(input.enter?alternate:selected);
      if(input.kind==='dismiss')draw(narrow);
    };
  },{narrow,selected,alternate});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(card.getByRole('heading',{name:'Choose how you want to use Codex.',exact:true})).toBeVisible();
  await expect(card).toContainText('Usage included with Plus, Pro, Business, and Enterprise plans');
  const another=card.getByRole('button',{name:/^Sign in another way/});
  await expect(another).toBeEnabled();
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  await another.click();
  await expect(card.getByRole('heading',{name:'Sign in another way',exact:true})).toBeVisible();
  await expect(card.getByRole('button',{name:/^Use a custom provider or gateway/})).toBeVisible();
  await expect(card).toContainText('Choose a saved configuration or create a new one');
  const back=card.getByRole('button',{name:'Cancel the dialog',exact:true});
  await expect(back).toBeEnabled();
  await back.click();
  await expect(card.getByRole('heading',{name:'Choose how you want to use Codex.',exact:true})).toBeVisible();
  await expect.poll(async()=> (await fixture(page)).inputs.filter(action=>action.kind==='input').map(action=>action.input)).toEqual([
    {kind:'pick',rows:2,enter:false,seen:narrow.slice(1,-1)},
    {kind:'pick',rows:0,enter:true,seen:selected.slice(1,-1)},
    {kind:'dismiss',seen:alternate.slice(1,-1)},
  ]);
});

test('answers Codex’s new-model startup page from the first-run card, which has no Cancel',async({page})=>{
  const wide=dialogScreen('codex-0.180.0-new-model');
  await freshPane(page,'codex',wide);
  await page.evaluate(selected=>{window.agentView.onKeys=input=>{
    if(input.kind==='pick')window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${input.enter?'Ready':selected.join('\r\n')}`)]});
  };},wide.map(row=>row.replace(/^› 1\./,'  1.').replace(/^ {2}2\./,'› 2.')));
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(card.getByRole('heading',{name:'Meet GPT-6 Sol',exact:true})).toBeVisible();
  const existing=card.getByRole('button',{name:'Use existing model',exact:true});
  await expect(existing).toBeEnabled();
  await expect(card.getByRole('button',{name:'Cancel the dialog',exact:true})).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  await existing.click();
  await expect(card).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').map(action=>(action as {input:{rows:number;enter:boolean}}).input).map(({rows,enter})=>[rows,enter])).toEqual([[1,false],[0,true]]);
});

test('signs in a freshly started Claude Code from its cards on a phone-width pane: the method, then the code in a masked field',async({page})=>{
  await freshPane(page,'claude',[...claudeSignInMethodNarrow]);
  await page.evaluate(code=>{
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    window.agentView.onKeys=input=>{
      if(input.kind==='pick' && input.enter)draw(code);
      if(input.kind==='type_secret')draw(['Signed in']);
    };
  },dialogScreen('claude-2.1.354-firstrun-login-code-32-cols'));
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  await card.getByRole('button',{name:/^Claude account with subscription/}).click();
  const form=agentView(page).getByRole('region',{name:/^Browser didn't open\?/});
  await expect(form).toContainText(`https://claude.ai/oauth/authorize?z-${'x'.repeat(43)}`);
  const field=form.getByLabel('Paste code here if prompted',{exact:true});
  await expect(field).toHaveAttribute('type','password');
  await field.fill('fake-code#state');await field.press('Enter');
  await expect(form).toHaveCount(0);
  expect((await typedInputs(page)).map(action=>(action as {input:object}).input)).toEqual([
    {kind:'pick',rows:0,enter:true,seen:expect.any(Array)},{kind:'type_secret',text:'fake-code#state',seen:expect.any(Array)}]);
  expect((await fixture(page)).stdin).toEqual([]);
});

test('keeps a complete narrow Codex folder-trust warning and deliberate answer in the native first-run view',async({page})=>{
  await freshPane(page,'codex',dialogScreen('codex-0.175.0-trust-repository-narrow'));
  await page.evaluate(()=>{window.agentView.onKeys=input=>{
    if(input.kind==='pick' && input.enter)window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode('\x1b[2J\x1b[HReady') ]});
  };});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(card.getByRole('heading',{name:'Folder access'})).toBeVisible();
  await expect(card).toContainText('the repository root:');
  await expect(card.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  const trust=card.getByRole('button',{name:'Trust and continue',exact:true});
  await expect(trust).toBeEnabled();await trust.click();
  const confirmation=card.getByRole('region',{name:'Confirm a choice with consequences',exact:true});
  await expect(confirmation).toContainText('repository root shown above');
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  await confirmation.getByRole('button',{name:'Yes, choose it',exact:true}).click();
  await expect(card).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([expect.objectContaining({source:{agent:'codex',path:'',view:'dialog',inlineImages:false},input:{kind:'pick',rows:0,enter:true,seen:expect.arrayContaining(['  the repository root:'])}})]);
  expect((await fixture(page)).stdin).toEqual([]);
  await expect(switcher(page).getByRole('button',{name:'Agent',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('holds incomplete first-run trust natively without any approval or Terminal direction',async({page})=>{
  await freshPane(page,'claude',dialogScreen('claude-2.1.326-firstrun-trust-permissions-clipped'));
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(card.getByRole('status')).toContainText('folder-trust warning is incomplete');
  await expect(card.getByRole('button',{name:/I trust|Show terminal/})).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
});

/** The page Claude Code 2.1.326 shows on a first start, without its welcome art and the code preview under the list, which a phone's short screen would scroll off. */
test('shows the first-run page of a freshly started agent as a card that fits the screen, also with the keyboard open, and leaves the terminal alone',async({page})=>{
  await freshPane(page,'claude',readFileSync(new URL('../src/test/agentDialogs/claude-2.1.326-firstrun-theme.txt',import.meta.url),'utf8').split('\n').filter(row=>!/^[. *█▓░▄]+$|^ ?╌|^ {1,2}\d |Syntax theme|^$/.test(row)||row===''));
  const terminal=page.locator('.terminal-pane:visible');
  const edge=async()=>(await terminal.boundingBox())!.y;
  const top=await edge();
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(card.getByRole('heading',{name:/^Choose the text style/})).toBeVisible({timeout:8000});
  await expect(agentView(page).getByText('No agent conversation for this terminal.')).toHaveCount(0);
  await expect(card.getByText('Dark mode',{exact:true})).toBeVisible();
  // The pane is bound with a dialog-only source, so the options answer; nothing is sent until one is tapped.
  await expect(card.getByRole('button',{name:/^Dark mode$/})).toBeEnabled();
  await expect(card.getByRole('note')).toHaveCount(0);
  const actions=(await fixture(page)).inputs;
  expect(actions.find(action=>action.kind==='bind')).toMatchObject({source:{agent:'claude',path:'',view:'dialog',inlineImages:false}});
  expect(actions.filter(action=>action.kind==='input')).toEqual([]);
  // The keyboard of a phone shrinks the screen: the card and its native choice stay within reach.
  const size=page.viewportSize()!;
  await page.setViewportSize({width:size.width,height:Math.round(size.height*0.5)});
  await expect(card.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  const choice=card.getByRole('button',{name:'Dark mode',exact:true});
  await choice.scrollIntoViewIfNeeded();await expect(choice).toBeEnabled();
  const [cardBox,choiceBox]=await Promise.all([card.boundingBox(),choice.boundingBox()]);
  expect(cardBox!.y+cardBox!.height).toBeLessThanOrEqual(Math.round(size.height*0.5)+1);
  expect(choiceBox!.y+choiceBox!.height).toBeLessThanOrEqual(Math.round(size.height*0.5)+1);
  expect(choiceBox!.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize(size);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  // The card is not part of the terminal: its top edge is where it was.
  expect(await edge()).toBe(top);
});

/** The Bypass Permissions approval of a fresh Claude Code: the risky row asks a second tap that names what it does, and the first tap sends no key. */
test('asks a second tap that names the consequence before it accepts Bypass Permissions, and sends no key on the first',async({page})=>{
  const rows=readFileSync(new URL('../src/test/agentDialogs/claude-2.1.326-firstrun-bypass.txt',import.meta.url),'utf8').split('\n')
    // A phone's terminal is narrower than the recording: the rule and the long warning rows are shortened so no row wraps.
    .map(row=>/^─+$/.test(row)?'─'.repeat(30):/WARNING/.test(row)?'  WARNING: Bypass Permissions mode':row).filter(row=>row.length<=40);
  await freshPane(page,'claude',rows);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  const accept=card.getByRole('button',{name:/^Yes, I accept/});
  await expect(accept).toBeEnabled({timeout:8000});
  await accept.click();
  const confirm=agentView(page).getByRole('region',{name:'Confirm a choice with consequences',exact:true});
  await expect(confirm).toContainText('without asking you first');
  const box=await confirm.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  await confirm.getByRole('button',{name:'Back',exact:true}).click();
  await expect(confirm).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
});

/** The risky first-run approvals as a phone's pane wraps them, one page after another: the first tap only names the consequence, the second moves the TUI's highlight, reads it back and presses Enter, and the next page is what the card shows. */
test('confirms bypass permissions, an API key and folder trust on wrapped first-run pages, reading each next page back',async({page})=>{
  const pages=([
    ['bypass','Yes, I accept',1,'without asking you first'],
    ['apikey','Yes',-1,'changes what the agent may do or load'],
    ['trust-hooks','Yes, I trust this folder',1,'can load hooks, MCP servers, or pre-approved permissions'],
  ] as const).map(([name,choice,steps,consequence])=>{
    const rows=wrappedScreen(`claude-2.1.326-firstrun-${name}`,40);
    const from=rows.findIndex(row=>row.includes('❯')),column=rows[from].indexOf('❯');
    const moved=rows.map((row,index)=>index===from?row.replace('❯',' '):index===from+steps?`${row.slice(0,column)}❯${row.slice(column+1)}`:row);
    return {choice,steps,consequence,rows,moved};
  });
  await freshPane(page,'claude',pages[0].rows);
  await page.evaluate(pages=>{
    let at=0;
    window.agentView.onKeys=input=>{
      const next=input.enter?pages[++at]?.rows??['Ready']:pages[at].moved;
      window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${next.join('\r\n')}`)]});
    };
  },pages);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  let sent=0;
  for(const {choice,steps,consequence,moved} of pages) {
    const option=card.getByRole('button',{name:choice,exact:true});
    await expect(option).toBeEnabled({timeout:8000});
    await option.click();
    const confirm=card.getByRole('region',{name:'Confirm a choice with consequences',exact:true});
    await expect(confirm).toContainText(consequence);
    const box=await confirm.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await typedInputs(page)).toHaveLength(sent);
    await confirm.getByRole('button',{name:'Yes, choose it',exact:true}).click();
    await expect.poll(async()=>(await typedInputs(page)).slice(sent).map(action=>(action as {input:object}).input),{timeout:8000}).toEqual([
      {kind:'pick',rows:steps,enter:false,seen:expect.any(Array)},
      {kind:'pick',rows:0,enter:true,seen:expect.arrayContaining(moved.filter(row=>row.includes('❯')))},
    ]);
    sent+=2;
    await expect(option).toHaveCount(0,{timeout:8000});
  }
});

/** The approval of one project MCP server as a 44 column pane draws it (recorded from 2.1.326, rows wrapped to the width): "all future" wraps under its own column. */
test('confirms using all future project MCP servers on the single-server page with a second tap, and reads the next page back',async({page})=>{
  const rows=(at:number)=>['─'.repeat(44),'  New MCP server found in this project: demo','','  MCP servers may execute code or access','  system resources. All tool calls require','  approval. Learn more in the MCP','  documentation.','',
    ...[['Use this MCP server'],['Use this and all future MCP servers in','this project'],['Continue without using this MCP server']]
      .flatMap((label,index)=>label.map((part,line)=>`${index===at&&!line?'  ❯ ':'    '}${part}`)),
    '','  Enter to confirm · Esc to cancel'];
  await freshPane(page,'claude',rows(2));
  await page.evaluate(moved=>{
    window.agentView.onKeys=input=>{
      window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${input.enter?'Ready':moved.join('\r\n')}`)]});
    };
  },rows(1));
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  const confirm=card.getByRole('region',{name:'Confirm a choice with consequences',exact:true});
  const future=card.getByRole('button',{name:'Use this and all future MCP servers in this project',exact:true});
  await expect(future).toBeEnabled({timeout:8000});
  await card.getByRole('button',{name:'Use this MCP server',exact:true}).click();
  await expect(confirm).toContainText('changes what the agent may do or load');
  await confirm.getByRole('button',{name:'Back',exact:true}).click();
  await expect(confirm).toHaveCount(0);
  await future.click();
  await expect(confirm).toContainText('Every MCP server this project adds later is turned on without asking you');
  await expect(confirm).toContainText('Use this and all future MCP servers in this project');
  const box=await confirm.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await typedInputs(page)).toEqual([]);
  await confirm.getByRole('button',{name:'Yes, choose it',exact:true}).click();
  await expect.poll(async()=>(await typedInputs(page)).map(action=>(action as {input:object}).input),{timeout:8000}).toEqual([
    {kind:'pick',rows:-1,enter:false,seen:expect.any(Array)},
    {kind:'pick',rows:0,enter:true,seen:expect.arrayContaining(['  ❯ Use this and all future MCP servers in'])},
  ]);
  await expect(card).toHaveCount(0,{timeout:8000});
});

/** Draws `rows` on the pane's screen, narrow as a phone's terminal is, and plays the TUI's reaction to the keys the guarded input delivers. */
async function drawForm(page:Page,rows:string[],onKeys?:string) {
  await page.evaluate(([rows,onKeys])=>{
    const draw=(next:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${next.join('\r\n')}`)]});
    (window as unknown as {drawForm:typeof draw}).drawForm=draw;
    window.agentView.onKeys=onKeys?new Function('draw','input',onKeys).bind(null,draw) as (input:Record<string,unknown>)=>void:undefined;
    draw(rows);
  },[rows,onKeys] as const);
}
const formCard=(agent:Locator,name:string|RegExp)=>agent.getByRole('region',{name});

const codexAsyncCapture=(name:string)=>readFileSync(new URL(`../src/test/agentDialogs/codex-0.175.0-async-${name}.txt`,import.meta.url),'utf8').trimEnd().split('\n');

const typedMosaicAndSubmit=()=>[
  {kind:'type_async_question',text:'Mosaic',seen:expect.any(Array)},
  {kind:'pick',rows:0,enter:true,seen:expect.any(Array)},
];
async function expectNativeAsyncInputs(page:Page,agent:Locator,expected:readonly object[]) {
  expect((await typedInputs(page)).map(action=>(action as {input:object}).input)).toEqual(expected);
  expect((await fixture(page)).stdin).toEqual([]);
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
}

for(const mode of ['recorded','standalone','late'] as const)test(`answers the live Codex blocking question with native custom notes (${mode})`,async({page})=>{
  const recorded=mode==='recorded',keepDraft=mode!=='standalone';
  await open(page);
  if(keepDraft){
    await showAgent(page);
    await draftOf(page).fill('Keep my unsent prompt');
    await draftOf(page).focus();
  }
  const prompt={id:'p',role:'user',blocks:[{type:'text',text:'Ask me a question'}]};
  const question={id:'a',role:'assistant',blocks:[{type:'tool_use',id:'q1',name:'request_user_input',text:'{}',card:{kind:'question',questions:[{question:'Which color should we choose?',multiple:false,options:[{label:'Red',description:'Choose red.'},{label:'Green',description:'Choose green.'}]}]}}]};
  const report=(messages:object[])=>claudeHere(page,{as:{name:'Codex',agent:'codex',session:'codex-thread'},state:'working',transcript:{activity:'waiting',messages}});
  await report(recorded?[prompt,question]:[prompt]);
  if(keepDraft)await expect(agentView(page).getByText('Ask me a question',{exact:true})).toBeVisible({timeout:10000});
  if(recorded)await expect(agentView(page).getByText(/Answer it below, where the message box was/)).toBeVisible();
  const capture=(name:string)=>readFileSync(new URL(`../src/test/agentDialogs/codex-0.175.0-blocking-${name}.txt`,import.meta.url),'utf8').trimEnd().split('\n');
  const marked=(rows:string[])=>rows.map(row=>row.replace(/^ {2}[› ] (\d)\. /,(_,n:string)=>`  ${n==='3'?'›':' '} ${n}. `));
  const notes=marked(capture('empty')).map(row=>!recorded&&/^ {2}─+$/.test(row)?'':row);
  // The actual rule-less editor capture, without the wide warning row that wraps on a phone.
  const idle=readFileSync(new URL('../src/test/agentDialogs/codex-input-ruleless-empty.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(-4).map(row=>row.split(/ {8,}/)[0]);
  await drawForm(page,capture('choices'),`
    if(input.kind==='pick_blocking_question'&&!input.enter)draw(${JSON.stringify(marked(capture('choices')))});
    if(input.kind==='toggle_blocking_notes')draw(${JSON.stringify(notes)});
    if(input.kind==='type_blocking_notes')draw(${JSON.stringify(notes.map(row=>row.replace('Add notes','Violet')))}.map(row=>row.replace('Violet',input.text)));
    if(input.kind==='pick_blocking_question'&&input.enter)draw(${JSON.stringify(idle)});
  `);
  if(!keepDraft)await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page),card=agent.getByRole('region',{name:'Question',exact:true});
  const note=card.getByRole('button',{name:'Add notes or custom answer'});await expect(note).toBeEnabled();await note.click();
  await card.getByRole('button',{name:'None of the above',exact:true}).click();
  const field=card.getByRole('textbox',{name:'Custom answer'});await expect(field).toBeEnabled();await field.fill('Violet');
  await card.getByRole('button',{name:'Submit answer',exact:true}).click();
  await expect.poll(async()=>(await typedInputs(page)).length).toBe(4);
  await expectNativeAsyncInputs(page,agent,[{kind:'pick_blocking_question',rows:2,enter:false,seen:expect.any(Array)},{kind:'toggle_blocking_notes',seen:expect.any(Array)},{kind:'type_blocking_notes',text:'Violet',seen:expect.any(Array)},{kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  › Violet'])}]);
  if(mode==='late'){
    // The independent screen-only picker closed before the companion exposed the request.
    await expect(card).toHaveCount(0);
    await report([prompt,question]);
    await expect(agent.getByRole('article',{name:'assistant'}).getByRole('heading',{name:'Question'})).toBeVisible({timeout:10000});
  }
  if(keepDraft){
    await expect(draftOf(page)).toBeVisible();
    await expect(card.getByRole('button',{name:'Add notes or custom answer'})).toHaveCount(0);
    await expect(draftOf(page)).toHaveValue('Keep my unsent prompt');
    await expect(draftOf(page)).toBeFocused();
  }
  if(recorded){
    await expect(agent.getByText('Answer submitted. Waiting for the agent to record it.')).toBeVisible();
    await report([prompt,question,{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:JSON.stringify({answers:{color:{answers:['Violet']}}})}]}]);
    await expect(agent.getByText('Violet',{exact:true})).toBeVisible({timeout:10000});
    await expect(draftOf(page)).toHaveValue('Keep my unsent prompt');
  }
  if(mode==='late'){
    await expect(agent.getByText('No live question is visible. Waiting for the agent to update this record.')).toBeVisible();
    await expect(agent.getByRole('button',{name:'Send to the agent'})).toBeDisabled();
    await drawForm(page,capture('choices'));
    await expect(card.getByRole('button',{name:'Add notes or custom answer'})).toBeEnabled();
    expect(await typedInputs(page)).toHaveLength(4);
  }
});

test('navigates and answers native Codex blocking pages including the explicit unanswered confirmation',async({page})=>{
  await open(page);
  const agent=await showAgent(page),card=agent.getByRole('region',{name:'Question',exact:true});
  const first=blockingPage(1,2),second=blockingPage(2,2),returnFirst=blockingPage(1,1),last=blockingPage(2,0);
  const green=markBlockingOption(returnFirst,2),none=markBlockingOption(last,3);
  await drawForm(page,first,`
    const at=input.seen?.[0]??'',review=at.includes('Submit with unanswered'),firstPage=at.startsWith('  Question 1/');
    if(input.kind==='navigate_blocking_question')draw(input.next?${JSON.stringify(second)}:${JSON.stringify(first)});
    if(input.kind==='pick_blocking_question'&&!input.enter)draw(review?${JSON.stringify(markBlockingOption(blockingConfirmation,2))}:firstPage?${JSON.stringify(green)}:${JSON.stringify(none)});
    if(input.kind==='toggle_blocking_notes')draw(firstPage?${JSON.stringify(blockingPageNotes(green,'Add notes'))}:${JSON.stringify(blockingPageNotes(none,'Add notes'))});
    if(input.kind==='type_blocking_notes')draw(input.seen.map(row=>row.replace('Add notes',input.text)));
    if(input.kind==='pick_blocking_question'&&input.enter)draw(review?${JSON.stringify(returnFirst)}:firstPage?${JSON.stringify(last)}:at.includes('(2 unanswered)')?${JSON.stringify(blockingConfirmation)}:['› Ask Codex to do anything']);
  `);
  await card.getByRole('button',{name:'Next question',exact:true}).click();
  await expect(card.getByRole('heading',{name:'Which fruit should we choose?'})).toBeVisible();
  await card.getByRole('button',{name:'Apple',exact:true}).click();
  await expect(card.getByRole('heading',{name:'Submit with unanswered questions?'})).toBeVisible();
  expect((await typedInputs(page)).length).toBe(2);
  await card.getByRole('button',{name:'Go back',exact:true}).click();
  await expect(card.getByRole('heading',{name:'Which color should we choose?'})).toBeVisible();
  const add=card.getByRole('button',{name:'Add notes or custom answer'});
  await add.click();await card.getByRole('button',{name:'Green',exact:true}).click();
  await card.getByRole('textbox',{name:'Your notes'}).fill('Mosaic');await card.getByRole('button',{name:'Submit answer',exact:true}).click();
  await expect(card.getByRole('heading',{name:'Which fruit should we choose?'})).toBeVisible();
  await add.click();await card.getByRole('button',{name:'None of the above',exact:true}).click();
  await card.getByRole('textbox',{name:'Custom answer'}).fill('Violet');await card.getByRole('button',{name:'Submit answers',exact:true}).click();
  await expect.poll(async()=>(await typedInputs(page)).length).toBe(12);
  const pick=(rows:number,enter:boolean)=>({kind:'pick_blocking_question',rows,enter,seen:expect.any(Array)});
  await expectNativeAsyncInputs(page,agent,[{kind:'navigate_blocking_question',next:true,seen:expect.any(Array)},pick(0,true),pick(1,false),
    {kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  Submit with unanswered questions?'])},
    pick(1,false),{kind:'toggle_blocking_notes',seen:expect.any(Array)},{kind:'type_blocking_notes',text:'Mosaic',seen:expect.any(Array)},
    {kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  › Mosaic'])},pick(2,false),
    {kind:'toggle_blocking_notes',seen:expect.any(Array)},{kind:'type_blocking_notes',text:'Violet',seen:expect.any(Array)},
    {kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  › Violet'])}]);
});

for(const family of ['tmux','rmux'] as const)test(`answers the live Codex follow-up queue entirely inside Agent view (${family})`,async({page})=>{
  await open(page,family);
  const agent=await showAgent(page);
  await drawForm(page,codexAsyncCapture('queued'),`
    if(input.kind==='open_async_question')draw(${JSON.stringify(codexAsyncCapture('choice'))});
    if(input.kind==='pick'&&input.enter)draw(${JSON.stringify(codexAsyncCapture('text'))});
    if(input.kind==='type_async_question')draw(${JSON.stringify(codexAsyncCapture('text'))}.map(row=>row.replace('Type your answer',input.text)));
  `);
  const openQuestion=agent.getByRole('button',{name:'Answer questions',exact:true});
  await expect(openQuestion).toBeEnabled({timeout:10_000});
  await expect(draftOf(page)).toBeVisible();
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await openQuestion.click();
  const choice=agent.getByRole('button',{name:'Red',exact:true});
  await expect(choice).toBeEnabled({timeout:10_000});
  await expect(draftOf(page)).toBeHidden();
  await choice.click();
  const field=agent.getByRole('textbox',{name:'Your answer'});
  await expect(field).toBeEnabled({timeout:10_000});
  const submit=agent.getByRole('button',{name:'Submit answer',exact:true});
  const prior=(await typedInputs(page)).length;
  const oversized='A'.repeat(1600)+'tail';
  await field.fill(oversized);
  await expect(field).toHaveValue(oversized);
  await expect(submit).toBeDisabled();
  await field.press('Enter');
  expect((await typedInputs(page)).length).toBe(prior);
  await field.fill('Mosaic');
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await submit.click();
  await expect.poll(async()=>((await typedInputs(page)).slice(prior).map(action=>(action as {input:{kind:string}}).input.kind)),{timeout:10_000}).toEqual(['type_async_question','pick']);
  expect((await typedInputs(page)).map(action=>(action as {input:{kind:string}}).input.kind)).toEqual(['open_async_question','pick','type_async_question','pick']);
  expect((await fixture(page)).stdin).toEqual([]);
});

async function mockOtherProof(page:Page,atEnd=true) {
  await page.evaluate(atEnd=>{
    const state=window as unknown as {ownedOtherEnd:boolean;ownedOtherLiteral:boolean};state.ownedOtherEnd=atEnd;state.ownedOtherLiteral=false;
    const base=window.nativeFixtureInvoke;
    window.nativeFixtureInvoke=async(command,args,options)=>{
      const action=args.action as {kind:string;seen?:string[]};
      if(command==='tmux_chat'&&action.kind==='observe_async_other'){
        const row=action.seen?.find(row=>row.startsWith('  › '));
        const value=row?.split('. ')[1];
        return {kind:'async_other',editor:value?{value:value==='Other'&&!state.ownedOtherLiteral?'':value,atEnd:state.ownedOtherEnd}:null};
      }
      return base(command,args,options);
    };
  },atEnd);
}

test('clears an existing Codex Other answer only after native caret readback',async({page})=>{
  await open(page);const agent=await showAgent(page);
  await mockOtherProof(page,false);
  await drawForm(page,codexAsyncCapture('other-typed'),`
    if(input.kind==='edit_async_other'&&input.key==='end')window.ownedOtherEnd=true;
    if(input.kind==='edit_async_other'&&input.key==='clear')draw(${JSON.stringify(codexAsyncCapture('other'))});
    if(input.kind==='type_async_question')draw(${JSON.stringify(codexAsyncCapture('other-typed'))}.map(row=>row.replace('Mosaic',input.text)));
    if(input.kind==='edit_async_other'&&input.key==='submit')draw(${JSON.stringify(codexAsyncCapture('text'))});
  `);
  await expect(agent.getByRole('button',{name:'Mosaic',exact:true})).toHaveCount(0);
  await agent.getByRole('button',{name:'Clear answer',exact:true}).click();
  const custom=agent.getByRole('textbox',{name:'Custom answer'});
  await expect(custom).toBeEnabled();await custom.fill('Violet');
  await agent.getByRole('button',{name:'Submit answer',exact:true}).click();
  await expect(agent.getByRole('heading',{name:'What name should we use?'})).toBeVisible({timeout:10_000});
  await expectNativeAsyncInputs(page,agent,[{kind:'edit_async_other',key:'end',seen:expect.any(Array)},{kind:'edit_async_other',key:'clear',seen:expect.any(Array)},
    {kind:'type_async_question',text:'Violet',seen:expect.any(Array)},{kind:'edit_async_other',key:'submit',seen:expect.any(Array)}]);
});

for(const value of ['Mosaic','café 日本'])test(`writes a custom Codex Other answer "${value}" and confirms the exact echoed choice without Terminal`,async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  await mockOtherProof(page);
  await drawForm(page,codexAsyncCapture('choice'),`
    if(input.kind==='pick'&&!input.enter)draw(${JSON.stringify(codexAsyncCapture('other'))});
    if(input.kind==='type_async_question')draw(${JSON.stringify(codexAsyncCapture('other-typed').map(row=>row.replace('Mosaic',value)))});
    if(input.kind==='edit_async_other'&&input.key==='submit')draw(${JSON.stringify(codexAsyncCapture('text'))});
  `);
  const custom=agent.getByRole('textbox',{name:'Custom answer'});
  await expect(custom).toBeEnabled({timeout:10_000});
  await custom.fill(value);
  await agent.getByRole('button',{name:'Submit answer',exact:true}).click();
  await expect(agent.getByRole('heading',{name:'What name should we use?'})).toBeVisible({timeout:10_000});
  await expectNativeAsyncInputs(page,agent,[
    {kind:'pick',rows:2,enter:false,seen:expect.any(Array)},
    {kind:'type_async_question',text:value,seen:expect.any(Array)},
    {kind:'edit_async_other',key:'submit',seen:expect.any(Array)},
  ]);
});

test('submits literal Other only when the native style proof changes',async({page})=>{
  await open(page);const agent=await showAgent(page);
  await mockOtherProof(page);
  await drawForm(page,codexAsyncCapture('other'),`
    if(input.kind==='type_async_question')window.ownedOtherLiteral=true;
    if(input.kind==='edit_async_other'&&input.key==='submit')draw(${JSON.stringify(codexAsyncCapture('text'))});
  `);
  const field=agent.getByRole('textbox',{name:'Custom answer'});await expect(field).toBeEnabled();
  await field.fill('Other');await agent.getByRole('button',{name:'Submit answer'}).click();
  await expect(agent.getByRole('heading',{name:'What name should we use?'})).toBeVisible({timeout:10_000});
  await expectNativeAsyncInputs(page,agent,[
    {kind:'type_async_question',text:'Other',seen:expect.any(Array)},
    {kind:'edit_async_other',key:'submit',seen:expect.any(Array)},
  ]);
});

for(const family of ['tmux','rmux'] as const)test(`navigates and skips live Codex follow-up questions entirely inside Agent view (${family})`,async({page})=>{
  await open(page,family);
  const agent=await showAgent(page);
  await drawForm(page,codexAsyncCapture('choice'),`
    if(input.kind==='open_async_question')draw(${JSON.stringify(codexAsyncCapture('choice'))});
    if(input.kind==='navigate_async_question')draw(input.next?${JSON.stringify(codexAsyncCapture('next-unanswered'))}:input.seen.some(row=>row.includes('prev question'))?${JSON.stringify(codexAsyncCapture('choice'))}:${JSON.stringify(codexAsyncCapture('queued'))});
    if(input.kind==='skip_async_question')draw(input.seen.some(row=>row.includes('Which color'))?${JSON.stringify(codexAsyncCapture('text'))}:['› Ask Codex to do anything']);
  `);
  await agent.getByRole('button',{name:'Back to main prompt',exact:true}).click();
  await expect(draftOf(page)).toBeVisible();
  await agent.getByRole('button',{name:'Answer questions'}).click();
  const next=agent.getByRole('button',{name:'Next question',exact:true});
  await expect(next).toBeEnabled({timeout:10_000});await next.click();
  await expect(agent.getByRole('heading',{name:'What name should we use?'})).toBeVisible();
  await expect(next).toHaveCount(0);
  await agent.getByRole('button',{name:'Previous question',exact:true}).click();
  await expect(agent.getByRole('heading',{name:'Which color should we choose?'})).toBeVisible();
  await agent.getByRole('button',{name:'Skip question',exact:true}).click();
  await expect(agent.getByRole('heading',{name:'What name should we use?'})).toBeVisible();
  await agent.getByRole('button',{name:'Skip question',exact:true}).click();
  await expect(draftOf(page)).toBeVisible();
  await expectNativeAsyncInputs(page,agent,[
    {kind:'navigate_async_question',next:false,seen:expect.any(Array)},
    {kind:'open_async_question',seen:expect.any(Array)},
    {kind:'navigate_async_question',next:true,seen:expect.any(Array)},
    {kind:'navigate_async_question',next:false,seen:expect.any(Array)},
    {kind:'skip_async_question',seen:expect.any(Array)},
    {kind:'skip_async_question',seen:expect.any(Array)},
  ]);
});

for (const moveFocus of [false,true]) test(`clears and replaces a Codex async answer and ${moveFocus?'keeps focus moved elsewhere':'returns focus to the native composer'}`,async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=draftOf(page);
  await draft.fill('Keep my unsent prompt');
  await draft.blur();
  await expect(draft).not.toBeFocused();
  await drawForm(page,codexAsyncCapture('text-draft'),`
    if(input.kind==='clear_async_question')draw(${JSON.stringify(codexAsyncCapture('text'))});
    if(input.kind==='type_async_question')draw(${JSON.stringify(codexAsyncCapture('text'))}.map(row=>row.replace('Type your answer',input.text)));
  `);
  await expect(agent.getByText('Lime',{exact:true})).toBeVisible();
  await agent.getByRole('button',{name:'Clear answer',exact:true}).click();
  const field=agent.getByRole('textbox',{name:'Your answer'});
  await expect(field).toBeEnabled();await field.fill('Mosaic');
  await agent.getByRole('button',{name:'Submit answer',exact:true}).click();
  await expect.poll(async()=> (await typedInputs(page)).length).toBe(3);
  await expect(draft).toBeHidden();
  const viewButton=switcher(page).getByRole('button',{name:'Agent',exact:true});
  if(moveFocus) await viewButton.focus();
  await drawForm(page,['› Ask Codex to do anything']);
  await expect(draft).toBeVisible({timeout:10_000});
  await expect(draft).toHaveValue('Keep my unsent prompt');
  await expect(field).toHaveCount(0);
  await expect(moveFocus?viewButton:draft).toBeFocused();
  await expectNativeAsyncInputs(page,agent,[
    {kind:'clear_async_question',seen:expect.any(Array)},
    ...typedMosaicAndSubmit(),
  ]);
});

test('ticks the project MCP servers of a check list with the arrows and Space, reads each back, and confirms with Enable selected',async({page})=>{
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  // The TUI reacts to the keys the guarded input delivers: arrows move the highlight, Space ticks, Enter on the confirming row closes the list.
  await page.evaluate(()=>{(window as unknown as {mcp:{ticked:boolean[];at:number;changeOnMove:boolean}}).mcp={ticked:[true,true],at:0,changeOnMove:false};});
  const screen=`const state=window.mcp;const rule='─'.repeat(32);
    const draw2=()=>draw([rule,'  2 new MCP servers found in this project','  Select any you wish to enable.','',...['demo','demo2'].map((name,index)=>(state.at===index?'  ❯ ':'    ')+'['+(state.ticked[index]?'✔':' ')+'] '+name),(state.at===2?'  ❯    ':'       ')+'Enable selected',' Space to select · Esc to reject all']);
    if(input.kind!=='pick')return;
    if(input.enter){draw(['> start','$ ']);return;}
    state.at+=input.rows;
    if(input.space)state.ticked[state.at]=!state.ticked[state.at];
    if(state.changeOnMove&&!input.space){state.ticked[1]=false;state.changeOnMove=false;}
    draw2();`;
  await drawForm(page,['─'.repeat(32),'  2 new MCP servers found in this project','  Select any you wish to enable.','','  ❯ [✔] demo','    [✔] demo2','       Enable selected',' Space to select · Esc to reject all'],screen);
  const card=formCard(agent,'2 new MCP servers found in this project');
  const second=card.getByRole('checkbox',{name:'demo2'});
  await expect(second).toBeChecked({timeout:8000});
  await expect(card.getByRole('checkbox',{name:'demo',exact:true})).toBeChecked();
  await expect(draftOf(page)).toBeHidden();
  await dockFits(page,card);
  const sent=async()=>(await typedInputs(page)).map(action=>(action as {input:object}).input);
  await expect(second).toBeEnabled();
  await second.click();
  await expect(second).not.toBeChecked();
  expect(await sent()).toEqual([{kind:'pick',rows:1,enter:false,space:true,seen:expect.any(Array)}]);
  const enable=card.getByRole('button',{name:'Enable selected'});
  const confirm=card.getByRole('region',{name:'Confirm a choice with consequences'});
  const onlyToggle=[{kind:'pick',rows:1,enter:false,space:true,seen:expect.any(Array)}];
  await enable.click();
  await expect(confirm.getByText('demo',{exact:true})).toBeVisible();
  await expect(confirm.getByText('demo2',{exact:true})).toHaveCount(0);
  expect(await sent()).toEqual(onlyToggle);
  await confirm.getByRole('button',{name:'Back',exact:true}).click();
  await expect(confirm).toHaveCount(0);
  expect(await sent()).toEqual(onlyToggle);

  await enable.click();
  await page.evaluate(()=>{
    const current=window as unknown as {mcp:{ticked:boolean[]};drawForm:(rows:string[])=>void};
    current.mcp.ticked[1]=true;
    current.drawForm(['─'.repeat(32),'  2 new MCP servers found in this project','  Select any you wish to enable.','','    [✔] demo','  ❯ [✔] demo2','       Enable selected',' Space to select · Esc to reject all']);
  });
  await expect(second).toBeChecked();
  await expect(confirm).toHaveCount(0);
  expect(await sent()).toEqual(onlyToggle);

  await enable.click();
  await expect(confirm.getByText('demo2',{exact:true})).toBeVisible();
  expect(await sent()).toEqual(onlyToggle);
  await page.evaluate(()=>{(window as unknown as {mcp:{changeOnMove:boolean}}).mcp.changeOnMove=true;});
  await confirm.getByRole('button',{name:'Yes, choose it',exact:true}).click();
  await expect(second).not.toBeChecked();
  await expect(enable).toBeEnabled({timeout:8000});
  expect(await sent()).toEqual([...onlyToggle,{kind:'pick',rows:1,enter:false,seen:expect.any(Array)}]);

  await enable.click();
  await expect(confirm.getByText('demo',{exact:true})).toBeVisible();
  await expect(confirm.getByText('demo2',{exact:true})).toHaveCount(0);
  await confirm.getByRole('button',{name:'Yes, choose it',exact:true}).click();
  await expect(card).toHaveCount(0,{timeout:8000});
  // The highlight is on the confirming row (read back) before the one Enter; no other key was sent.
  expect((await sent()).slice(1)).toEqual([{kind:'pick',rows:1,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
  await expect(draftOf(page)).toBeVisible();
});

/** A native text field of a dialog card: nothing is sent while it is typed in, and the whole card fits the screen; Send sends the line and the card goes. */
async function fillAndSend(page:Page,card:Locator,field:Locator,text:string) {
  await expect(field).toBeVisible({timeout:8000});
  await expect(field).toBeEnabled();
  await expect(card.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await field.fill(text);
  expect(await typedInputs(page)).toEqual([]);
  await dockFits(page,card);
  await card.getByRole('button',{name:'Send',exact:true}).click();
  await expect(card).toHaveCount(0,{timeout:8000});
}

test('types the answer of a plain text box only when it is sent',async({page})=>{
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  await drawForm(page,['─'.repeat(32),'  Add directory to workspace','  Directory path','  ╭'+'─'.repeat(30)+'╮','  │ Enter the path               │','  ╰'+'─'.repeat(30)+'╯','  Enter to add · Esc to cancel'],
    "if(input.kind==='send')draw(['> added','$ ']);");
  const card=formCard(agent,'Add directory to workspace');
  const field=card.getByRole('textbox',{name:'Enter the path'});
  await fillAndSend(page,card,field,'/srv/app');
  expect((await typedInputs(page)).map(action=>(action as {input:object}).input)).toEqual([{kind:'send',text:'/srv/app'}]);
});

test('types a Claude Code secret into a masked field and sends it once as the guarded kind',async({page})=>{
  await open(page);await asClaude(page);
  const agent=await showAgent(page);
  const value='sk-test-0123456789';
  await drawForm(page,['─'.repeat(32),'  Anthropic API key','  Paste your API key below.','  ╭'+'─'.repeat(30)+'╮','  │ Paste your API key           │','  ╰'+'─'.repeat(30)+'╯','  Enter to save · Esc to cancel'],
    "if(input.kind==='type_secret')draw(['> saved','$ ']);");
  const card=formCard(agent,'Anthropic API key');
  const field=card.getByLabel('Paste your API key',{exact:true});
  await expect(field).toHaveAttribute('type','password');
  await expect(card.getByRole('note')).toHaveText(/never kept in a draft/);
  await fillAndSend(page,card,field,value);
  expect((await typedInputs(page)).map(action=>(action as {input:object}).input)).toEqual([{kind:'type_secret',text:value,seen:expect.arrayContaining(['  Anthropic API key'])}]);
  expect(await page.evaluate(()=>[document.body.innerText,JSON.stringify(Object.entries(localStorage)),JSON.stringify(Object.entries(sessionStorage))].join('\n'))).not.toContain(value);
  await expect(draftOf(page)).toHaveValue('');
});

test('a secret prompt stays native read-only and sends nothing',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  await drawForm(page,['  Welcome to Codex','','> Use your own OpenAI API key','','  Paste or type your API key below.','','╭API key'+'─'.repeat(30)+'╮','│Paste or type your API key    │','╰'+'─'.repeat(37)+'╯','  Press enter to save','  Press esc to go back']);
  const card=formCard(agent,'Welcome to Codex');
  await expect(card.getByRole('note')).toHaveText(/Secure native entry is not supported yet/,{timeout:8000});
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
  expect(await typedInputs(page)).toEqual([]);
});

/** Codex 0.174.0's update prompt and its `/theme` picker, as recorded: cards of the options, with the command the update runs in its label, and nothing typed until one is tapped.
 * A phone's terminal is about 40 columns wide: the update prompt is its own recording at that width; the theme list is the 100-column recording without the preview column (not recorded at that width). */
for(const [name,file,title,option] of [['update prompt','codex-0.174.0-update','Update available · 0.174.0 → 0.175.0',/^Skip until next version$/],['syntax theme list','codex-0.174.0-theme','Select Syntax Theme',/^catppuccin-latte$/]] as const)
  test(`shows Codex's ${name} as a card of options that fits the screen and types nothing until one is tapped`,async({page},info)=>{
    const narrow=info.project.name==='phone';
    const recorded=dialogScreen(`${file}${narrow&&file.endsWith('update')?'-narrow':''}`).filter(row=>row.trim());
    await freshPane(page,'codex',narrow?recorded.map(row=>row.replace(/(?<=\S) {3,}\S.*$/,'')):recorded);
    await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
    const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
    await expect(card.getByRole('heading',{name:title,exact:true})).toBeVisible({timeout:8000});
    await expect(card.getByRole('button',{name:option})).toBeEnabled();
    if(file.endsWith('update')) {
      const skip=card.getByRole('button',{name:'Skip',exact:true}),update=card.getByRole('button',{name:'Update now (runs `npm install -g @openai/codex`)',exact:true});
      await expect(card.locator('.agent-dialog-options button').first()).toHaveText('Skip');
      await expect(skip).toBeFocused();
      await expect(update).not.toHaveAttribute('aria-current','true');
      await update.click();await update.click();
      const confirmation=card.getByRole('region',{name:'Confirm an update',exact:true});
      await expect(confirmation).toContainText('npm install -g @openai/codex');
      expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
      await confirmation.getByRole('button',{name:'Back',exact:true}).click();
    } else {
      await expect(card.getByRole('button',{name:'More themes above'})).toBeEnabled();
      await expect(card.getByRole('button',{name:'More themes below'})).toBeEnabled();
    }
    await expect(card.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
    const box=await card.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  });

test("resumes a session from Codex's /resume table with the arrows and Enter",async({page},info)=>{
  const narrow=info.project.name==='phone';
  await open(page);
  const agent=await showAgent(page);
  const table=dialogScreen(`codex-0.180.0-resume${narrow?'-narrow':''}`);
  await page.evaluate(table=>{
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    window.agentView.onKeys=input=>{
      if(input.kind==='send' && input.text==='/resume')setTimeout(()=>draw(table),0);
      if(input.kind!=='pick')return;
      const at=table.findIndex(row=>row.startsWith('  › '));
      draw(input.enter?['› ']:table.map((row,index)=>index===at?row.replace('›',' '):index===at+Number(input.rows)?row.replace('    ','  › '):row));
    };
  },table);
  await draftOf(page).fill('/resume');
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:'Resume a previous session',exact:true})).toBeVisible({timeout:8000});
  await expect(dialog.getByRole('button',{name:'More sessions below',exact:true})).toBeEnabled();
  await expect(dialog.getByRole('button',{name:'Close the session list',exact:true})).toBeEnabled();
  await dockFits(page,dialog);
  await dialog.getByRole('button',{name:narrow?/^numbered session 18/:/^numbered session 01/}).click();
  await expect(dialog).toHaveCount(0);
  const sent=(await fixture(page)).inputs.filter(action=>action.kind==='input').map(action=>action.input);
  expect(sent).toEqual([{kind:'send',text:'/resume'}, {kind:'pick',rows:2,enter:false,seen:expect.any(Array)}, {kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});

test('opens Codex Session status from the composer and moves tabs without Enter',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const tabs = ['overview-narrow','configuration','session'].map(tab=>dialogScreen(`codex-0.175.0-status-${tab}`));
  await page.evaluate(tabs=>{
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    let active=0;
    window.agentView.onKeys=input=>{
      if(input.kind==='send' && input.text==='/status')setTimeout(()=>draw(tabs[0]),0);
      if(input.kind==='pick' && input.across && !input.enter){active+=Number(input.rows);draw(tabs[active]);}
      if(input.kind==='dismiss')draw(['› ']);
    };
  },tabs);
  const draft=draftOf(page);
  await draft.fill('/status');
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  const dialog=agent.getByRole('region',{name:'Session status',exact:true});
  await expect(dialog.getByRole('button',{name:'Overview',exact:true})).toHaveAttribute('aria-current','true');
  await expect(dialog).toContainText('Token usage');
  await expect(draft).toBeHidden();
  await dialog.getByRole('button',{name:'Session',exact:true}).click();
  await expect(dialog.getByRole('button',{name:'Session',exact:true})).toHaveAttribute('aria-current','true');
  await expect(dialog).toContainText('Collaboration mode');
  await expect(dialog.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await dockFits(page,dialog);
  await dialog.getByRole('button',{name:'Close session status',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(draft).toBeVisible();
  const sent=(await fixture(page)).inputs.filter(action=>action.kind==='input').map(action=>action.input);
  expect(sent).toEqual([{kind:'send',text:'/status'}, {kind:'pick',rows:2,across:true,enter:false,seen:expect.any(Array)},
    {kind:'dismiss',seen:expect.any(Array)}]);
});

test('copies Codex Session status from Agent view behind the clipboard consent',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  await open(page);
  const agent=await showAgent(page);
  const [overview,copied,session]=['overview-narrow','overview-narrow-copied','session'].map(tab=>dialogScreen(`codex-0.175.0-status-${tab}`));
  await page.evaluate(screens=>{
    const write=(text:string)=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(text)]});
    const draw=(rows:string[])=>write(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
    window.agentView.onKeys=input=>{
      if(input.kind==='send' && input.text==='/status')setTimeout(()=>draw(screens[0]),0);
      // Codex answers `c` with an OSC 52 write and its copy result in the title row.
      if(input.kind==='copy_status')setTimeout(()=>{draw(screens[1]);write(`\x1b]52;c;${btoa('stand-in status')}\x07`);},0);
      if(input.kind==='pick' && input.across && !input.enter)draw(screens[2]);
    };
  },[overview,copied,session]);
  await draftOf(page).fill('/status');
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  const dialog=agent.getByRole('region',{name:'Session status',exact:true});
  await dialog.getByRole('button',{name:'Copy all',exact:true}).click();
  const consent=page.getByRole('region',{name:'Remote clipboard request',exact:true});
  await expect(consent).toContainText('stand-in status');
  await dockFits(page,dialog);
  const allow=consent.getByRole('button',{name:'Allow this copy',exact:true});
  await expect(allow).toBeInViewport();
  await allow.click();
  await expect(consent).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('stand-in status');
  await dialog.getByRole('button',{name:'Session',exact:true}).click();
  await expect(dialog).toContainText('Collaboration mode');
  const sent=(await fixture(page)).inputs.filter(action=>action.kind==='input').map(action=>action.input.kind);
  expect(sent).toEqual(['send','copy_status','pick']);
});

/** A tmux session whose Claude conversation lists one running background shell. */
async function openWithShell(page:Page) {
  await open(page);await asClaude(page);
  // The conversation the companion read also lists one running background shell.
  await page.evaluate(()=>{
    const base=window.nativeFixtureInvoke!;
    window.nativeFixtureInvoke=async(command,args)=>{
      const result=await base(command,args);
      return command==='agent_reported_conversation'?{...(result as object),work:[{id:'sh',kind:'shell',title:'Watch CI',state:'running',taskId:'b89pe81sq',startedAt:new Date(Date.now()-60_000).toISOString(),events:[]}]}:result;
    };
  });
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const panel=agentView(page).getByRole('region',{name:'Background work',exact:true});
  await expect(panel).toBeVisible({timeout:8000});
  await panel.getByRole('button',{name:'1 shell'}).click();
  return panel;
}
const typedInputs=(page:Page)=>page.evaluate(()=>window.agentView.inputs.filter(action=>action.kind==='input'));

test('keeps the draft and composer position while the model and background work change',async({page})=>{
  await open(page);await asClaude(page);
  await page.evaluate(()=>{
    window.agentView.session={model:'claude-opus-4-7',effort:'high'};
    const base=window.nativeFixtureInvoke!;
    window.nativeFixtureInvoke=async(command,args)=>{
      const result=await base(command,args);
      if(command!=='agent_reported_conversation')return result;
      const session=window.agentView.session as {effort?:string};
      const work=session.effort==='medium'
        ? [{id:'monitor',kind:'monitor',title:'Watch CI',state:'running',events:[]}]
        : [];
      return {...(result as object),work};
    };
  });
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(agent.getByRole('button',{name:'Model Opus 4.7, effort high. Change'})).toBeVisible();
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await draft.fill('Keep this draft');
  const y=(await draft.boundingBox())!.y;

  await page.evaluate(()=>{window.agentView.session={model:'claude-sonnet-4-6',effort:'medium'};});
  await expect(agent.getByRole('button',{name:'Model Sonnet 4.6, effort medium. Change'})).toBeVisible();
  await expect(agent.getByRole('button',{name:'1 monitor'})).toBeVisible();
  expect((await draft.boundingBox())!.y).toBe(y);
  await expect(draft).toHaveValue('Keep this draft');

  await page.evaluate(()=>{window.agentView.session={model:'claude-sonnet-4-6'};});
  await expect(agent.getByRole('button',{name:'1 monitor'})).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Model Sonnet 4.6. Change'})).toBeVisible();
  expect((await draft.boundingBox())!.y).toBe(y);
  await expect(draft).toHaveValue('Keep this draft');
});

test('stops a background task with one confirmed message through the bound input, and nothing before the confirmation',async({page})=>{
  const panel=await openWithShell(page);
  await panel.getByRole('button',{name:'Stop Watch CI'}).click();
  expect(await typedInputs(page)).toEqual([]);
  await panel.getByRole('button',{name:'Ask the agent to stop it'}).click();
  await expect(panel.getByRole('status').filter({hasText:'Asked the agent to stop it'})).toBeVisible();
  expect(await typedInputs(page)).toEqual([expect.objectContaining({input:{kind:'send',text:'Stop background task b89pe81sq with the TaskStop tool, then reply only "stopped".'}})]);
});

test('offers no Stop while the agent waits for an answer, because Enter would answer the dialog',async({page})=>{
  const panel=await openWithShell(page);
  await expect(panel.getByRole('button',{name:'Stop Watch CI'})).toBeVisible();
  await page.evaluate(()=>{window.agentView.state='needs_attention';});
  await expect(panel.getByRole('button',{name:'Stop Watch CI'})).toHaveCount(0,{timeout:10000});
  expect(await typedInputs(page)).toEqual([]);
});

for(const entry of ['options','chip'] as const)test(`Switch model through the ${entry} asks a Claude pane of a companion too old for the model picker for its model list once`,async({page})=>{
  const agent=await showClaudeAgent(page);
  await expect(agent.getByRole('button',{name:'Switch permission mode (Shift+Tab)',exact:true})).toBeEnabled({timeout:8000});
  const menu=agent.getByRole('group',{name:'Agent view options',exact:true});
  if(entry==='options')await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  else await page.evaluate(()=>{window.agentView.session={model:'claude-opus-4-7',effort:'high'};});
  const button=entry==='options'
    ? menu.getByRole('button',{name:'Switch model (/model)',exact:true})
    : agent.getByRole('button',{name:'Model Opus 4.7, effort high. Change'});
  await expect(button).toBeEnabled();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(entry==='options'?36:44);
  await button.click();
  await expect(menu).toHaveCount(0);
  await expect.poll(async()=>(await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([expect.objectContaining({operation:1,input:{kind:'send',text:'/model'}})]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
  // The agent answers with its own model list, which the view lifts as the dialog card; choosing one is the guarded pick.
  await showDialog(page,0);
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:'Select model'})).toBeVisible({timeout:8000});
  await dialog.getByRole('button',{name:/^Sonnet/}).click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').slice(1).map(action=>action.input)).toEqual([{kind:'pick',rows:2,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});

test('a companion that lists models drops the Switch model row and opens the picker from the badge without typing /model',async({page})=>{
  const agent=await showClaudeAgent(page);
  await page.evaluate(()=>{window.agentView.models={schemaVersion:1,agent:'claude',capability:{version:1,canModel:true,canEffort:true,midTurn:'refuse',mechanism:'tmuxModelDialog'},models:[
    {id:'claude-opus-4-7',name:'Opus 4.7',section:'main',defaultEffort:'high',efforts:[{id:'low'},{id:'high'}]},
    {id:'claude-sonnet-4-6',name:'Sonnet 4.6',section:'main',defaultEffort:'high',efforts:[{id:'low'},{id:'high'}]}]};
    window.agentView.session={model:'claude-opus-4-7',effort:'high'};});
  await expect(agent.getByRole('button',{name:'Switch permission mode (Shift+Tab)',exact:true})).toBeEnabled({timeout:8000});
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await expect(agent.getByRole('group',{name:'Agent view options',exact:true}).getByRole('button',{name:'Switch model (/model)',exact:true})).toHaveCount(0);
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('button',{name:'Model Opus 4.7, effort high. Change'}).click();
  await expect(page.getByRole('dialog',{name:'Model and effort'}).getByRole('option')).toHaveCount(2);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
});

test('desktop shortcut switches the same session without writing to the terminal',async({page},testInfo)=>{
  test.skip(testInfo.project.name==='phone','Hardware shortcut is covered on desktop.');
  await open(page);
  const before=await fixture(page);
  await page.locator('.terminal-pane:visible .xterm').click();
  await page.keyboard.press('Control+Shift+Y');
  await expect(agentView(page).getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await agentView(page).getByRole('textbox',{name:'Draft for this terminal',exact:true}).fill('Keep this draft');
  await page.keyboard.press('Control+Shift+Y');
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('work scrollback 40');
  const after=await fixture(page);
  expect({attachments:after.attachments,stdin:after.stdin}).toEqual({attachments:before.attachments,stdin:before.stdin});
  await page.keyboard.press('Control+Shift+Y');
  await expect(agentView(page).getByRole('textbox',{name:'Draft for this terminal',exact:true})).toHaveValue('Keep this draft');
});

test('remembers the chosen view per terminal across reopening, keeps new terminals on Terminal and explains a pane without an agent',async({page})=>{
  await open(page);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(agentView(page).getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await page.getByRole('tab',{name:'Fixture / other',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('other scrollback 40');
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const other=agentView(page);
  await expect(other.getByText('No agent conversation for this terminal.',{exact:true})).toBeVisible();
  await expect(other.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(other.getByRole('button',{name:'Choose transcript',exact:true})).toHaveCount(0);
  await other.getByRole('button',{name:/Codex · \/work/}).click();
  await expect(other.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(other.getByLabel('Transcript path',{exact:true})).toHaveCount(0);
  // A conversation nothing ties to this terminal keeps the explicit destination confirmation.
  await expect(other.getByRole('button',{name:'Choose terminal destination',exact:true})).toBeVisible();
  await expect(other.getByRole('button',{name:'Send to the agent',exact:true})).toHaveCount(0);
  await other.getByRole('button',{name:'Agent view options',exact:true}).click();
  await other.getByRole('group',{name:'Agent view options'}).getByRole('button',{name:'Terminal',exact:true}).click();

  await page.reload();
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await page.getByRole('tab',{name:'Fixture / work',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Agent',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(agentView(page).getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await page.getByRole('tab',{name:'Fixture / other',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.terminal-pane:visible')).toHaveCount(1);
});

test('offers Both only from 1100 px of session width and updates both views during one turn',async({page},testInfo)=>{
  test.skip(testInfo.project.name==='phone','Phone width never offers Both; the desktop case checks both sides of the threshold.');
  await page.setViewportSize({width:1700,height:900});
  await open(page);
  const width=()=>page.locator('.session-body').evaluate(node=>node.clientWidth);
  expect(await width()).toBeGreaterThanOrEqual(1100);
  await switcher(page).getByRole('button',{name:'Both',exact:true}).click();
  const agent=agentView(page),terminal=page.locator('.terminal-pane:visible');
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  const [left,right]=[await terminal.boundingBox(),await agent.boundingBox()];
  expect(left!.x+left!.width).toBeLessThanOrEqual(right!.x+1);
  // The conversation, not the composer, fills the Agent side.
  expect((await agent.getByRole('form',{name:'Transcript draft',exact:true}).boundingBox())!.height).toBeLessThan(right!.height/4);
  await terminal.locator('.xterm').click();
  await page.keyboard.type('Both views');await page.keyboard.press('Enter');
  await expect(terminal.locator('.xterm-rows')).toContainText('> Both views');
  await expect(agent.getByText('Answered: Both views',{exact:true})).toBeVisible({timeout:6000});
  await page.setViewportSize({width:1000,height:800});
  await expect.poll(width).toBeLessThan(1100);
  await expect(switcher(page).getByRole('button',{name:'Both',exact:true})).toHaveCount(0);
  await expect(switcher(page).getByRole('button',{name:'Agent',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
});

test('phone never offers Both',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='phone','Desktop thresholds are covered above.');
  await open(page);
  await expect(switcher(page).getByRole('button')).toHaveText(['Terminal','Agent']);
  const box=await switcher(page).boundingBox();
  expect(box!.x+box!.width).toBeLessThanOrEqual(390);
  // Icon segments are full touch targets and leave the session title readable.
  for(const button of await switcher(page).getByRole('button').all())expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('.workspace-header').getByText('Fixture / work',{exact:true})).toBeVisible();
  expect(await page.locator('.workspace-header').getByText('Fixture / work',{exact:true}).evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  // The Agent view reads like a chat: no recorded-reader follow controls, and the conversation keeps most of the screen.
  const agent=await showAgent(page);
  await expect(agent.getByRole('checkbox')).toHaveCount(0);
  await expect(agent.getByRole('heading',{name:'user',exact:true})).toHaveCount(0);
  expect((await agent.getByRole('region',{name:'Conversation messages',exact:true}).boundingBox())!.height).toBeGreaterThan(844/2);
  // Back on Terminal, a touch screen does not open the soft keyboard, which would shrink the remote pane.
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('work scrollback 40');
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  expect(await page.evaluate(()=>Boolean(document.activeElement?.closest('.terminal-pane')))).toBe(false);
});

/** What a real Claude Code transcript holds around a harness event: usage counters, a background-task notification typed by the harness and tool activity. */
const richConversation=[
  {id:'p0',role:'user',blocks:[{type:'text',text:'Explain the build'}]},
  {id:'t0',role:'assistant',blocks:[{type:'tool_use',name:'Bash',text:'ls'}]},
  {id:'a0',role:'assistant',blocks:[{type:'text',text:'The build uses Vite.'}],usage:{inputTokens:2,outputTokens:51,cacheReadTokens:157518,cacheWriteTokens:1790}},
  {id:'n0',role:'user',blocks:[{type:'text',text:'<task-notification>\n<task-id>bl44ejerw</task-id>\n<summary>Monitor event: "Version PRs whose checks are green or failed"</summary>\n<event>version PR #624 checks green</event>\n</task-notification>'}]},
  {id:'t1',role:'assistant',blocks:[{type:'tool_use',name:'Bash',text:'gh pr list'},{type:'tool_use',name:'Monitor',text:'watch'}]},
  {id:'a1',role:'assistant',blocks:[{type:'text',text:'v0.158.0 is published.'}],usage:{inputTokens:2,outputTokens:114,cacheReadTokens:153532,cacheWriteTokens:472}},
];
/** The followed Claude Code agent of pane `w2:p1` waits for the user: its hook report says so, it has one permission request and the conversation ends on a question. */
function herdrClaudeWaits() {
  const base=window.nativeFixtureInvoke!,session='00000002-0000-4000-8000-000000000000';
  window.approvals={id:'11111111-1111-4111-8111-111111111111',decisions:[],gone:false};
  window.nativeFixtureInvoke=async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:session,agent:'Claude Code',project:'/home/owner/dev/project-2',state:'needs_attention',updatedAt:new Date().toISOString(),summary:'Answer requested',paneId:null,eventCount:3}]};
    // A Herdr pane has no tmux pane id: the hook names the session only.
    if(command==='herdr_agent_screen')return ['─'.repeat(32),' ☐ Color','Pick a color','❯ 1. Red','  2. Blue','  3. Type something.','─'.repeat(32),'  4. Chat about this','Enter to select · ↑/↓ to','navigate · Esc to cancel'];
    if(command==='agent_approvals')return {schemaVersion:1,requests:window.approvals.decisions.length?[]:[{id:window.approvals.id,expectedHash:'a'.repeat(64),agent:'claude',sessionId:session,project:'/work',paneId:null,toolName:'Bash',toolInput:{command:'git push'},options:[],createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300000).toISOString()}]};
    if(command==='resolve_agent_approval'){window.approvals.decisions.push(args);return {schemaVersion:1,accepted:true};}
    if(command==='agent_herdr_conversation')return {schemaVersion:1,agent:'claude',view:'active_branch',nextOffset:0,hasMore:false,activity:'waiting',messages:[
      {id:'p',role:'user',blocks:[{type:'text',text:'Ask me a question'}]},
      {id:'a',role:'assistant',blocks:[{type:'tool_use',id:'q1',name:'AskUserQuestion',text:'{}',card:{kind:'question',questions:[{question:'Pick a color',header:'Color',multiple:false,options:[{label:'Red'},{label:'Blue'}]}]}}]}]};
    return base(command,args);
  };
}

/** The followed Claude Code agent of pane `w2:p1` has its /model picker open on the pane's screen (drawn narrow, as a phone's pane is); Herdr's own agent input moves the highlight and closes it. */
function herdrModelDialog() {
  const base=window.nativeFixtureInvoke!,rule='─'.repeat(32),names=['Default (recommended)','Opus','Sonnet','Haiku'];
  let at=3,open=true;
  const rows=()=>open?[rule,'  Select model','  Pick the model.','',...names.map((name,index)=>`${index===at?'  ❯ ':'    '}${index+1}. ${name}`),'','  Enter to confirm · Esc to cancel']:['> /model','Set model','$ '];
  window.nativeFixtureInvoke=async(command,args)=>{
    if(command==='herdr_agent_screen')return rows();
    if(command==='herdr_agent_input'){
      const input=args.input as {kind:string;rows?:number;enter?:boolean};
      if(input.kind==='pick'){if(input.enter)open=false;else at+=input.rows as number;}
    }
    return base(command,args);
  };
}

/** The followed Claude Code agent's pane shows its empty input box with a suggested next prompt drawn faint, as `herdr agent read --format ansi` reports it: the rows, and per row where the text is faint. */
function herdrSuggestion() {
  const base=window.nativeFixtureInvoke!,rule='─'.repeat(30);
  window.nativeFixtureInvoke=async(command,args)=>command==='herdr_agent_screen'
    ?{rows:['',rule,'❯ commit this',rule,'  ⏵⏵ auto mode on'],ink:['','t'.repeat(30),'t ffffff ffff','t'.repeat(30),'tt tttt ttt ttttttttttt']}
    :base(command,args);
}

/** The quick command of the followed pane's workspace answers with a receipt, as a host whose companion pins Herdr does. */
function herdrQuickCommand() {
  const base=window.nativeFixtureInvoke!,calls:{command:string;args:Record<string,unknown>}[]=[];
  (window as unknown as {quickCalls:typeof calls}).quickCalls=calls;
  window.nativeFixtureInvoke=async(command,args)=>{
    if(!command.startsWith('terminal_tab_'))return base(command,args);
    calls.push({command,args});
    return command==='terminal_tab_run'?{tab:'w2:t9',outputReceipt:'owned-herdr-run'}:{text:'npm test passed',truncated:false};
  };
}

/** A managed Herdr whose Claude Code in pane `w2:p1` takes one streamed first prompt and reports nothing until `fresh-reported` is set.
 * `fresh-runtime` replaces the guard's process proof, and `fresh-confirmed` is the digest the reported conversation then records. */
function herdrFreshRuntime() {
  const base=window.nativeFixtureInvoke!,rule='─'.repeat(30);
  const editor={rows:['',rule,'❯ Try something',rule,'  ⏵⏵ auto mode on (shift+tab to cycle)'],ink:['','t'.repeat(30),'t ffffffffffffff','t'.repeat(30),'tt tttt ttt ttttttttttt']};
  let staged='';
  const digest=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('');
  window.nativeFixtureInvoke=async(command,args)=>{
    if(command==='herdr_fresh_agent_screen'||command==='herdr_agent_screen')return editor;
    if(command==='herdr_tree'&&!sessionStorage.getItem('fresh-reported')){
      const tree=await base(command,args) as {agents:object[]};
      return {...tree,agents:tree.agents.map(agent=>({...agent,agent_session:undefined}))};
    }
    if(command==='agent_herdr_conversation'){
      const sha=sessionStorage.getItem('fresh-confirmed');
      return {schemaVersion:1,agent:'claude',view:'active_branch',nextOffset:0,hasMore:false,activity:'waiting',messages:sha?[{id:'p',role:'user',promptSha256:sha,blocks:[{type:'text',text:'first prompt'}]}]:[]};
    }
    if(command!=='herdr_chat')return base(command,args);
    const action=args.action as {kind:string;operation:number;input?:{kind:string;text:string;last?:boolean}};
    const destination={workspace:'w2',tab:'w2:t1',pane:'w2:p1',terminal:'term-2',runtimeGeneration:'7',viewport:{x:0,y:1,width:80,height:30},promptRuntime:sessionStorage.getItem('fresh-runtime')??'c'.repeat(64)};
    if(action.kind==='status')return {kind:'status',available:true};
    if(action.kind==='observe')return {kind:'observed',server:'owned',destination};
    if(action.kind==='prompt_stream_capability')return {kind:action.kind,supported:true};
    if(action.kind==='prepare')return {kind:'prepared',candidate:'32345678-1234-4234-8234-123456789abc',destination};
    if(action.kind==='confirm')return {kind:'bound',receipt:'42345678-1234-4234-8234-123456789abc',destination,nextOperation:1};
    if(action.kind==='release')return {kind:'released'};
    if(action.input?.kind==='stage_prompt'){
      staged+=action.input.text;
      return {kind:'delivered',nextOperation:action.operation+1,...action.input.last&&{stagedSha256:await digest(staged)}};
    }
    if(action.input?.kind==='commit_prompt')return {kind:'delivered',nextOperation:action.operation+1,promptSha256:await digest(staged)};
    throw {kind:'herdr_chat_unavailable',message:'not offered'};
  };
}

/** Stock Herdr host: six live agents (one per workspace `w0`..`w5`), fifty ended hook reports without pane identity, and a companion that may predate conversation reading.
 * `focus` is the focused pane (`w2:p1`); the page can move it later through `herdrFixture.focus`. `agents` limits how many agents run. */
async function openHerdr(page:Page,companion:boolean,rich=false,start:{focus?:string;agents?:number;launch?:boolean;waits?:boolean;dialog?:boolean;titled?:boolean;suggestion?:boolean;quickCommand?:boolean;/** The focused pane's new managed agent has not reported; `sessionStorage` plays what the host does next. */fresh?:boolean;freshTheme?:{initial:string[];highlighted:string[]}}={}) {
  await installBaseHost(page);
  await page.addInitScript(({companion,rich,richConversation,start})=>{
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'fixture',attached:{kind:'herdr',name:'owned'}}]));
    const sessions=['claude-0','claude-1','claude-2','claude-3','claude-4','claude-5'];
    const base=sessions.map((id,index)=>({workspace_id:`w${index}`,tab_id:`w${index}:t1`,pane_id:`w${index}:p1`,terminal_id:`term-${index}`,cwd:`/home/owner/dev/project-${index}`,agent_status:index===1?'working':'idle'}));
    // A shell pane without an agent sits in its own tab of workspace w0.
    const shell={workspace_id:'w0',tab_id:'w0:t2',pane_id:'w0:p2',terminal_id:'term-shell',cwd:'/home/owner/dev/project-0',agent_status:'idle'};
    const count=start.agents??6;
    const tree=()=>{
      const focus=(window as unknown as {herdrFixture:{focus:string}}).herdrFixture.focus;
      const panes=[...base,shell].map(pane=>({...pane,focused:pane.pane_id===focus}));
      return {workspaces:base.map((pane,index)=>({workspace_id:pane.workspace_id,label:`[${index+1}] project-${index}`,focused:pane.workspace_id===focus.split(':')[0],agent_status:pane.agent_status})),
        tabs:[...base,shell].map((pane,index)=>({workspace_id:pane.workspace_id,tab_id:pane.tab_id,label:`tab ${index}`,number:1,focused:pane.pane_id===focus,agent_status:pane.agent_status})),panes,
        agents:base.slice(0,count).map((pane,index)=>({terminal_id:pane.terminal_id,workspace_id:pane.workspace_id,tab_id:pane.tab_id,pane_id:pane.pane_id,name:null,agent:'claude',agent_status:pane.agent_status,
          ...!start.freshTheme&&{agent_session:{source:'herdr:claude',agent:'claude',kind:'id',value:`0000000${index}-0000-4000-8000-000000000000`}}}))};
    };
    const ended=Array.from({length:50},(_,index)=>({sessionId:`ended-${index}`,agent:'Claude Code',project:`/home/owner/old-${index}`,state:'done',updatedAt:new Date().toISOString(),summary:'Session ended',paneId:null,eventCount:3}));
    // The companion's reports of the live sessions carry their titles, all in one folder.
    const live=start.titled?base.map((pane,index)=>({sessionId:`0000000${index}-0000-4000-8000-000000000000`,agent:'Claude Code',project:'/home/owner/dev/lazysh',state:'working',updatedAt:new Date().toISOString(),summary:'Bash',paneId:null,eventCount:3,title:`Task number ${index}`})):[];
    const reports=[...live,...ended];
    type Fixture={conversations:unknown[];entered:unknown[];focus:string;inputs:unknown[];history:unknown[];plans:unknown[];created:unknown[];inputError?:unknown};
    (window as unknown as {herdrFixture:Fixture}).herdrFixture={conversations:[],entered:[],history:[],plans:[],created:[],focus:start.focus??'',inputs:[]};
    const record=(window as unknown as {herdrFixture:Fixture}).herdrFixture;
    let themeRows=start.freshTheme?.initial;
    window.nativeFixtureInvoke=async(command,args)=>{
      const base=window.agentViewBase(command);if(base)return base.value;
      if(command==='attach_multiplexer')return {sessionId:'display-owned'};
      if(command==='multiplexer_sessions')return [{name:'owned'}];
      if(command==='herdr_tree')return tree();
      if(command==='herdr_action'){record.entered.push(args.action);return;}
      // The launcher's plan is a stand-in with the argv the Rust builder produces; the real words are asserted against a real Herdr by the cargo tests.
      if(command==='herdr_workspace_plan'){
        record.plans.push(args);
        const {target,agent}=args.request as {target:{label:string;directory:string};agent:{kind:string;name:string;resume:string}};
        return {steps:[{stage:'agentCheck',argv:[],command:`'command' '-v' '--' '${agent.kind}'`},{stage:'workspace',argv:[],command:`'herdr' 'workspace' 'create' '--label' '${target.label}' '--cwd' '${target.directory}'`},
          {stage:'agent',argv:[],command:`'herdr' 'agent' 'start' '${agent.name}' '--kind' '${agent.kind}' '--' '--resume' '${agent.resume}'`}]};
      }
      if(command==='herdr_workspace_create'){record.created.push(args);return {workspaceId:'w9',paneId:'w9:p1'};}
      if(command==='terminal_launch_plan'){
        record.plans.push(args);
        const {target,agent,terminalId}=args.request as {target:{directory:string};agent:{kind:string;resume:string};terminalId:string};
        return {steps:[{stage:'terminal',argv:[],command:`'sh' '-c' 'cd "$1" && shift && exec "$@"' 'sh' '${target.directory}' 'env' 'LAZYSH_TERMINAL=${terminalId}' '${agent.kind}' '--resume' '${agent.resume}'`}]};
      }
      // Stock Herdr has no guard: the status says so and every guarded call is refused. Only its own agent commands deliver input.
      if(command==='herdr_fresh_agent_screen'&&start.freshTheme)return themeRows??[];
      if(command==='herdr_chat'){
        const action=args.action as {kind:string;operation?:number;input?:{kind:string;rows:number;enter:boolean}};
        if(action.kind==='status')return {kind:'status',available:!!start.freshTheme};
        if(start.freshTheme){
          const destination={workspace:'w2',tab:'w2:t1',pane:'w2:p1',terminal:'term-2',runtimeGeneration:'7',viewport:{x:0,y:1,width:80,height:30}};
          if(action.kind==='observe')return {kind:'observed',server:'owned',destination};
          if(action.kind==='prepare')return {kind:'prepared',candidate:'32345678-1234-4234-8234-123456789abc',destination};
          if(action.kind==='confirm')return {kind:'bound',receipt:'42345678-1234-4234-8234-123456789abc',destination,nextOperation:1};
          if(action.kind==='capabilities')return {kind:'capabilities',pickSpace:true,asyncQuestions:true,advancedAsyncQuestions:true};
          if(action.kind==='fresh_theme_capability')return {kind:action.kind,supported:true};
          if(action.kind==='release')return {kind:'released'};
          if(action.kind==='input'&&action.input?.kind==='pick'){
            record.inputs.push(action.input);
            themeRows=action.input.enter?[]:start.freshTheme.highlighted;
            return {kind:'delivered',nextOperation:action.operation!+1};
          }
        }
        throw {kind:'herdr_chat_unavailable',message:'no guard'};
      }
      if(command==='herdr_agent_input'){if(record.inputError)throw record.inputError;record.inputs.push({target:args.target,input:args.input});return;}
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:reports};
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      if(command==='agent_reported_history_reference')return {schemaVersion:1,sessionId:String(args.agentSessionId),status:'missing'};
      if(command==='agent_herdr_conversation'){
        const target=args.target as {agentSessionId:string};record.conversations.push(target.agentSessionId);
        if(!companion)throw {kind:'herdr_conversation_companion_required',message:'Update the companion'};
        return {schemaVersion:1,agent:'claude',view:'active_branch',nextOffset:0,hasMore:false,messages:rich?richConversation:[
          {id:'p',role:'user',blocks:[{type:'text',text:'Explain the build'}]},{id:'t',role:'assistant',blocks:[{type:'tool_use',name:'Bash',text:'ls'}]},{id:'a',role:'assistant',blocks:[{type:'text',text:'The build uses Vite.'}]}]};
      }
      // Earlier sessions of the focused pane's folder, and one of them as a recorded conversation.
      if(command==='agent_history'){
        (record as unknown as {history:unknown[]}).history.push(args);
        return {schemaVersion:1,agent:args.agent,sessions:args.agent==='claude'?[{agent:'claude',sessionId:'11111111-1111-4111-8111-111111111111',title:'Add dark mode',modifiedAt:new Date(Date.now()-3600_000).toISOString(),bytes:900,
          path:'/home/owner/.claude/projects/-home-owner-dev-project-0/11111111-1111-4111-8111-111111111111.jsonl'}]:[]};
      }
      if(command==='agent_transcript')return {schemaVersion:1,agent:'claude',view:'active_branch',nextOffset:0,hasMore:false,messages:[
        {id:'ep',role:'user',blocks:[{type:'text',text:'Earlier prompt'}]},{id:'ea',role:'assistant',blocks:[{type:'text',text:'Earlier answer'}]}]};
      if(command==='multiplexer_tree')return {tmuxAvailable:false,herdrAvailable:true,zellijAvailable:false,tools:[{kind:'herdr',version:'0.9.3',support:start.launch?'full':'navigationOnly',missing:[]}],sessions:[]};
      throw new Error(`Unexpected Agent view fixture command: ${command}`);
    };
  },{companion,rich,richConversation,start});
  if(start.waits)await page.addInitScript(herdrClaudeWaits);
  if(start.dialog)await page.addInitScript(herdrModelDialog);
  if(start.suggestion)await page.addInitScript(herdrSuggestion);
  if(start.quickCommand)await page.addInitScript(herdrQuickCommand);
  if(start.fresh)await page.addInitScript(herdrFreshRuntime);
  await page.goto('/');
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
}
const herdrFixture=(page:Page)=>page.evaluate(()=>(window as unknown as {herdrFixture:{conversations:unknown[];entered:unknown[];inputs:unknown[];plans:{request:unknown}[];created:unknown[]}}).herdrFixture);
const focusPane=(page:Page,pane:string)=>page.evaluate(pane=>{(window as unknown as {herdrFixture:{focus:string}}).herdrFixture.focus=pane;},pane);

test('chooses a Claude theme before managed Herdr has a conversation',async({page})=>{
  const narrow=(page.viewportSize()?.width??0)<500;
  const initial=dialogScreen('claude-2.1.326-firstrun-theme').flatMap(row=>narrow&&row.startsWith(' Choose the text style')
    ? [' Choose the text style that looks best with',' your terminal'] : [row]);
  const highlighted=initial.map(row=>row.replace(' ❯ ✔ Auto','   ✔ Auto').replace(/^     Dark mode$/,' ❯   Dark mode'));
  await openHerdr(page,true,false,{focus:'w2:p1',freshTheme:{initial,highlighted}});
  const card=agentView(page).getByRole('region',{name:'Dialog in the terminal',exact:true});
  const dark=card.getByRole('button',{name:'Dark mode',exact:true});
  await expect(dark).toBeEnabled({timeout:10000});
  await expect(card.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  expect((await herdrFixture(page)).conversations).toEqual([]);
  expect((await herdrFixture(page)).inputs).toEqual([]);
  await dark.click();
  await expect(card).toHaveCount(0,{timeout:10000});
  expect((await herdrFixture(page)).inputs).toEqual([
    {kind:'pick',rows:1,enter:false,seen:expect.any(Array)},
    {kind:'pick',rows:0,enter:true,seen:expect.arrayContaining([' ❯   Dark mode'])},
  ]);
});

for(const same of [true,false])test(`managed Herdr: a first prompt whose report arrives while the app is closed ${same?'follows its process into the conversation':'never follows a replaced process'}`,async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',fresh:true});
  const field=agentView(page).getByRole('textbox',{name:'Draft for this terminal'}),send=agentView(page).getByRole('button',{name:'Send to the agent'});
  await field.fill('first prompt');
  await send.click();
  await expect.poll(async()=>(await persistedAgentDraft(page,'first prompt'))?.phase,{timeout:10000}).toBe('accepted');
  // Set by the next document only: the running app must not see the report before it closes.
  await page.addInitScript(same=>{sessionStorage.setItem('fresh-reported','1');if(!same)sessionStorage.setItem('fresh-runtime','d'.repeat(64));},same);
  await page.reload();
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(agentView(page).getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
  if(!same){
    // The conversation's own editor is bound and empty; the other process's prompt stays where it was.
    await field.fill('a new prompt');
    await expect(send).toBeEnabled({timeout:10000});
    expect((await persistedAgentDraft(page,'first prompt'))?.phase).toBe('accepted');
    return;
  }
  await expect(field).toHaveValue('first prompt',{timeout:15000});
  await expect(send).toBeDisabled();
  await page.evaluate(sha=>sessionStorage.setItem('fresh-confirmed',sha),(await persistedAgentDraft(page,'first prompt'))!.sha256!);
  await expect(field).toHaveValue('',{timeout:20000});
});

test('the Agent view can take the whole window and give it back, remembering the choice',async({page})=>{
  await openHerdr(page,true);
  const agent=agentView(page),header=page.locator('.workspace-header');
  await expect(header).toBeVisible();
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('button',{name:'Full window',exact:true}).click();
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await expect(agent.getByRole('button',{name:'Full window',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(header).toBeHidden();
  expect(await page.evaluate(()=>localStorage.getItem('lazysh-agent-view-full'))).toBe('1');
  await agent.getByRole('button',{name:'Full window',exact:true}).click();
  await expect(header).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem('lazysh-agent-view-full'))).toBeNull();
});

test('stock Herdr: the Agent view lists the live agents, and selecting one opens its native chat',async({page})=>{
  await openHerdr(page,true);
  const agent=agentView(page);
  // The live rows are reachable on screen and the fifty ended hook reports are not listed.
  const row=agent.locator('article.agent-card').filter({hasText:'project-5'});
  await expect(agent.locator('article.agent-card')).toHaveCount(6);
  await expect(agent.getByRole('region',{name:'Last-reported agent sessions',exact:true})).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();await expect(row).toBeInViewport();
  await expect(row).toContainText('claude');await expect(row).toContainText('/home/owner/dev/project-5');await expect(row).toContainText('[6] project-5');
  await row.getByRole('button',{name:/Open conversation/}).click();
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(agent.getByRole('region',{name:'Turn',exact:true})).toHaveCount(1);
  await expect(agent.locator('header')).toContainText('Claude Code · project-5');
  expect([...new Set((await herdrFixture(page)).conversations)]).toEqual(['00000005-0000-4000-8000-000000000000']);
  const focus={type:'focusPane',target:'w5:p1'};
  await expect.poll(async()=>(await herdrFixture(page)).entered,{message:'Opening the conversation focuses its Herdr pane'}).toEqual([focus]);
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('button',{name:'Enter session',exact:true}).click();
  await expect.poll(async()=>(await herdrFixture(page)).entered,{message:'Enter session focuses the same Herdr pane again'}).toEqual([focus,focus]);
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('stock Herdr: the composer sends through Herdr\'s own agent input, and a refused send shows one notice that keeps the draft',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1'});
  const agent=agentView(page);
  const field=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(agent.getByRole('alert')).toHaveCount(0);
  await field.fill('Run the tests');
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect.poll(async()=>(await herdrFixture(page)).inputs).toEqual([{target:{herdrSession:'owned',pane:'w2:p1',terminal:'term-2',agent:'claude',agentSessionId:'00000002-0000-4000-8000-000000000000'},input:{kind:'send',text:'Run the tests'}}]);
  await expect(field).toHaveValue('');
  await expect(agent.getByRole('alert')).toHaveCount(0);
  // The agent waits for an approval: one notice, the draft is kept, and nothing else is shown under the composer.
  const notice=await sendRefused(page,agent,'herdrFixture',{kind:'herdr_chat_blocked',message:'blocked'});
  await expect(notice).toContainText('waiting for an answer or approval');
  await expect(notice.getByRole('button',{name:'Open terminal',exact:true})).toHaveCount(0);
  await expect(notice.getByRole('button',{name:'Reconnect input',exact:true})).toBeEnabled();
  await expect(agent.getByText('Reconnect to the terminal')).toHaveCount(0);
  await expect(field).toHaveValue('Next step');
  await expectInViewport(page,notice);
  await notice.getByRole('button',{name:'Reconnect input',exact:true}).click();
  await expect(agent.getByRole('alert')).toHaveCount(0);await expect(field).toHaveValue('Next step');
  expect((await herdrFixture(page)).inputs).toHaveLength(1);
  await expect(switcher(page).getByRole('button',{name:'Agent',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('stock Herdr: a quick command\'s output is read and refreshed in the Agent view without focusing its tab or touching the draft',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',launch:true,quickCommand:true});
  const agent=agentView(page);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('Keep this draft');
  await agent.getByRole('button',{name:'Run a command in a new terminal tab'}).click();
  await agent.getByRole('textbox',{name:'Command'}).fill('npm test');
  await agent.getByRole('button',{name:'Run in new tab'}).click();
  await agent.getByRole('button',{name:'View output'}).click();
  const output=agent.getByRole('region',{name:'Command output'});
  await expect(output.locator('pre')).toHaveText('npm test passed');
  await agent.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(output.locator('pre')).toHaveText('npm test passed');
  await expect(agent.getByRole('button',{name:'Show terminal'})).toBeVisible();
  await expect(draft).toHaveValue('Keep this draft');
  const calls=await page.evaluate(()=>(window as unknown as {quickCalls:{command:string}[]}).quickCalls);
  expect(calls.map(call=>call.command)).toEqual(['terminal_tab_run','terminal_tab_output','terminal_tab_output']);
  expect((await herdrFixture(page)).inputs).toEqual([]);
});

test('stock Herdr: a permission request of the followed Claude Code agent is answered through the hook, with no key',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',waits:true});
  const agent=agentView(page);
  const dock=agent.getByRole('region',{name:'Pending approvals',exact:true});
  await expect(dock).toContainText('git push',{timeout:8000});
  const deny=dock.getByRole('button',{name:'Deny request',exact:true});
  await expect(deny).toBeEnabled();
  expect((await deny.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  await deny.click();
  await expect(dock).toHaveCount(0);
  expect(await decided(page)).toEqual([expect.objectContaining({id:'11111111-1111-4111-8111-111111111111',agentSessionId:'00000002-0000-4000-8000-000000000000',paneId:null,decision:'deny'})]);
  expect((await herdrFixture(page)).inputs).toEqual([]);
});

test('stock Herdr: the open question of the followed Claude Code agent is answered with its digit through Herdr\'s own agent input',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',waits:true});
  const card=agentView(page).getByRole('region',{name:'Question',exact:true});
  await expect(card).toContainText('Pick a color',{timeout:8000});
  await answerBlue(page,card);
  expect((await herdrFixture(page)).inputs).toEqual([{target:{herdrSession:'owned',pane:'w2:p1',terminal:'term-2',agent:'claude',agentSessionId:'00000002-0000-4000-8000-000000000000'},input:{kind:'select',option:2,of:2}}]);
});

test('stock Herdr: a typed answer picks the free-text row and goes to the pane as one literal line',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',waits:true});
  const card=agentView(page).getByRole('region',{name:'Question',exact:true});
  await card.getByLabel('Or type your own answer').fill('Green');
  const send=card.getByRole('button',{name:'Send typed answer',exact:true});
  await expect(send).toBeEnabled();
  await send.click();
  await expect(card.getByRole('status')).toContainText('Sent to the terminal');
  expect((await herdrFixture(page)).inputs.map(item=>(item as {input:unknown}).input)).toEqual([{kind:'select',option:3,of:3},{kind:'type',text:'Green'}]);
});

test('stock Herdr: the faint suggested next prompt on the pane\'s screen is the composer placeholder and chip, never a mirrored draft',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',suggestion:true});
  const agent=agentView(page),field=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await expect(field).toHaveAttribute('placeholder','commit this');
  await expect(field).toHaveValue('');
  await expect(agent.getByRole('button',{name:'Use suggestion: commit this'})).toBeVisible();
  await expect(agent.getByText(/Mirrored from the terminal|Not mirrored/)).toHaveCount(0);
});

test('stock Herdr: a list dialog open on the followed agent\'s pane is answered with the arrows and Enter a person presses, after reading the highlight back',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',dialog:true});
  const {dialog,sonnet}=await modelCard(page,agentView(page));
  await sonnet.click();
  await expect(dialog).toHaveCount(0,{timeout:10000});
  expect((await herdrFixture(page)).inputs.map(item=>(item as {input:unknown}).input)).toEqual([{kind:'pick',rows:-1,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});

test('stock Herdr with an old companion: the Agent view says to update it and still enters the pane',async({page})=>{
  await openHerdr(page,false);
  const agent=agentView(page);
  await agent.locator('article.agent-card').filter({hasText:'project-0'}).getByRole('button',{name:/Open conversation/}).click();
  await expect(agent.getByRole('alert')).toContainText('too old to read agent conversations');
  await expect(agent.getByRole('alert')).toBeInViewport();
  await expect(agent.getByRole('button',{name:'Host companion installation',exact:true})).toBeVisible();
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('button',{name:'Enter session',exact:true}).click();
  await expect.poll(async()=>(await herdrFixture(page)).entered).toEqual([{type:'focusPane',target:'w0:p1'},{type:'focusPane',target:'w0:p1'}]); // the pick focuses the pane, then Enter session does
});

test('a selected conversation keeps its chrome to one compact row and shows harness records as events, not raw tags',async({page},testInfo)=>{
  await openHerdr(page,true,true);
  const agent=agentView(page);
  await agent.locator('article.agent-card').filter({hasText:'project-0'}).getByRole('button',{name:/Open conversation/}).click();
  await expect(agent.getByText('v0.158.0 is published.',{exact:true})).toBeVisible();
  const flow=agent.getByRole('region',{name:'Conversation messages',exact:true});
  // Nothing but the one header row sits between the session header and the first message.
  const header=await agent.locator('header').boundingBox(),first=await flow.boundingBox(),shell=await page.locator('.workspace-header').boundingBox();
  expect(header!.height).toBeLessThanOrEqual(48);
  expect(first!.y).toBeLessThanOrEqual(header!.y+header!.height+1);
  // On a phone the session header is the only thing above that row.
  if(testInfo.project.name==='phone')expect(first!.y-(shell!.y+shell!.height)).toBeLessThanOrEqual(52);
  await expect(agent.getByRole('button',{name:'Back to sessions'})).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Enter session'})).toHaveCount(0);
  await expect(agent.getByText(/not verified as belonging|association with this pane is unverified/)).toHaveCount(0);
  // The injected notification is a muted event row; the person's bubble is only what they typed. Counters are not in the flow.
  await expect(flow).not.toContainText(/<task-notification|inputTokens|cacheReadTokens|<task-id>/);
  await expect(flow.getByRole('article',{name:'user',exact:true})).toHaveText(['Explain the build']);
  await expect(flow.getByText(/^Task notification/)).toHaveText('Task notification · version PR #624 checks green');
  // The caveat, Back and Enter and the counters stay one tap away.
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  const menu=agent.getByRole('group',{name:'Agent view options',exact:true});
  await expect(menu.getByRole('button',{name:'Back to sessions',exact:true})).toBeVisible();
  await expect(menu.getByRole('button',{name:'Enter session',exact:true})).toBeVisible();
  await expect(menu).toContainText('not verified as belonging to this terminal');
  await expect(menu).toContainText('Last response: 2 input, 114 output, 153,532 cache read, 472 cache write tokens');
  expect((await menu.boundingBox())!.x).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('the bound composer is one line with a visible Send control beside it and the conversation keeps the screen',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true}),stage=agent.getByRole('button',{name:'Send to the agent',exact:true});
  const [field,send,composer,flow]=await Promise.all([draft.boundingBox(),stage.boundingBox(),agent.getByRole('form',{name:'Transcript draft',exact:true}).boundingBox(),agent.getByRole('region',{name:'Conversation messages',exact:true}).boundingBox()]);
  expect(field!.height).toBeLessThanOrEqual(48);
  expect(send!.y).toBeLessThan(field!.y+field!.height);expect(send!.x).toBeGreaterThan(field!.x+field!.width-1);
  expect(composer!.height).toBeLessThanOrEqual(150);
  const surface=agent.locator('.agent-composer-field');
  await expect(surface).toHaveCSS('backdrop-filter', 'blur(16px) saturate(1.15)');
  await page.emulateMedia({contrast:'more'});
  await expect(surface).toHaveCSS('backdrop-filter', 'none');
  await page.emulateMedia({contrast:null});
  // The composer grows with its text and stays within the screen.
  await draft.fill('one\ntwo\nthree');
  expect((await draft.boundingBox())!.height).toBeGreaterThan(field!.height+20);
  expect(flow!.height).toBeGreaterThan(page.viewportSize()!.height*0.5);
});

/** Opens the Agent view with the synthetic host's `transcript-watch` in the given mode. */
async function openLive(page:Page,mode:Fixture['watchMode']) {
  await open(page);
  await page.evaluate(mode=>{window.agentView.watchMode=mode;},mode);
  return showAgent(page);
}
const flowOf=(agent:ReturnType<typeof agentView>)=>agent.getByRole('region',{name:'Conversation messages',exact:true});
const watchState=(agent:ReturnType<typeof agentView>)=>agent.locator('section.chat-panel');

test('live: a reply that grows in parts is patched in place over one channel, without polling, a reload or a scroll jump',async({page})=>{
  const agent=await openLive(page,'stream');
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  const flow=flowOf(agent);
  // Enough earlier turns that the reader can be well above the tail.
  await page.evaluate(()=>{
    const fixture=window.agentView;
    for(let index=1;index<=12;index++)fixture.turns.push({prompt:`Earlier question ${index}`,answer:`Earlier answer ${index}`});
    fixture.emit({type:'snapshot',gen:2,seq:2,entries:fixture.messages().map(message=>({id:(message as {id:string}).id,rev:1,message}))});
  });
  await expect(flow.getByText('Earlier answer 12',{exact:true})).toBeVisible();
  const polls=(await fixture(page)).polls;
  await expect.poll(()=>flow.evaluate(node=>node.scrollHeight-node.clientHeight-node.scrollTop)).toBeLessThan(30);
  // Scroll up to an earlier answer and remember the element and the offset.
  const earlier=flow.getByText('Earlier answer 3',{exact:true});
  await earlier.scrollIntoViewIfNeeded();
  await earlier.evaluate(node=>{node.closest('article')!.setAttribute('data-original','');});
  await flow.evaluate(node=>{node.scrollTop-=40;node.dispatchEvent(new Event('scroll'));});
  await expect(agent.getByRole('button',{name:'Jump to latest',exact:true})).toBeVisible();
  const top=await flow.evaluate(node=>node.scrollTop);
  const at=await earlier.evaluate(node=>node.getBoundingClientRect().top);
  // The last answer arrives in three parts, and an earlier one is revised in place meanwhile.
  const last=`a${12}`;
  const parts=['The build','The build uses','The build uses Vite and a test run.'];
  for(const [index,text] of parts.entries()) {
    await page.evaluate(({text,index,last})=>{
      const fixture=window.agentView;fixture.turns[12].answer=text;
      fixture.emit({type:'delta',gen:2,seq:3+index,upserts:[{id:last,rev:2+index,message:{id:last,role:'assistant',blocks:[{type:'text',text}]}}],drops:[]});
    },{text,index,last});
    await expect(flow.getByText(text,{exact:true})).toBeVisible();
  }
  await page.evaluate(()=>window.agentView.emit({type:'delta',gen:2,seq:6,upserts:[{id:'a3',rev:2,message:{id:'a3',role:'assistant',blocks:[{type:'text',text:'Earlier answer 3, revised'}]}}],drops:[]}));
  await expect(flow.getByText('Earlier answer 3, revised',{exact:true})).toBeVisible();
  // Nothing was replaced and the reader did not move: same element, same offset, same scroll position.
  await expect(flow.locator('article[data-original]')).toHaveCount(1);
  expect(await flow.evaluate(node=>node.scrollTop)).toBe(top);
  expect(Math.abs((await flow.getByText('Earlier answer 3, revised',{exact:true}).evaluate(node=>node.getBoundingClientRect().top))-at)).toBeLessThan(2);
  await expect(agent.getByRole('button',{name:'Jump to latest',exact:true})).toBeVisible();
  // Jump to latest returns to the tail, where the new text is.
  await agent.getByRole('button',{name:'Jump to latest',exact:true}).click();
  await expect(flow.getByText(parts[2],{exact:true})).toBeInViewport();
  await page.waitForTimeout(3000);
  expect((await fixture(page)).polls).toBe(polls);
});

test('live: the stream follows the tail while the reader is there and shows the agent working',async({page})=>{
  const agent=await openLive(page,'stream');
  const flow=flowOf(agent);
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  await page.evaluate(()=>{
    const fixture=window.agentView;
    for(let index=1;index<=12;index++)fixture.turns.push({prompt:`Question ${index}`,answer:`Answer ${index}`});
    fixture.emit({type:'snapshot',gen:2,seq:2,activity:'working',entries:fixture.messages().map(message=>({id:(message as {id:string}).id,rev:1,message}))});
  });
  await expect(agent.locator('.agent-working-row')).toHaveText(/^Working · /);
  await expect(flow.getByText('Answer 12',{exact:true})).toBeInViewport();
  const elapsed=await page.evaluate(()=>new Promise<number>(resolve=>{
    const started=performance.now();
    new MutationObserver((_records,observer)=>{
      if(document.body.textContent?.includes('Fresh answer')){observer.disconnect();resolve(performance.now()-started);}
    }).observe(document.body,{childList:true,subtree:true,characterData:true});
    const fixture=window.agentView;fixture.turns.push({prompt:'Fresh question',answer:'Fresh answer'});
    fixture.emit({type:'delta',gen:2,seq:3,upserts:fixture.messages().slice(-3).map(message=>({id:(message as {id:string}).id,rev:1,message})),drops:[],activity:null});
  }));
  console.log(`stream frame to rendered card: ${elapsed.toFixed(0)} ms`);
  expect(elapsed).toBeLessThan(500);
  await expect(flow.getByText('Fresh answer',{exact:true})).toBeInViewport();
});

test('search and the history choice fit the compact header, and search jumps to a match',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const header=agent.locator('header');
  const before=(await header.boundingBox())!.height;
  await header.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('group',{name:'Agent view options'}).getByRole('button',{name:'Search conversation',exact:true}).click();
  const search=agent.getByRole('search',{name:'Search conversation',exact:true});
  await search.getByRole('searchbox').fill('vite');
  await expect(search.getByRole('status')).toHaveText('1 of 1');
  expect((await header.boundingBox())!.height).toBe(before);
  expect((await search.boundingBox())!.height).toBeLessThanOrEqual(48);
  await expect(header.getByRole('button',{name:'Agent view options',exact:true})).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await search.getByRole('button',{name:'Close search',exact:true}).click();
  await header.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('button',{name:'Conversation only',exact:true}).click();
  await expect(agent.locator('details.agent-turn-activity')).toBeHidden();
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
});

test('delayed: without a watch channel the view polls every 2 seconds and says it can lag',async({page})=>{
  const agent=await openLive(page,'off');
  await expect(agent.getByText('Live updates are unavailable, so this view refreshes every 2 seconds and can lag.',{exact:true})).toBeVisible();
  await expect(watchState(agent)).toHaveAttribute('data-watch','delayed');
  const polls=(await fixture(page)).polls;
  await page.evaluate(()=>window.agentView.turns.push({prompt:'Typed in the terminal',answer:'Answered by polling'}));
  await expect(agent.getByText('Answered by polling',{exact:true})).toBeVisible({timeout:6000});
  expect((await fixture(page)).polls).toBeGreaterThan(polls);
});

test('an old host companion: the view says what to update, offers the installation and keeps polling',async({page})=>{
  const agent=await openLive(page,'old');
  await expect(agent.getByText(/Live updates need a newer host companion/)).toBeVisible();
  await expect(watchState(agent)).toHaveAttribute('data-watch','unsupported');
  await page.evaluate(()=>window.agentView.turns.push({prompt:'Typed in the terminal',answer:'Answered by polling'}));
  await expect(agent.getByText('Answered by polling',{exact:true})).toBeVisible({timeout:6000});
  await expect(agent.getByRole('button',{name:'Host companion installation',exact:true})).toBeVisible();
});

test('the session info sheet lists MCP servers, skills and instruction files inside the screen on a phone and a desktop',async({page})=>{
  await open(page);
  await page.evaluate(()=>{window.agentView.session={model:'claude-opus-5-5',info:{
    mcp:[{name:'ai-memory',state:'connected',toolCount:20},{name:'claude.ai Claude Docs',state:'connected',toolCount:4},{name:'codegraph',state:'failed'}],
    skills:Array.from({length:64},(_,index)=>`skill-number-${index}`),agents:['Explore','Plan'],
    instructionFiles:[{name:'.claude/CLAUDE.md',kind:'User'},{name:'app/CLAUDE.md',kind:'Project'}]}};});
  const agent=await showAgent(page);
  const header=agent.locator('header');
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(44);
  await header.getByRole('button',{name:'Agent view options',exact:true}).click();
  await agent.getByRole('group',{name:'Agent view options',exact:true}).getByRole('button',{name:'Session info',exact:true}).click();
  const sheet=agent.getByRole('dialog',{name:'Session info',exact:true});
  await expect(sheet.getByText('codegraph',{exact:true})).toBeVisible();
  await expect(sheet.getByText('Failed to connect',{exact:true})).toBeVisible();
  await expect(sheet.getByText('app/CLAUDE.md',{exact:true})).toBeVisible();
  await expect(sheet.getByRole('button',{name:'Terminal',exact:true})).toHaveCount(0);
  await expect(sheet.getByText(/Read-only, as the agent recorded it/)).not.toContainText(/terminal/i);
  const box=(await sheet.boundingBox())!, view=page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(view.width);expect(box.y+box.height).toBeLessThanOrEqual(view.height);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  // 64 skills do not grow the sheet past the screen: it scrolls inside itself.
  expect(await sheet.evaluate(node=>node.scrollHeight>node.clientHeight)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
});

test('leaving the Agent view closes the channel and coming back opens a new one',async({page})=>{
  const agent=await openLive(page,'stream');
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect.poll(async()=>(await fixture(page)).watchStops).toBe(1);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
});

test('Herdr: the Agent view opens the focused pane\'s chat by itself and re-links when focus moves',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1'});
  const agent=agentView(page);
  // No list and no pick: the agent of the focused pane is the chat, named by its folder.
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(agent.locator('header')).toContainText('Claude Code · project-2');
  await expect(agent.locator('article.agent-card')).toHaveCount(0);
  expect([...new Set((await herdrFixture(page)).conversations)]).toEqual(['00000002-0000-4000-8000-000000000000']);
  // Focusing another workspace re-links within one poll; the old pane's chat does not stay.
  await focusPane(page,'w4:p1');
  await expect(agent.locator('header')).toContainText('Claude Code · project-4',{timeout:8000});
  expect([...new Set((await herdrFixture(page)).conversations)].at(-1)).toBe('00000004-0000-4000-8000-000000000000');
  // A pane without an agent while agents run: the live list, with the reason, never the previous chat.
  await focusPane(page,'w0:p2');
  await expect(agent.getByText('No agent runs in the focused pane. Choose a live agent.',{exact:true})).toBeVisible({timeout:8000});
  await expect(agent.locator('article.agent-card')).toHaveCount(6);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toHaveCount(0);
  // Picking one marks it as not this pane's; moving focus back to an agent pane drops the pick.
  await agent.locator('article.agent-card').filter({hasText:'project-5'}).getByRole('button',{name:/Open conversation/}).click();
  await expect(agent.locator('header')).toContainText('Not this pane');
  await focusPane(page,'w1:p1');
  await expect(agent.locator('header')).toContainText('Claude Code · project-1',{timeout:8000});
  await expect(agent.locator('header')).not.toContainText('Not this pane');
});

test('Herdr: with no agent running the Agent view offers to start one through the workspace launcher',async({page})=>{
  await openHerdr(page,true,false,{focus:'w0:p2',agents:0,launch:true});
  const agent=agentView(page);
  await expect(agent.getByText('No agent is running in this session.',{exact:true})).toBeVisible();
  await expect(agent.locator('article.agent-card')).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Start Claude Code',exact:true})).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await agent.getByRole('button',{name:'Start an agent',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'New Herdr workspace'});
  await expect(dialog.getByRole('radio',{name:'Yes, start an agent'})).toBeChecked();
  await dialog.getByRole('button',{name:'Cancel'}).click();
  expect((await herdrFixture(page)).entered).toEqual([]);
});

test('Herdr without the launcher: the earlier sessions of the pane folder open read-only, and native resume reviews a new child session without staging',async({page})=>{
  await openHerdr(page,true,false,{focus:'w0:p2',agents:0,launch:false});
  const agent=agentView(page);
  await page.evaluate(()=>{const drafts:unknown[]=[];(window as unknown as {drafts:unknown[]}).drafts=drafts;window.addEventListener('lazysh-prompt-draft',event=>drafts.push((event as CustomEvent).detail));});
  await agent.getByRole('button',{name:'Earlier sessions',exact:true}).click();
  const list=agent.getByRole('region',{name:'Earlier sessions in this folder',exact:true});
  const open=list.getByRole('button',{name:/^Claude Code · Add dark mode · /});
  await expect(open).toBeVisible();
  // The development server mounts effects twice; the set of requests is what counts.
  expect([...new Set((await page.evaluate(()=>(window as unknown as {herdrFixture:{history:unknown[]}}).herdrFixture.history)).map(call=>JSON.stringify(call)))].map(call=>JSON.parse(call))).toEqual([
    {sessionId:'display-owned',agent:'claude',folder:'/home/owner/dev/project-0'},{sessionId:'display-owned',agent:'codex',folder:'/home/owner/dev/project-0'}]);
  const box=(await list.boundingBox())!,view=page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(view.width);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await open.click();
  await expect(agent.getByText('Earlier answer',{exact:true})).toBeVisible();
  // A past session is read, not driven: no composer, no Not-this-pane marker.
  await expect(agent.getByRole('textbox')).toHaveCount(0);
  await expect(agent.locator('header')).toContainText('Claude Code · Add dark mode');
  await expect(agent.locator('header')).not.toContainText('Not this pane');
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await expect(agent.getByRole('button',{name:'Resume in the terminal',exact:true})).toHaveCount(0);
  await expect(agent.getByText('An earlier session, read-only. Resume opens a new Agent view session once you review the commands.')).toBeVisible();
  await agent.getByRole('button',{name:'Resume in a new session',exact:true}).click();
  const review=page.getByRole('dialog',{name:'Resume in a new session',exact:true});
  await expect(review.locator('ol code').last()).toContainText("'claude' '--resume' '11111111-1111-4111-8111-111111111111'");
  expect((await herdrFixture(page)).plans.at(-1)).toMatchObject({request:{target:{directory:'/home/owner/dev/project-0'},agent:{kind:'claude',resume:'11111111-1111-4111-8111-111111111111'},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)}});
  await review.getByRole('button',{name:'Cancel',exact:true}).click();
  expect((await herdrFixture(page)).created).toEqual([]);
  await expect(switcher(page).getByRole('button',{name:'Agent',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(await page.evaluate(()=>(window as unknown as {drafts:unknown[]}).drafts)).toEqual([]);
});

test('Herdr with the launcher: Resume shows the commands, then starts the resume command in a new workspace and follows it',async({page})=>{
  await openHerdr(page,true,false,{focus:'w0:p2',agents:0,launch:true});
  const agent=agentView(page);
  await page.evaluate(()=>{const drafts:unknown[]=[];(window as unknown as {drafts:unknown[]}).drafts=drafts;window.addEventListener('lazysh-prompt-draft',event=>drafts.push((event as CustomEvent).detail));});
  await agent.getByRole('button',{name:'Earlier sessions',exact:true}).click();
  await agent.getByRole('region',{name:'Earlier sessions in this folder',exact:true}).getByRole('button',{name:/^Claude Code · Add dark mode · /}).click();
  await expect(agent.getByText('Earlier answer',{exact:true})).toBeVisible();
  await agent.getByRole('button',{name:'Agent view options',exact:true}).click();
  await expect(agent.getByRole('button',{name:'Resume in the terminal',exact:true})).toHaveCount(0);
  await agent.getByRole('button',{name:'Resume in a new pane',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Resume in a new pane',exact:true});
  const session='11111111-1111-4111-8111-111111111111';
  await expect(dialog.locator('ol code').last()).toContainText(`'--' '--resume' '${session}'`);
  await fitsWidth(page);
  // Reviewing runs nothing; confirming runs exactly the reviewed request.
  const [plan]=(await herdrFixture(page)).plans;
  expect(plan).toEqual({name:'owned',request:{target:{type:'directory',label:'project-0',directory:'/home/owner/dev/project-0'},agent:{kind:'claude',name:expect.stringMatching(/^claude-[0-9a-f]{8}$/),resume:session}}});
  expect((await herdrFixture(page)).created).toEqual([]);
  await dialog.getByRole('button',{name:'Resume in a new pane',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await herdrFixture(page)).created).toEqual([{sessionId:'display-owned',name:'owned',request:plan!.request}]);
  // The new workspace is focused so the pane link follows its agent, and nothing was staged in the terminal.
  await expect.poll(async()=>(await herdrFixture(page)).entered).toEqual([{type:'focusWorkspace',target:'w9'}]);
  expect(await page.evaluate(()=>(window as unknown as {drafts:unknown[]}).drafts)).toEqual([]);
});

/** A pane running OpenCode, whose session is in its database, with the Agent view shown. */
async function showOpenCode(page:Page,recordedPage:unknown=opencodePage) {
  await page.addInitScript(fixture=>{(window as unknown as {opencodeFixture:unknown}).opencodeFixture=fixture;},{session:opencodeSession,database:opencodeDatabase,discovery:opencodeDiscovery,page:recordedPage});
  await open(page);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  return agentView(page);
}
test('OpenCode recorded provider and tool failures stay in native Agent view',async({page})=>{
  const messages=[opencodePage.messages[0],{id:'owned-failure',role:'assistant',blocks:[{type:'text',text:'Agent response failed; error details unavailable.',responseFailure:'authentication'}]},
    {id:'owned-tool-failure',role:'assistant',blocks:[{type:'tool_use',id:'owned-read',name:'read',status:'failed',text:'{}'},
      {type:'tool_result',id:'owned-read',name:'read',status:'failed',isError:true,text:'Tool failed; inspect the host agent terminal'}]}];
  const agent=await showOpenCode(page,{...opencodePage,messages});
  await expect(agent.getByRole('status',{name:'Agent response failed'})).toContainText('The provider rejected authentication.');
  await agent.locator('.agent-turn-activity > summary').first().click();
  const tool=agent.locator('details.agent-tool').first();await tool.locator('summary').click();
  await expect(tool.getByRole('note')).toContainText('This content is not available in the recorded conversation.');
  await expect(agent.getByText(/inspect the host agent terminal/)).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toBeVisible();
  expect(await page.evaluate(()=>window.agentView.inputs.filter(action=>action.kind==='input'))).toEqual([]);
});
test('OpenCode: the pane\'s session is read from its database, and the prompt goes through the guarded input with that session',async({page})=>{
  const agent=await showOpenCode(page);
  await expect(agent.getByText('reply with the single word ok',{exact:true})).toBeVisible();
  await expect(agent.getByText('ok',{exact:true})).toBeVisible();
  await expect(agent.locator('header')).toContainText('OpenCode');
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('Run the tests');
  await expectInViewport(page,draft);
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentView.inputs.filter(action=>(action as {input?:{kind:string}}).input?.kind==='send').length)).toBe(1);
  const sent=await page.evaluate(()=>window.agentView.inputs.find(action=>(action as {input?:{kind:string}}).input?.kind==='send'));
  expect(sent).toMatchObject({input:{kind:'send',text:'Run the tests'},source:{agent:'opencode',path:opencodeDatabase,transcriptSessionId:opencodeSession,view:'conversation'}});
  // No mode switch or file picker that only another agent has verified.
  await expect(agent.getByRole('button',{name:/mode/i})).toHaveCount(0);
});

test('OpenCode live: the stream is opened for the pane\'s database session and a reply grows over it without polling',async({page})=>{
  await page.addInitScript(fixture=>{(window as unknown as {opencodeFixture:unknown}).opencodeFixture=fixture;},{session:opencodeSession,database:opencodeDatabase,discovery:opencodeDiscovery,page:opencodePage});
  await open(page);
  await page.evaluate(()=>{window.agentView.watchMode='stream';});
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  expect((await fixture(page)).watchTargets).toEqual([{kind:'path',agent:'opencode',path:opencodeDatabase,transcriptSessionId:opencodeSession}]);
  await expect(agent.getByText('ok',{exact:true})).toBeVisible();
  const polls=(await fixture(page)).polls;
  const reply=opencodePage.messages[1];
  await page.evaluate(([entry])=>window.agentView.emit({type:'delta',gen:1,seq:2,upserts:[{id:entry.id,rev:2,message:{...entry,blocks:[{type:'text',text:'ok, and more'}]}}],drops:[]}),[reply] as const);
  await expect(agent.getByText('ok, and more',{exact:true})).toBeVisible();
  expect((await fixture(page)).polls).toBe(polls);
});
/** OpenCode 2.3.2 draws a modal on a panel colour and marks its highlighted row, or button, by a background colour alone (`src/test/agentDialogs/opencode-2.3.2-*.ansi.txt`); drawn here at a phone's width with the same colours and structure. */
async function showOpenCodeModal(page:Page,modal:'models'|'update',highlighted:number) {
  await page.evaluate(([modal,highlighted])=>{
    const panel='\x1b[48;2;20;20;20m',accent='\x1b[48;2;250;178;131m\x1b[1m',reset='\x1b[0m',width=36;
    const plain=(text='')=>`${panel}${`  ${text}`.padEnd(width)}${reset}`;
    const title=(text:string)=>`${panel}  \x1b[1m${text}${reset}${panel}${' '.repeat(width-6-text.length)}esc  ${reset}`;
    const row=(text:string,on:boolean)=>on?`${panel} ${accent}${` ${text}`.padEnd(width-2)}${panel} ${reset}`:plain(text);
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H${rows.join('\r\n')}`)]});
    const models=['Big Pickle','DeepSeek V4.1 Flash','Muse Ember 1.1','Tinsel Alpha'];
    const screen=(at:number)=>modal==='models'
      ?[plain(),title('Select model'),plain(),plain('Search'),plain(),...models.map((name,index)=>row(name,index===at)),plain()]
      :[plain(),title('Update available'),plain('An update is available.'),plain('After installing, you will be'),plain('prompted to restart OpenCode.'),plain(),
        `${panel}${' '.repeat(width-16)}${at===0?`${accent} Skip ${panel} `:'  Skip '}${at===1?`${accent} Update ${panel} `:' Update '}${reset}`,plain()];
    let at=highlighted;
    // The TUI reacts to the keys the guarded input delivers: the highlight moves, Enter closes the modal.
    window.agentView.onKeys=input=>{if(input.kind!=='pick')return;if(input.enter)draw(['  Build · Big Pickle OpenCode']);else{at+=input.rows as number;draw(screen(at));}};
    draw(screen(at));
  },[modal,highlighted] as const);
}
test('OpenCode: a modal whose highlight is a colour is answered with the arrows, the highlight read back from the cell colours, then Enter',async({page})=>{
  const agent=await showOpenCode(page);
  await expect(agent.getByText('ok',{exact:true})).toBeVisible();
  await showOpenCodeModal(page,'models',0);
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:'Select model'})).toBeVisible({timeout:8000});
  await expect(dialog.getByRole('button',{name:/^Big Pickle/})).toHaveAttribute('aria-current','true');
  const tinsel=dialog.getByRole('button',{name:/^Tinsel Alpha/});
  await expect(tinsel).toBeEnabled();
  expect((await tinsel.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  await dockFits(page,dialog);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  await tinsel.click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input))
    .toEqual([{kind:'pick',rows:3,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});
test('OpenCode: Update available offers Skip and Update, never shows Update as chosen, says it installs a new version, and moves the buttons with Left and Right',async({page})=>{
  const agent=await showOpenCode(page);
  await expect(agent.getByText('ok',{exact:true})).toBeVisible();
  await showOpenCodeModal(page,'update',1);
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog.getByRole('heading',{name:'Update available'})).toBeVisible({timeout:8000});
  await expect(dialog).toContainText('installs a new version');
  await expect(dialog.getByRole('button',{name:'Skip',exact:true})).toBeFocused();
  await expect(dialog.getByRole('button',{name:'Skip',exact:true})).toBeEnabled();
  await expect(dialog.getByRole('button',{name:'Update',exact:true})).not.toHaveAttribute('aria-current','true');
  await dockFits(page,dialog);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  // Update installs: nothing is sent until the person confirms.
  await dialog.getByRole('button',{name:'Update',exact:true}).click();
  const confirm=dialog.getByRole('region',{name:'Confirm an update',exact:true});
  await expect(confirm).toContainText('OpenCode updater');
  await dialog.getByRole('button',{name:'Update',exact:true}).click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button',{name:'Back',exact:true}).click();
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').length).toBe(before);
  await dialog.getByRole('button',{name:'Skip',exact:true}).click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input))
    .toEqual([{kind:'pick',rows:-1,enter:false,across:true,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});
test('OpenCode: a question whose highlight is a text colour is answered with Down, the highlight read back, then Enter',async({page})=>{
  const agent=await showOpenCode(page);
  await expect(agent.getByText('ok',{exact:true})).toBeVisible();
  await page.evaluate(()=>{
    const ink=(rgb:string,text:string)=>`\x1b[38;2;${rgb}m${text}\x1b[38;2;255;255;255m`,dim=(text:string)=>ink('128;128;128',text),accent=(text:string)=>ink('118;153;254',text);
    const draw=(rows:string[])=>window.agentView.channels['display-work'].onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[H\x1b[38;2;255;255;255m${rows.join('\r\n')}`)]});
    const screen=(at:number)=>['┃','┃  '+dim('Questions'),'┃','┃  Which database should be used?','┃',
      ...['SQLite','Postgres','Type your own answer'].map((name,index)=>`┃  ${(index===at?accent:dim)(`${index+1}.`)} ${index===at?accent(name):name}${index<2?`\r\n┃     ${dim('A database')}`:''}`),
      '┃',`┃  ↑↓ ${dim('select')}  enter ${dim('submit')}  esc ${dim('dismiss')}`,'┃'];
    let at=0;
    window.agentView.onKeys=input=>{if(input.kind!=='pick')return;if(input.enter)draw(['  Build · Big Pickle OpenCode']);else{at+=input.rows as number;draw(screen(at));}};
    draw(screen(at));
  });
  const dialog=agent.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(dialog).toContainText('Which database should be used?',{timeout:8000});
  const postgres=dialog.getByRole('button',{name:/^Postgres/});
  await expect(postgres).toBeEnabled();
  await dockFits(page,dialog);
  const before=(await fixture(page)).inputs.filter(action=>action.kind==='input').length;
  await postgres.click();
  await expect(dialog).toHaveCount(0,{timeout:8000});
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input').slice(before).map(action=>action.input))
    .toEqual([{kind:'pick',rows:1,enter:false,seen:expect.any(Array)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
});
/** A native read-only view has no handoff or composer and sends nothing; the explicit view switch still works. */
async function expectNativeReadOnly(page:Page,agent:Locator) {
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  await expect(agent.getByRole('textbox')).toHaveCount(0);
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(switcher(page).getByRole('button',{name:'Terminal',exact:true})).toHaveAttribute('aria-pressed','true');
}
for(const records of [copilotRecords,kimiRecords,droidRecords,qwenRecords]) {
  test(`${records.agent}: the records of the pane's session show read-only under the partial label, with native state and no composer`,async({page})=>{
    await page.addInitScript(fixture=>{(window as unknown as {recordsFixture:unknown}).recordsFixture=fixture;},records);
    await open(page);
    await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
    const agent=agentView(page);
    await expect(agent.locator('header')).toContainText(records.agent);
    await expect(agent.locator('header')).toContainText('Working');
    const turn=agent.getByRole('region',{name:'Turn'});
    // The prompt and the final answer; the lines the agent wrote between tool calls fold into the turn's activity.
    const lines=(records.page.messages as {blocks:{type:string;text?:string}[]}[]).flatMap(message=>message.blocks).filter(block=>block.type==='text').map(block=>block.text!);
    for(const line of [lines[0],lines.at(-1)!])await expect(turn.getByText(line,{exact:true})).toBeVisible();
    await expect(agent.getByText(`Partial: these are the records ${records.agent} wrote for this pane`,{exact:false})).toBeVisible();
    await expect(agent.getByRole('button',{name:'Send to the agent',exact:true})).toHaveCount(0);
    await expectInViewport(page,agent.getByText(`Partial: these are the records ${records.agent} wrote for this pane`,{exact:false}));
    await expectNativeReadOnly(page,agent);
  });
}

test('an agent the view cannot read yet is named in the read-only Agent view without a composer, never a guessed conversation',async({page})=>{
  await page.addInitScript(()=>{(window as unknown as {reportedAgent:string}).reportedAgent='Amp';});
  await open(page);
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  const agent=agentView(page);
  await expect(agent.locator('header')).toContainText('Amp');
  await expect(agent.getByText('This view shows only the last reported state of Amp. Its native conversation is not available yet.',{exact:true})).toBeVisible();
  await expectNativeReadOnly(page,agent);
});

test('Enter sends from a hardware keyboard and stays a line break on a touch keyboard; Stop reaches the terminal once',async({page},testInfo)=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await expect(agent.getByRole('button',{name:'Request stop',exact:true})).toBeVisible();
  await draft.fill('First line');
  await draft.press('Shift+Enter');await draft.pressSequentially('second line');
  await expect(draft).toHaveValue('First line\nsecond line');
  await draft.press('Enter');
  if(testInfo.project.name==='phone') {
    await expect(draft).toHaveValue('First line\nsecond line\n');
    await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  }
  await expect(agent.getByText('Answered: First line\nsecond line',{exact:false})).toBeVisible({timeout:6000});
  await expect(draft).toHaveValue('');
  const sent=(await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='send');
  expect(sent).toHaveLength(1);
  await agent.getByRole('button',{name:'Request stop',exact:true}).click();
  expect((await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='request_stop')).toHaveLength(0);
  await agent.getByRole('button',{name:'Tap again to stop the agent',exact:true}).click();
  await expect.poll(async()=>(await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='request_stop').length).toBe(1);
});

test('Stop shows only while the agent runs a turn: Send and the composer keep their place when it goes, and its focus moves to the message box',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const stop=agent.getByRole('button',{name:'Request stop',exact:true}),send=agent.getByRole('button',{name:'Send to the agent',exact:true});
  const composer=agent.getByRole('region',{name:'Message composer'}),draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  // The working line under the composer goes with the turn and moves the whole composer; what Stop must not move is Send inside it.
  const geometry=async()=>{
    const [sent,box]=await Promise.all([send.boundingBox(),composer.boundingBox()]);
    return {send:{width:sent!.width,height:sent!.height,right:box!.x+box!.width-sent!.x,bottom:box!.y+box!.height-sent!.y},composer:{x:box!.x,width:box!.width,height:box!.height}};
  };
  await expect(stop).toBeVisible();
  const target=await stop.boundingBox();expect([target!.width,target!.height]).toEqual([44,44]);
  // The quick inserts show while the field has the focus, so both measures are taken with it focused.
  await draft.focus();
  const working=await geometry();
  await stop.focus();
  // The agent finished its turn: Stop goes after a short grace, hands its focus to the message box, and nothing else moves.
  await page.evaluate(()=>{window.agentView.state='done';});
  await expect(stop).toHaveCount(0,{timeout:10000});
  await expect(draft).toBeFocused();
  const idle=await geometry();
  expect(idle).toEqual(working);
  await expect(send).toBeVisible();
  // A new turn brings it back at once.
  await page.evaluate(()=>{window.agentView.state='working';});
  await expect(stop).toBeVisible({timeout:10000});
  expect(await geometry()).toEqual(working);
});

test('a message queued while the agent works shows as a card between the turns and the composer, and goes once taken',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  await page.evaluate(()=>{window.agentView.queued=[{text:'then run the tests'},{text:'and update the docs'}];});
  const cards=agent.getByRole('region',{name:'Queued messages',exact:true});
  await expect(cards).toBeVisible({timeout:6000});
  await expect(cards.getByRole('article')).toHaveText([/Queued.*then run the tests/s,/Queued.*and update the docs/s]);
  const [box,composer]=await Promise.all([cards.boundingBox(),agent.getByRole('form',{name:'Transcript draft',exact:true}).boundingBox()]);
  expect(box!.y+box!.height).toBeLessThanOrEqual(composer!.y+1);expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.evaluate(()=>{window.agentView.queued=[];});
  await expect(cards).toHaveCount(0,{timeout:6000});
});

test('holds Send while the agent waits for an answer, so Enter cannot answer its dialog, and sends the kept draft once it is answered',async({page},testInfo)=>{
  await open(page);
  await page.evaluate(()=>{window.agentView.state='needs_attention';window.agentView.summary='Bash';});
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('no, use the trash instead');
  const send=agent.getByRole('button',{name:'Send to the agent',exact:true});
  await expect(agent.getByText(/The agent is waiting for your answer/)).toBeVisible({timeout:8000});
  await expect(send).toBeDisabled();
  // A dialog is open: Escape would not interrupt a turn, so there is no Stop beside the held Send.
  await expect(agent.getByRole('button',{name:'Request stop',exact:true})).toHaveCount(0);
  // A touch keyboard keeps Enter as a new line; a hardware keyboard's Enter would send.
  if(testInfo.project.name==='desktop')await draft.press('Enter');
  expect((await fixture(page)).inputs.filter(action=>action.kind==='input')).toEqual([]);
  expect((await agent.getByText(/The agent is waiting for your answer/).boundingBox())!.x).toBeGreaterThanOrEqual(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
  await page.evaluate(()=>{window.agentView.state='working';});
  await expect(send).toBeEnabled({timeout:8000});
  await expect(agent.getByRole('button',{name:'Request stop',exact:true})).toBeVisible();
  await expect(draft).toHaveValue('no, use the trash instead');
  await send.click();
  await expect(agent.getByText('Answered: no, use the trash instead',{exact:true})).toBeVisible({timeout:6000});
});

test('live: a queued message arrives and leaves on stream frames without a poll',async({page})=>{
  const agent=await openLive(page,'stream');
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  const polls=(await fixture(page)).polls;
  await page.evaluate(()=>window.agentView.emit({type:'delta',gen:1,seq:2,upserts:[],drops:[],queued:[{text:'next, please'}]}));
  const cards=agent.getByRole('region',{name:'Queued messages',exact:true});
  await expect(cards.getByRole('article')).toHaveText([/Queued.*next, please/s]);
  await page.evaluate(()=>window.agentView.emit({type:'delta',gen:1,seq:3,upserts:[],drops:[],queued:[]}));
  await expect(cards).toHaveCount(0);
  expect((await fixture(page)).polls).toBe(polls);
});

test('the slash palette filters and inserts a command, history recalls the last prompt, and a leading ! shows its mode',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('/com');
  const palette=agent.getByRole('listbox',{name:'Slash commands',exact:true});
  await expect(palette.getByRole('option')).toHaveCount(1);
  const [list,field]=await Promise.all([palette.boundingBox(),draft.boundingBox()]);
  expect(list!.y+list!.height).toBeLessThanOrEqual(field!.y+1);
  expect(list!.x).toBeGreaterThanOrEqual(0);expect(list!.x+list!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await palette.getByRole('button',{name:/\/compact/}).click();
  await expect(draft).toHaveValue('/compact ');
  await expect(palette).toHaveCount(0);
  await draft.fill('!echo hi');
  await expect(agent.getByText('Shell command',{exact:true})).toBeVisible();
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(draft).toHaveValue('');
  await expect(agent.getByText('Answered: !echo hi',{exact:true})).toBeVisible({timeout:6000});
  // Up in an empty composer brings back what was just sent, byte for byte.
  await draft.press('ArrowUp');
  await expect(draft).toHaveValue('!echo hi');
  const sent=(await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='send');
  expect(sent.map(input=>(input as {input:{text:string}}).input.text)).toEqual(['!echo hi']);
});

test('the History chip lists earlier prompts above the field and a pick fills it without sending or closing the keyboard',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('first prompt');
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(draft).toHaveValue('');
  await draft.fill('second prompt');
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(draft).toHaveValue('');
  await draft.focus();
  await agent.getByRole('button',{name:/History/}).click();
  const list=agent.getByRole('listbox',{name:'Earlier prompts',exact:true});
  await expect(list.getByRole('option')).toHaveText(['second prompt','first prompt','Explain the build']);
  const [box,field]=await Promise.all([list.boundingBox(),draft.boundingBox()]);
  expect(box!.y+box!.height).toBeLessThanOrEqual(field!.y+1);expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await list.getByRole('button',{name:'first prompt'}).click();
  await expect(draft).toHaveValue('first prompt');
  await expect(draft).toBeFocused();
  await expect(list).toHaveCount(0);
  const sent=(await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='send');
  expect(sent).toHaveLength(2);
});

test('an @ mention lists the agent folder, completes a file and a folder, and refuses a path outside the folder',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('read @');
  const list=agent.getByRole('listbox',{name:'Files and folders',exact:true});
  await expect(list.getByRole('option')).toHaveText(['src/','README.md']);
  const [box,field]=await Promise.all([list.boundingBox(),draft.boundingBox()]);
  expect(box!.y+box!.height).toBeLessThanOrEqual(field!.y+1);expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await list.getByRole('button',{name:'src/'}).click();
  await expect(draft).toHaveValue('read @src/');
  await expect(list.getByRole('option')).toHaveText(['app.ts']);
  await list.getByRole('button',{name:'app.ts'}).click();
  await expect(draft).toHaveValue('read @src/app.ts ');
  await expect.poll(async()=>(await page.evaluate(()=>window.agentView.listed))).toEqual(['/work','/work/src']);
  await draft.fill('read @../');
  await expect(list).toHaveCount(0);
  await draft.fill('read @/etc/');
  await page.waitForTimeout(400);
  expect(await page.evaluate(()=>window.agentView.listed)).toEqual(['/work','/work/src']);
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(draft).toHaveValue('');
  const sent=(await page.evaluate(()=>window.agentView.inputs)).filter(input=>(input as {input?:{kind:string}}).input?.kind==='send');
  expect(sent.map(input=>(input as {input:{text:string}}).input.text)).toEqual(['read @/etc/']);
});

test('an attached image opens from the user bubble without moving the scroll position, once the preview switch is on, also over the live stream',async({page})=>{
  const agent=await openLive(page,'stream');
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  expect((await fixture(page)).watchTargets.at(-1)?.inlineImages).toBeUndefined();
  const flow=agent.getByRole('region',{name:'Conversation messages',exact:true});
  // Codex previews are opt-in: nothing is requested and no control shows until the switch is on.
  await expect(agent.getByRole('button',{name:/· View$/})).toHaveCount(0);
  await (await workspaceControl(page,'Preferences')).click();
  const preferences=page.getByRole('dialog',{name:'Preferences',exact:true});
  await preferences.getByRole('button',{name:'Show image previews',exact:true}).click();
  await preferences.getByRole('checkbox',{name:'Codex',exact:true}).check();
  await preferences.getByRole('button',{name:'Close Preferences',exact:true}).click();
  const image=agent.getByRole('button',{name:'Image 32 × 16 · View',exact:true});
  await expect(image).toBeVisible();
  // The stream itself carries the previews: the channel was reopened asking for them.
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  expect((await fixture(page)).watchTargets.at(-1)?.inlineImages).toBe(true);
  await flow.evaluate(node=>{node.scrollTop=0;});
  await image.click();
  const viewer=agent.getByRole('region',{name:'Recorded image preview',exact:true});
  await expect(viewer.getByRole('img',{name:'Recorded image preview'})).toBeVisible();
  await viewer.getByRole('button',{name:'Close image preview',exact:true}).click();
  await expect(viewer).toHaveCount(0);
  expect(await flow.evaluate(node=>node.scrollTop)).toBe(0);
});

// One decodable pixel; the host only needs real PNG bytes to accept it as an image.
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('a pasted or picked file becomes a token chip that survives edits and reaches the agent as the uploaded path, once',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await draft.fill('compare');
  // Paste from the clipboard, as a desktop browser delivers a copied screenshot.
  await draft.evaluate((element,data)=>{
    const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob(data),char=>char.charCodeAt(0))],'before.png',{type:'image/png'}));
    element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
  },pixel);
  await expect(draft).toHaveValue('compare [Image #1] ');
  // Pick through the paperclip, the only way on a phone.
  await agent.getByRole('button',{name:'Add attachment',exact:true}).click();
  const choices=agent.getByRole('menu',{name:'Add attachment',exact:true});
  await expect(choices).toBeVisible();
  expect((await choices.boundingBox())!.height).toBeLessThan(260);
  await expect(draft).toBeVisible();
  await page.getByLabel('Choose attachment',{exact:true}).setInputFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('notes')});
  await expect(draft).toHaveValue('compare [Image #1] [File #2] ');
  const chips=agent.getByRole('list',{name:'Draft attachments',exact:true});
  await expect(chips.getByRole('listitem')).toHaveText(['[Image #1] before.png','[File #2] notes.txt']);
  const [box,field]=await Promise.all([chips.boundingBox(),draft.boundingBox()]);
  expect(box!.y+box!.height).toBeLessThanOrEqual(field!.y+1);expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  // Backspace right after a token takes the whole token and its chip.
  await draft.evaluate((element:HTMLTextAreaElement)=>{const end=element.value.indexOf('[File #2]')+'[File #2]'.length;element.focus();element.setSelectionRange(end,end);});
  await draft.press('Backspace');
  await expect(draft).toHaveValue('compare [Image #1]  ');
  await expect(chips.getByRole('listitem')).toHaveText(['[Image #1] before.png']);
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(draft).toHaveValue('');
  await expect(chips).toHaveCount(0);
  const sent=(await fixture(page)).inputs.filter(input=>(input as {input?:{kind:string}}).input?.kind==='send');
  expect(sent.map(input=>(input as {input:{text:string}}).input.text)).toEqual(["compare '/tmp/lazysh-fixture/before.png'  "]);
  expect((await fixture(page)).uploads).toEqual(['before.png','notes.txt']);
});

test('a prompt over 4 KiB is sent whole and one past the old bound remains eligible for native streaming',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  const long=Array.from({length:600},(_,line)=>`line ${line} of a long brief`).join('\n');
  await draft.fill(long);
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect(draft).toHaveValue('');
  const sent=(await fixture(page)).inputs.filter(input=>['send','send_long'].includes((input as {input?:{kind:string}}).input?.kind ?? ''));
  expect(sent.map(input=>(input as {input:{kind:string;text:string}}).input)).toEqual([{kind:'send_long',text:long}]);
  const oversized='é'.repeat(32769);
  await draft.fill(oversized);
  await expect(draft).toHaveValue(oversized);
  await expect(agent.getByRole('button',{name:'Send to the agent',exact:true})).toBeEnabled();
  expect((await fixture(page)).inputs.filter(input=>['send','send_long'].includes((input as {input?:{kind:string}}).input?.kind ?? ''))).toEqual(sent);
});

test('shows model, plan mode and context left in one header row without taking chat space',async({page})=>{
  await open(page);
  await page.evaluate(()=>{window.agentView.session={model:'gpt-6.1-terra',mode:'plan',effort:'medium',approval:'never',folder:'app',branch:'fix/login',worktree:'fix-login',usage:{usedTokens:380000,limitTokens:475000}};});
  const agent=await showAgent(page);
  const header=agent.locator('header');
  await expect(header.getByText('Plan mode',{exact:true})).toBeVisible();
  await expect(header.getByText('20% left',{exact:true})).toBeVisible();
  // One row of the existing height; the buttons stay reachable at the end of it.
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(44);
  await expect(header.getByRole('button',{name:'Agent view options',exact:true})).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await header.getByRole('button',{name:'Agent view options',exact:true}).click();
  await expect(agent.getByRole('group',{name:'Agent view options',exact:true}).getByText('gpt-6.1-terra · medium',{exact:true})).toBeVisible();
  const sheet=agent.getByRole('group',{name:'Agent view options',exact:true});
  await expect(sheet.getByText('fix/login',{exact:true})).toBeVisible();
  await expect(sheet.getByText('app',{exact:true})).toBeVisible();
  // Wide panes also draw the branch in the header; a narrow phone leaves it to the sheet so the row does not grow.
  await expect(header.getByTitle('Git branch')).toBeVisible({visible:(page.viewportSize()?.width??0)>=520});
});

/** A host with Zellij 0.45.1 and one Claude Code agent in pane 7 of session `work`. Zellij is never restored, so the session is attached from Sessions. */
async function openZellij(page:Page,testInfo:{project:{name:string}}, messages?:object[]) {
  await installBaseHost(page);
  await page.addInitScript(messages=>{
    type Zellij={inputs:unknown[];tmuxCalls:number;inputError?:unknown;state:string;screen:string[];onKeys?:(input:Record<string,unknown>)=>void};
    const record:Zellij=(window as unknown as {zellijFixture:Zellij}).zellijFixture={inputs:[],tmuxCalls:0,state:'working',screen:[]};
    window.nativeFixtureInvoke=async(command,args)=>{
      const base=window.agentViewBase(command);if(base)return base.value;
      if(command==='multiplexer_tree')return {tmuxAvailable:false,herdrAvailable:false,zellijAvailable:true,tools:[{kind:'zellij',version:'0.45.1',support:'full',missing:[]}],sessions:[]};
      if(command==='multiplexer_sessions')return [{name:'work'}];
      if(command==='attach_multiplexer')return {sessionId:'display-work'};
      if(command==='tmux_chat'||command==='herdr_chat'){record.tmuxCalls++;throw new Error('Zellij never uses a tmux or Herdr input');}
      if(command==='zellij_agent_input'){if(record.inputError)throw record.inputError;record.inputs.push({target:args.target,input:args.input});record.onKeys?.(args.input as Record<string,unknown>);return;}
      // The viewport of the agent's own pane, as the host reads it.
      if(command==='zellij_agent_screen')return record.screen;
      // The pane's agent mounts the approval dock, which polls the approvals store: nothing is pending in this fixture.
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:'claude-thread',agent:'Claude Code',project:'/work',state:record.state,updatedAt:new Date().toISOString(),summary:'Working',paneId:'zellij:work:7',eventCount:4},
        {sessionId:'other-thread',agent:'Codex',project:'/other',state:'done',updatedAt:new Date().toISOString(),summary:'Done',paneId:'zellij:another:1',eventCount:2}]};
      if(command==='agent_reported_history_reference')return {schemaVersion:1,sessionId:String(args.agentSessionId),status:'available',reference:'4e0da3cb-f6d1-468c-89fb-52d2602bd310',reportedAt:'2026-11-09T10:00:00Z',paneId:'zellij:work:7'};
      if(command==='agent_reported_conversation')return {schemaVersion:1,agent:'claude',view:'active_branch',nextOffset:0,hasMore:false,messages:messages??[
        {id:'p',role:'user',blocks:[{type:'text',text:'Explain the build'}]},{id:'a',role:'assistant',blocks:[{type:'text',text:'The build uses Vite.'}]}]};
      if(command==='agent_watch_start')throw new Error('The channel could not open');
      if(command==='agent_watch_stop')return;
      if(command==='list_directory')return [];
      throw new Error(`Unexpected Zellij fixture command: ${command}`);
    };
  },messages);
  await connectHost(page,'Fixture',testInfo.project.name==='phone');
  await (await workspaceControl(page,'Sessions')).click();
  await page.getByRole('button',{name:'List zellij sessions',exact:true}).click();await page.getByRole('button',{name:'Attach zellij work',exact:true}).click();
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
}
const zellijFixture=(page:Page)=>page.evaluate(()=>(window as unknown as {zellijFixture:{inputs:unknown[];tmuxCalls:number}}).zellijFixture);

test('Zellij: the recorded Claude question follows its live page while the report says Working', async ({page},testInfo) => {
  await openZellij(page,testInfo,askMessages([colorQuestion,sizeQuestion]));
  const card = agentView(page).getByRole('region',{name:'Question',exact:true});
  await expect(card.getByRole('button',{name:'Blue',exact:true})).toBeVisible();
  await page.evaluate(rows => {
    (window as unknown as {zellijFixture:{screen:string[]}}).zellijFixture.screen = rows;
  },dialogScreen('claude-2.1.326-question-2-page2'));
  const small = card.getByRole('button',{name:'Small',exact:true});
  await expect(small).toBeVisible({timeout:8000});
  await expect(card.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
  await small.click();
  await expect(card.getByRole('alert')).toContainText('not sent');
  expect((await zellijFixture(page)).inputs).toEqual([]);
});

test('Zellij: the Agent view follows the agent of the attached session and sends and stops through Zellij, and a pane that no longer runs it shows one notice',async({page},testInfo)=>{
  await openZellij(page,testInfo);
  const agent=agentView(page);
  await expect(agent.getByText('The build uses Vite.',{exact:true})).toBeVisible();
  await expect(agent.locator('header')).toContainText('Claude Code');
  const field=agent.getByRole('textbox',{name:'Draft for this terminal',exact:true});
  await field.fill('Run the tests');
  await agent.getByRole('button',{name:'Send to the agent',exact:true}).click();
  await expect.poll(async()=>(await zellijFixture(page)).inputs).toEqual([{target:{zellijSession:'work',pane:7,agent:'claude'},input:{kind:'send',text:'Run the tests'}}]);
  await expect(field).toHaveValue('');await expect(agent.getByRole('alert')).toHaveCount(0);
  // Stop needs a second press.
  await agent.getByRole('button',{name:'Request stop',exact:true}).click();
  expect((await zellijFixture(page)).inputs).toHaveLength(1);
  await agent.getByRole('button',{name:'Tap again to stop the agent',exact:true}).click();
  await expect.poll(async()=>(await zellijFixture(page)).inputs.length).toBe(2);
  expect((await zellijFixture(page)).inputs[1]).toEqual({target:{zellijSession:'work',pane:7,agent:'claude'},input:{kind:'request_stop'}});
  // The host found a shell in the pane: nothing is typed, the draft stays, and one notice says so.
  const notice=await sendRefused(page,agent,'zellijFixture',{kind:'zellij_chat_stale',message:'The Zellij pane no longer runs this agent'});
  await expect(notice).toContainText('The pane no longer shows this agent');
  await expect(field).toHaveValue('Next step');
  await expectInViewport(page,notice);
  expect((await zellijFixture(page)).tmuxCalls).toBe(0);expect((await zellijFixture(page)).inputs).toHaveLength(2);
});

test('Zellij: a list dialog open in the agent pane is read from that pane and answered with the keys a person presses, sent to the pane the report names',async({page},testInfo)=>{
  await openZellij(page,testInfo);
  // The agent stopped and its pane shows the /model list, drawn narrow: Zellij's own screen, the one the terminal shows, is not what the card reads.
  await page.evaluate(()=>{
    const record=(window as unknown as {zellijFixture:{state:string;screen:string[];onKeys?:(input:Record<string,unknown>)=>void}}).zellijFixture;
    const rule='─'.repeat(32),names=['Default (recommended)','Opus','Sonnet','Haiku'];
    const dialog=(at:number)=>[rule,'  Select model','  Pick the model.','',...names.map((name,index)=>`${index===at?'  ❯ ':'    '}${index+1}. ${name}`),'','  Enter to confirm · Esc to cancel'];
    let at=3;
    record.onKeys=input=>{if(input.kind!=='pick')return;if(input.enter)record.screen=['> /model','Set model','$ '];else{at+=input.rows as number;record.screen=dialog(at);}};
    record.screen=dialog(at);record.state='done';
  });
  const {dialog,sonnet}=await modelCard(page,agentView(page),20000);
  await sonnet.click();
  await expect(dialog).toHaveCount(0,{timeout:10000});
  const target={zellijSession:'work',pane:7,agent:'claude'};
  expect((await zellijFixture(page)).inputs).toEqual([{target,input:{kind:'pick',rows:-1,enter:false,seen:expect.any(Array)}},{target,input:{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}}]);
  expect((await zellijFixture(page)).tmuxCalls).toBe(0);
});

test('live: an older page loads above the reader while a live append arrives, and the line being read does not move',async({page})=>{
  await open(page);
  await page.evaluate(()=>{
    const fixture=window.agentView;fixture.watchMode='stream';fixture.earlier=60;
    // Enough turns that the newest page overflows the screen and the reader can be above its tail.
    for(let index=1;index<=12;index++)fixture.turns.push({prompt:`Question ${index}`,answer:`Answer ${index}`});
    // The older page is held until the live append has landed, so the two overlap.
    fixture.holdEarlier=new Promise<void>(resolve=>{(window as unknown as {releaseEarlier:()=>void}).releaseEarlier=resolve;});
  });
  const agent=await showAgent(page);
  const flow=flowOf(agent);
  await expect(watchState(agent)).toHaveAttribute('data-watch','live');
  await expect(flow.getByText('Answer 12',{exact:true})).toBeVisible();
  const read=agent.getByText('Explain the build',{exact:true});
  const offset=()=>read.evaluate(node=>node.getBoundingClientRect().top-node.closest('.chat-messages')!.getBoundingClientRect().top);
  // Scrolling to the top (no tap) asks for the page before the first message; the host has not answered yet.
  await flow.evaluate(node=>{node.scrollTop=0;});
  const before=await offset();
  await page.evaluate(()=>{window.agentView.turns.push({prompt:'Fresh question',answer:'Fresh answer'});const fixture=window.agentView;
    fixture.emit({type:'delta',gen:1,seq:2,upserts:fixture.messages().slice(-3).map(message=>({id:(message as {id:string}).id,rev:1,message})),drops:[]});});
  await expect(flow.getByText('Fresh answer',{exact:true})).toBeAttached();
  expect(Math.abs(await offset()-before)).toBeLessThan(1);
  await page.evaluate(()=>(window as unknown as {releaseEarlier:()=>void}).releaseEarlier());
  await expect(flow.getByText('Earlier line 59',{exact:true})).toBeAttached();
  await expect(read).toBeAttached();
  expect(Math.abs(await offset()-before)).toBeLessThan(1);
  // The next older page continues from the first message loaded, with no gap and no repeat.
  await flow.evaluate(node=>{node.scrollTop=0;});
  await expect(flow.getByText('Earlier line 39',{exact:true})).toBeAttached();
  await expect(flow.getByText('Earlier line 40',{exact:true})).toHaveCount(1);
  await expect(flow.getByText('Earlier line 59',{exact:true})).toHaveCount(1);
});

test('shows one working line with a running clock below the composer and removes it when the agent is done',async({page})=>{
  await open(page);
  const agent=await showAgent(page);
  const row=agent.locator('.agent-working-row');
  await expect(row).toHaveText(/^Working · 0:0\d/);
  await expect(row).toHaveText(/Working · 0:0[1-9]/,{timeout:4000});
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(28);
  const composer=await agent.getByRole('textbox',{name:'Draft for this terminal',exact:true}).boundingBox();
  expect((await row.boundingBox())!.y).toBeGreaterThan(composer!.y);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.evaluate(()=>{window.agentView.state='done';});
  await expect(row).toHaveCount(0,{timeout:8000});
});

test('a saved navigation chord cannot take the Agent view switch shortcut',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='desktop','Hardware keyboard chord');
  await page.addInitScript(()=>{
    localStorage.setItem('lazysh.preferences.v1',JSON.stringify({version:1,gestureChords:{navigationWorkspaces:'L',navigationAgents:'off'}}));
  });
  await openHerdr(page,true,false,{focus:'w2:p1',titled:true});
  const agent=agentView(page);
  const switchAgent=agent.getByRole('button',{name:/^Switch agent/});
  await switchAgent.focus();
  await expect(switchAgent).toBeFocused();
  await page.keyboard.press('Control+Shift+L');
  await expect(agent.getByRole('group',{name:'Switch agent',exact:true})).toBeVisible();
  await expect(page.locator('.workspace-destination-heading h2')).toHaveCount(0);
});

test('the Agent view header and switcher name each live Herdr session by its reported title, and a rename shows at once',async({page})=>{
  await openHerdr(page,true,false,{focus:'w2:p1',titled:true});
  const agent=agentView(page);
  await expect(agent.locator('.agent-view-heading strong')).toHaveText('Task number 2');
  await agent.getByRole('button',{name:/^Switch agent/}).click();
  const list=agent.getByRole('group',{name:'Switch agent',exact:true});
  await expect(list.locator('button strong')).toHaveText(['Task number 0','Task number 1','Task number 2','Task number 3','Task number 4','Task number 5']);
  await expect(list.locator('button').nth(1).locator('small')).toHaveText('Working · project-1');
  await expectInViewport(page,list.locator('button').nth(2));
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{
    const key=JSON.stringify(['Claude Code','00000002-0000-4000-8000-000000000000']);
    localStorage.setItem('lazysh.agentNames.v1',JSON.stringify({fixture:{[key]:'My own name'}}));
    window.dispatchEvent(new CustomEvent('lazysh-agent-names',{detail:{host:'fixture',names:{[key]:'My own name'}}}));
  });
  await expect(agent.locator('.agent-view-heading strong')).toHaveText('My own name');
});
