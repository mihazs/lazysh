import {expect,test,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';

type Call={command:string;args:Record<string,unknown>};
type Request={usageAccount?:string;paneServer?:string;paneServerInstance?:string;expectedHash:string;paneId:string};
declare global {interface Window {approvalTap:{calls:Call[];request:Request}}}

const uuid='11111111-1111-4111-8111-111111111111';
const request=(overrides:Partial<Request>={}):Request=>({paneId:'%7',paneServer:'tmux:agents',paneServerInstance:'b'.repeat(64),expectedHash:'a'.repeat(64),...overrides});
const moves=(page:Page)=>page.evaluate(()=>window.approvalTap.calls.filter(call=>call.command==='tmux_action'));

/** A display restored onto the tmux server `agents`; its host lists one pending request that the test can change, and every pane move is recorded. */
async function open(page:Page,pending:Request) {
  await installNativeBridge(page);
  await page.addInitScript(({pending,uuid})=>{
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'box',attached:{kind:'tmux',name:'work',tmuxServer:'agents'}}]));
    const fixture={calls:[] as Call[],request:pending};window.approvalTap=fixture;
    window.nativeFixtureInvoke=async(command,args={})=>{
      const host={id:'box',name:'Agent box',hostname:'box.invalid',port:22,username:'dev',fingerprint:'SHA256:fixture',credentialsStored:true};
      const unavailable={available:false,reason:'Approval fixture'};
      switch(command) {
        case 'list_hosts':return [host];
        case 'local_capability':case 'apple_status_capability':return unavailable;
        case 'agent_snapshot':return {schemaVersion:1,sessions:[]};
        case 'transport_capabilities':return {mosh:false,et:false};
        case 'connect':return {sessionId:'approval-display'};
      }
      if(command.startsWith('plugin:event|'))return 1;
      if(command==='account_usage'){
        const entry=(id:string,name:string,percent:number)=>({id,name,shortName:name,plan:null,status:'ready',stale:false,fetchedAt:new Date().toISOString(),resetCredits:null,
          rows:[{type:'metric',label:'5h',percent,value:`${percent}%`,detail:'',headline:'percent',reading:'used',resetAt:null,windowSeconds:null,regen:null,modelPool:false}]});
        return {schemaVersion:1,source:'builtin',state:'ready',report:{primary:'anthropic',entries:[entry('anthropic','Claude personal',91),entry('anthropic@work','Claude work',42)]}};
      }
      if(command==='agent_approvals')return {schemaVersion:1,requests:[{id:uuid,agent:'claude',sessionId:'claude-thread',project:'/work/api',toolName:'Bash',toolInput:{command:'git push'},options:[],
        createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300000).toISOString(),...fixture.request}]};
      if(command==='attach_multiplexer'||command==='attach_tmux'){(args.events as {onmessage:(event:unknown)=>void}).onmessage({type:'data',data:Array.from(new TextEncoder().encode('dev@box:~$ '))});return {sessionId:'approval-display'};}
      if(command==='multiplexer_tree')return {tmuxAvailable:true,herdrAvailable:false,zellijAvailable:false,tools:[{kind:'tmux',version:'9',support:'full',missing:[]}],sessions:[]};
      fixture.calls.push({command,args});
      if(command==='multiplexer_sessions')return [{name:'work'}];
      if(command==='tmux_jump_snapshot')return {generation:'g'.repeat(36),current:{sessionId:'$1',windowId:'@1'},sessions:[{id:'$1',name:'work',restoreName:'work',windows:[{id:'@1',index:0,name:'deploy'}]}]};
      if(['tmux_action','resize','ack_output','disconnect','write_stdin','probe_connections','cancel_credential_auth','has_credentials','adopt_session'].includes(command))return;
      throw new Error(`Approval fixture does not provide ${command}`);
    };
  },{pending,uuid});
  await page.goto('/');
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect(page.locator('.terminal-canvas:visible .xterm-screen')).toBeVisible();
  // A phone keeps the navigation behind its menu button.
  const menu=page.getByRole('button',{name:'Open hosts',exact:true});
  if(await menu.isVisible())await menu.click();
  for(const name of ['Agents navigation','Reported agent activity'])await page.getByRole('button',{name,exact:true}).click();
  return page.locator('.approval-panel article');
}

test('Open terminal selects the pane of the attached tmux server, shows the terminal and decides nothing',async({page},testInfo)=>{
  const card=await open(page,request());
  const button=card.getByRole('button',{name:'Open terminal',exact:true});
  await expect(button).toBeEnabled();
  expect(await moves(page)).toEqual([]);
  await expect(card).toBeVisible();
  await button.click();
  await expect.poll(()=>moves(page)).toEqual([{command:'tmux_action',args:{sessionId:'approval-display',action:{type:'selectPane',target:'%7'},tmuxServer:'agents'}}]);
  await expect(page.locator('.terminal-canvas:visible .xterm-screen')).toBeVisible();
  // A phone closes the navigation drawer over the terminal; a wide window keeps the board beside it.
  if(testInfo.project.name==='phone')await expect(card).toBeHidden();
  expect(await page.evaluate(()=>window.approvalTap.calls.filter(call=>['resolve_agent_approval','write_stdin'].includes(call.command)))).toEqual([]);
});

test('a pane of another tmux server opens nothing and says so, and the request can still be decided',async({page})=>{
  const card=await open(page,request({paneServer:'tmux:work'}));
  await card.getByRole('button',{name:'Open terminal',exact:true}).click();
  await expect(page.locator('.approval-panel [role="alert"]')).toHaveText('That terminal is not connected here, or the request changed. Nothing was opened.');
  expect(await moves(page)).toEqual([]);
  await expect(card.getByRole('button',{name:'Allow this request',exact:true})).toBeEnabled();
});

test('a request replaced before the tap opens nothing',async({page})=>{
  const card=await open(page,request());
  // The host now lists another request under the same id: the card on screen is stale.
  await page.evaluate(()=>{window.approvalTap.request.expectedHash='c'.repeat(64);});
  await card.getByRole('button',{name:'Open terminal',exact:true}).click();
  await expect(page.locator('.approval-panel [role="alert"]')).toContainText('Nothing was opened');
  expect(await moves(page)).toEqual([]);
});

test('a request without the server of its pane keeps Open terminal disabled with the reason',async({page})=>{
  const card=await open(page,request({paneServer:undefined,paneServerInstance:undefined}));
  const button=card.getByRole('button',{name:'Open terminal',exact:true});
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription('This request does not name the terminal server of its pane, so the terminal cannot be verified.');
  expect(await moves(page)).toEqual([]);
});

test('a card shows the usage of the account its request names, not the default account of the host',async({page})=>{
  const card=await open(page,request({usageAccount:'anthropic@work'}));
  await expect(card).toContainText('Claude work · 42% used');
  await expect(card).not.toContainText('Claude personal');
});

test('a request that names no account says its usage is unavailable',async({page})=>{
  const card=await open(page,request());
  await expect(card).toContainText('Unavailable: this request names no account');
  await expect(card).not.toContainText('% used');
});
