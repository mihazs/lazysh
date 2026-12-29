import {randomUUID} from 'node:crypto';
import {copyFile,mkdir,readFile,readlink,readdir,realpath,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {expect,it,vi} from 'vitest';
import {HerdrFixture,herdrTools,waitForHerdrAgent} from '../../../tests/support/androidHerdr';
import {openManagedHerdrGui,ownedSshGui,typeText,withUiState} from './sshUi';

// The installed Claude Code, signed in nowhere: its API is the stand-in below (#4788).
const managedBinary=process.env.LAZYSH_TEST_HERDR_MANAGED;
const claudeBinary=process.env.LAZYSH_TEST_CLAUDE_BIN;
const fixture=ownedSshGui();
const run=promisify(execFile);
// Tall enough that the pane holds a whole card: at 40 columns Claude Code's Config list takes about a hundred rows.
const HEIGHT=2500;

/** Answers every turn with one short text, over the two response shapes Claude Code asks for. */
function modelStandIn() {
  const message={id:'msg_owned',type:'message',role:'assistant',model:'claude-owned',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:1}};
  const events=[{type:'message_start',message},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'owned reply'}},
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:2}},
    {type:'message_stop'}];
  return createServer((request,response)=>{
    let body='';request.on('data',chunk=>{body+=chunk;});request.on('end',()=>{
      if(request.url?.startsWith('/v1/messages') && !request.url.includes('count_tokens') && body.includes('"stream":true')) {
        response.writeHead(200,{'content-type':'text/event-stream'});
        response.end(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
      } else {
        response.writeHead(200,{'content-type':'application/json'});
        response.end(JSON.stringify({...message,content:[{type:'text',text:'owned reply'}],stop_reason:'end_turn',input_tokens:1}));
      }
    });
  });
}

/** The terminal size the Claude process of this case sees, which is its Herdr pane. */
async function paneSize(session:string) {
  for(const pid of await readdir('/proc')) {
    if(!/^\d+$/.test(pid))continue;
    const argv=await readFile(`/proc/${pid}/cmdline`,'utf8').catch(()=>'');
    if(!argv.includes(session))continue;
    const tty=await readlink(`/proc/${pid}/fd/0`).catch(()=>'');
    if(!tty.startsWith('/dev/pts/'))continue;
    const {stdout}=await run('/usr/bin/stty',['-F',`/proc/${pid}/fd/0`,'size']);
    const [rows,cols]=stdout.trim().split(' ').map(Number);
    return {rows,cols};
  }
  throw new Error('Owned Claude process not found');
}

it.skipIf(!managedBinary||!claudeBinary)('works Claude Code Settings from the Agent view of a managed Herdr pane at 100 and 40 columns',async()=>{
  const api=modelStandIn();
  await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
  try {
    // SFTP as a real host has it, and the long command budget: the case outlasts the plain shell's 90 s.
    const herdr=await HerdrFixture.start({...herdrTools(),herdrBinary:managedBinary!,sftp:true},undefined,false,true);fixture.ssh=herdr;
    const managed=await herdr.installManagedBinary(managedBinary!);
    const {ssh}=herdr,directory=ssh.directory,work=join(directory,'work'),session=randomUUID();
    await mkdir(work);
    // The fixture's pane sees its own root and not the host's install prefix, so it runs a copy under the agent's name.
    const claude=join(directory,'bin','claude');
    await copyFile(await realpath(claudeBinary!),claude);
    await writeFile(join(directory,'.claude.json'),JSON.stringify({hasCompletedOnboarding:true,theme:'dark',
      projects:{[work]:{hasTrustDialogAccepted:true,hasCompletedProjectOnboarding:true}}}),{mode:0o600});
    const tab=JSON.parse(await herdr.run(['tab','create','--workspace',herdr.metadata().agent.workspaceId,'--cwd',work,'--label','OWNED_CLAUDE','--focus'])).result;
    const pane:string=tab.root_pane.pane_id;
    await herdr.run(['pane','run',pane,`exec env -i HOME='${directory}' PATH=/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 ANTHROPIC_AUTH_TOKEN=fixture-only ANTHROPIC_BASE_URL=http://127.0.0.1:${(api.address() as {port:number}).port} DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 '${claude}' --session-id ${session}`]);
    await waitForHerdrAgent(herdr,pane,'claude');
    await herdr.run(['pane','report-agent-session',pane,'--source','herdr:claude','--agent','claude','--agent-session-id',session]);

    const {gui,browser,terminal}=await openManagedHerdrGui(fixture,herdr,managed);
    const screen=()=>herdr.run(['pane','read',pane,'--source','visible']);
    const switcher='div[role="group"][aria-label="Session view"]';
    const show=async(name:'Terminal'|'Agent')=>(await browser.$(`${switcher} button[aria-label="${name}"]`)).click();
    const state=async()=>({size:await paneSize(session).catch(String),pane:(await screen()).split('\n').filter(Boolean).slice(-50)});

    await withUiState(gui,async()=>{
      gui.stage='owned first Claude turn';
      await vi.waitFor(async()=>expect(await screen()).toContain('❯'),{timeout:30_000,interval:200});
      await terminal.click();await typeText(browser,'first question\n');
      await vi.waitFor(async()=>expect(await screen()).toContain('owned reply'),{timeout:30_000,interval:200});

      // The first-connection setup card takes rows from the terminal.
      const never=await browser.$('button=Never');
      if(await never.isExisting())await never.click();

      for(const columns of [100,40]) {
        gui.stage=`owned Claude pane at ${columns} columns`;
        await show('Terminal');
        // The window keeps a minimum width, too wide for 40 columns, so there the pane shares its tab: a split to its right takes
        // the rest and the border moves. At 100 columns the window itself is resized.
        let width=1200;
        if(columns===100)await browser.setWindowSize(width,HEIGHT);
        else await herdr.run(['pane','split',pane,'--direction','right','--ratio','0.4','--no-focus']);
        for(let attempt=0;;attempt++) {
          await new Promise(done=>setTimeout(done,1500));
          const {cols}=await paneSize(session),missing=columns-cols;
          if(!missing)break;
          if(attempt>=20)throw new Error(`The pane stayed at ${cols} columns instead of ${columns}`);
          if(columns===100)await browser.setWindowSize(width+=Math.sign(missing)*Math.max(4,Math.min(160,Math.abs(missing)*7)),HEIGHT);
          else await herdr.run(['pane','resize','--pane',pane,'--direction',missing<0?'left':'right','--amount',String(Math.max(0.01,Math.abs(missing)/110))]);
        }
        console.info(`Owned Claude pane size ${JSON.stringify(await paneSize(session))}`);
        await show('Agent');
        const view=await browser.$('section.agent-view:not([hidden])');
        await view.waitForDisplayed({timeout:20_000});
        await browser.waitUntil(async()=>(await view.getText()).includes('owned reply'),{timeout:30_000,timeoutMsg:'The Agent view did not follow the Claude pane'});
        const card=()=>view.$('[aria-label="Claude Settings"]');
        const press=async(name:string)=>{
          const button=await (await card()).$(`.//button[@aria-label="${name}" or normalize-space(.)="${name}"]`);
          await browser.waitUntil(async()=>await button.isDisplayed()&&await button.isEnabled(),{timeout:20_000,timeoutMsg:`${name} did not become ready at ${columns} columns`});
          await button.click();
        };
        const current=(name:string)=>browser.waitUntil(async()=>{
          const button=await (await card()).$(`.//button[@aria-label="${name}" or normalize-space(.)="${name}"]`);
          return await button.getAttribute('aria-current')==='true';
        },{timeout:20_000,timeoutMsg:`${name} is not the current tab at ${columns} columns`});
        const bodies={Status:'Version:',Config:'Search settings',Usage:'Estimated cost:',Stats:'Total tokens'} as const;
        const onPane=(tabName:keyof typeof bodies)=>vi.waitFor(async()=>{
          const text=await screen();
          expect(text).toMatch(tabName==='Stats'?/No stats yet|Total tokens|↓ stats/:new RegExp(bodies[tabName]));
        },{timeout:10_000,interval:200});
        const open=async(command:string)=>{
          const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
          await draft.waitForDisplayed({timeout:20_000});
          await draft.setValue(command);
          const send=await view.$('button[aria-label="Send to the agent"]');
          await send.waitForEnabled({timeout:20_000});await send.click();
          await (await card()).waitForDisplayed({timeout:30_000});
        };
        const closed=async()=>{
          await (await card()).waitForDisplayed({reverse:true,timeout:20_000});
          await vi.waitFor(async()=>expect(await screen()).not.toMatch(/Settings +Status +Config/),{timeout:10_000,interval:200});
        };

        await open('/status');
        await current('Status');await onPane('Status');
        for(const tabName of ['Config','Usage','Stats','Status'] as const) {
          gui.stage=`owned Claude Settings ${tabName} at ${columns} columns`;
          await press(tabName);await current(tabName);await onPane(tabName);
        }
        gui.stage=`owned Claude Settings Close at ${columns} columns`;
        await press('Close settings');await closed();
        gui.stage=`owned Claude Config as /config opens it at ${columns} columns`;
        await open('/config');await current('Config');await onPane('Config');
        await press('Usage');await current('Usage');await onPane('Usage');
        await press('Close settings');await closed();
        console.info(`Owned Claude Settings passed at ${columns} columns`);
      }
    },state);
  } finally {
    api.closeAllConnections();api.close();
  }
},600_000);
