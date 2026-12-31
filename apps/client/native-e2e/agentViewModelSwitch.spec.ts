import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer,type Server} from 'node:http';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {claudeStandIn} from './claudeStandIn';
import {NativeGui} from './fixture';
import {openOwnedSsh,ownedCompanionSsh,ownedSshGui,typeText,withUiState} from './sshUi';

// The installed Codex, signed in nowhere: its API is the stand-in below. 0.174 is the release whose `/model` dialog the
// companion drives; any other version keeps the chip read-only.
const codexBinary=process.env.LAZYSH_TEST_CODEX_BIN;
const fixture=ownedSshGui();
// The installed Claude Code, signed in nowhere, against the stand-in of its API. 2.1.354 asks `Switch model?` of a cached
// conversation and wraps its answer in a narrow pane (#5798).
const claudeBinary=process.env.LAZYSH_TEST_CLAUDE_BIN;

/** Answers every Responses API turn with one short text and keeps what each turn asked for. */
function modelStandIn() {
  const turns:{body:string;model?:string;effort?:string}[]=[];
  const events=[{type:'response.created',response:{id:'resp_owned'}},
    {type:'response.output_item.done',item:{type:'message',role:'assistant',id:'msg_owned',content:[{type:'output_text',text:'owned reply'}]}},
    {type:'response.completed',response:{id:'resp_owned',usage:{input_tokens:1,input_tokens_details:null,output_tokens:1,output_tokens_details:null,total_tokens:2}}}];
  const server=createServer((request,response)=>{
    let body='';request.on('data',chunk=>{body+=chunk;});request.on('end',()=>{
      if(request.method!=='POST'||!request.url?.endsWith('/responses')){response.writeHead(404);response.end();return;}
      const asked=JSON.parse(body);
      turns.push({body,model:asked.model,effort:asked.reasoning?.effort});
      response.writeHead(200,{'content-type':'text/event-stream'});
      response.end(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    });
  });
  return {server,turns};
}

const level=(effort:string)=>({effort,description:`Owned ${effort} effort`});
/** A stand-in model API on loopback and an owned SSH host with the current companion, for as long as `run` takes. */
async function withOwnedHost(model:Server,run:(host:Awaited<ReturnType<typeof ownedCompanionSsh>>&{work:string;url:string})=>Promise<void>) {
  await new Promise<void>(done=>model.listen(0,'127.0.0.1',done));
  try {
    fixture.captureSafe=false;
    const host=await ownedCompanionSsh(fixture,undefined,{tmux:process.env.LAZYSH_TEST_TMUX??true});
    const work=join(host.ssh.directory,'work');
    await mkdir(work);await mkdir(join(host.ssh.directory,'bin'),{recursive:true,mode:0o700});
    await run({...host,work,url:`http://127.0.0.1:${(model.address() as {port:number}).port}`});
  } finally {
    model.closeAllConnections();model.close();
  }
}

/** The GUI on the owned host's tmux, where `launch.sh` starts the agent and a first turn is taken in its terminal. */
async function ownedPane(ssh:Awaited<ReturnType<typeof ownedCompanionSsh>>['ssh'],agent:string) {
  const gui=fixture.gui=await NativeGui.start();
  const name=`${agent}-${ssh.nonce.slice(0,12)}`;
  const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'tmux',name});
  const screen=()=>ssh.tmux(['capture-pane','-p','-t',name]);
  // A narrow pane wraps the agent's sentences.
  const shows=(text:string)=>vi.waitFor(async()=>expect((await screen()).replace(/\s+/g,' ')).toContain(text),{timeout:30_000,interval:200});
  const type=async(text:string)=>{await terminal.click();await typeText(browser,text);};
  const firstTurn=async(ready:string)=>{
    await type(`exec sh ${ssh.directory}/launch.sh\n`);
    await shows(ready);
    // Enter right behind typed characters is taken for part of a paste, so it is sent once the text is on screen.
    await type('first question');await shows('first question');
    await new Promise(done=>setTimeout(done,500));
    await type('\n');
    await shows('owned reply');
  };
  return {gui,browser,screen,shows,firstTurn};
}

/** The Agent view of the pane on screen, with its composer chip: what it reads and one choice from its picker. */
async function agentView(browser:NonNullable<NativeGui['browser']>) {
  await (await browser.$('div[role="group"][aria-label="Session view"] button[aria-label="Agent"]')).click();
  const view=await browser.$('section.agent-view:not([hidden])');
  await view.waitForDisplayed({timeout:20_000});
  await browser.waitUntil(async()=>(await view.getText()).includes('owned reply'),{timeout:30_000,timeoutMsg:'The Agent view did not follow the pane'});
  const chip=await view.$('button.agent-model-chip');
  const reads=async(name:string,effort:string)=>{
    const label=`Model ${name}, effort ${effort}. Change`;
    let shown:string|null=null;
    try {await browser.waitUntil(async()=>(shown=await chip.getAttribute('aria-label'))===label&&await chip.getAttribute('aria-busy')===null,{timeout:30_000});}
    catch(error) {throw new Error(`The chip does not read ${JSON.stringify(label)}: ${JSON.stringify(shown)}`,{cause:error});}
  };
  const choose=async(option:string)=>{
    await chip.click();
    const sheet=await browser.$('.agent-model-picker');await sheet.waitForDisplayed({timeout:20_000});
    const item=await sheet.$(option);await item.waitForDisplayed({timeout:20_000});await item.click();
    // The sheet closes only once the host read the change back from the pane.
    await sheet.waitForDisplayed({reverse:true,timeout:30_000,timeoutMsg:'The picker did not close on an applied change'});
  };
  return {view,reads,choose};
}
/** Read back from the agent itself: its next turn asks the provider for the chosen model and effort. */
async function nextTurnAsks(view:Awaited<ReturnType<typeof agentView>>['view'],turns:{body:string;model?:string;effort?:string}[],chosen:[string,string]) {
  const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
  // What the companion typed into the pane for the switches is not this draft.
  expect(await draft.getValue()).toBe('');
  await draft.setValue('second question');
  const send=await view.$('button[aria-label="Send to the agent"]');
  await send.waitForEnabled({timeout:20_000});await send.click();
  await vi.waitFor(()=>expect(turns.filter(turn=>turn.body.includes('second question')).map(turn=>[turn.model,turn.effort]))
    .toContainEqual(chosen),{timeout:30_000,interval:200});
}
const modelOption=(name:string)=>`.//div[@role="option"][.//strong[normalize-space(.)="${name}"]]`;
const effortOption=(level:string)=>`.//button[@role="radio"][normalize-space(.)="${level}"]`;

/** A model of Codex's own list, as its cache holds it: the companion lists these, and the TUI shows the same names. */
const model=(slug:string,name:string,priority:number)=>({slug,display_name:name,description:`Owned ${name}`,visibility:'list',priority,
  default_reasoning_level:'low',supported_reasoning_levels:['low','medium','high'].map(level)});

it.skipIf(!codexBinary)('switches the model and the effort of a real Codex session from the composer chip and reads them back',async()=>{
  const {server,turns}=modelStandIn();
  await withOwnedHost(server,async({ssh,companion,work,url})=>{
    const {directory}=ssh,home=join(directory,'.codex');
    await mkdir(home,{mode:0o700});
    // The fixture's pane sees its own root and not the host's install prefix, so it runs a copy.
    const codex=join(directory,'bin','codex');
    await copyFile(codexBinary!,codex);
    const config=['model = "gpt-6.2-sol"','model_reasoning_effort = "low"','model_provider = "loopback"','check_for_update_on_startup = false',
      '[model_providers.loopback]','name = "loopback"',`base_url = "${url}"`,'wire_api = "responses"',
      `[projects."${work}"]`,'trust_level = "trusted"',''].join('\n');
    await writeFile(join(home,'config.toml'),config);
    await writeFile(join(home,'models_cache.json'),JSON.stringify({fetched_at:new Date().toISOString(),models:[model('gpt-6.2-sol','GPT-6.2-Sol',1),model('gpt-6.2-astra','GPT-6.2-Astra',2)]}));
    // The hook names the session and its rollout, which is what binds the Agent view to this pane.
    const report={hooks:[{type:'command',command:`'${companion}' ingest --agent codex --reported-history`,timeout:3}]};
    await writeFile(join(home,'hooks.json'),JSON.stringify({hooks:{UserPromptSubmit:[report],Stop:[report]}}));
    await writeFile(join(directory,'launch.sh'),`cd '${work}'\nexec env -i HOME='${directory}' CODEX_HOME='${home}' LAZYSH_STATE_DIR='${directory}/state' TMUX="$TMUX" TMUX_PANE="$TMUX_PANE" PATH=/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 '${codex}' --dangerously-bypass-hook-trust\n`);

    const {gui,screen,shows,browser,firstTurn}=await ownedPane(ssh,'codex');

    await withUiState(gui,async()=>{
      gui.stage='owned first Codex turn';
      await firstTurn('Ask Codex to do anything');

      gui.stage='owned Agent view of the Codex pane';
      const {view,reads,choose}=await agentView(browser);
      await reads('GPT-6.2-Sol','low');

      gui.stage='owned model switch from the composer chip';
      await choose(modelOption('GPT-6.2-Astra'));
      await reads('GPT-6.2-Astra','low');
      await shows('Model changed to gpt-6.2-astra low for this session only');

      gui.stage='owned effort switch from the composer chip';
      await choose(effortOption('high'));
      await reads('GPT-6.2-Astra','high');
      await shows('Model changed to gpt-6.2-astra high for this session only');

      gui.stage='owned turn after the switch';
      await nextTurnAsks(view,turns,['gpt-6.2-astra','high']);
      await reads('GPT-6.2-Astra','high');
      // Both switches were for this session: the saved default is as it was.
      expect(await readFile(join(home,'config.toml'),'utf8')).toContain('model = "gpt-6.2-sol"\nmodel_reasoning_effort = "low"\n');
    },screen);
  });
},300_000);

it.skipIf(!claudeBinary)('switches the model and the effort of a real Claude Code session from the composer chip and reads them back',async()=>{
  const {server,turns}=claudeStandIn();
  await withOwnedHost(server,async({ssh,companion,work,url})=>{
    const {directory}=ssh,config=join(directory,'.claude');
    await mkdir(join(config,'cache','model-catalog'),{recursive:true,mode:0o700});
    const claude=join(directory,'bin','claude');
    await copyFile(claudeBinary!,claude);
    await writeFile(join(directory,'.claude.json'),JSON.stringify({hasCompletedOnboarding:true,theme:'dark',
      projects:{[work]:{hasTrustDialogAccepted:true,hasCompletedProjectOnboarding:true}}}),{mode:0o600});
    // The catalog a signed-in account is served, which the companion lists from. The dialog shows the same two names because
    // the pane names its models with them; the rows, keys, question and answer are Claude Code's own.
    const listed=[['claude-opus-5-6','Opus 5.6'],['claude-sonnet-5-6','Sonnet 5.6']];
    await writeFile(join(config,'cache','model-catalog','owned-cc.json'),JSON.stringify({version:2,fetchedAt:Date.now(),catalog:{config:{models:
      listed.map(([id,name])=>({id,name,section:'main',thinking:{type:'effort',effort_options:['low','medium','high'].map(level=>({id:level}))},runtime:{default_effort:'medium'}}))}}}));
    const report={hooks:[{type:'command',command:`'${companion}' ingest --agent claude --reported-history`,timeout:3}]};
    const settings=JSON.stringify({hooks:{UserPromptSubmit:[report],Stop:[report]}});
    await writeFile(join(config,'settings.json'),settings);
    const names=`ANTHROPIC_MODEL=claude-sonnet-5-6 ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-5-6 ANTHROPIC_DEFAULT_SONNET_MODEL_NAME='Sonnet 5.6' ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-6 ANTHROPIC_DEFAULT_OPUS_MODEL_NAME='Opus 5.6'`;
    await writeFile(join(directory,'launch.sh'),`cd '${work}'\nexec env -i HOME='${directory}' LAZYSH_STATE_DIR='${directory}/state' TMUX="$TMUX" TMUX_PANE="$TMUX_PANE" PATH=/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 ANTHROPIC_AUTH_TOKEN=fixture-only ANTHROPIC_BASE_URL=${url} DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ${names} '${claude}'\n`);

    const {gui,screen,shows,browser,firstTurn}=await ownedPane(ssh,'claude');

    await withUiState(gui,async()=>{
      gui.stage='owned first Claude turn';
      await firstTurn('❯');

      gui.stage='owned Agent view of the Claude pane';
      const {view,reads,choose}=await agentView(browser);
      await reads('Sonnet 5.6','medium');

      // The conversation is cached for Sonnet by now, so this is the switch Claude Code asks about.
      gui.stage='owned model switch from the composer chip';
      await choose(modelOption('Opus 5.6'));
      await shows('Set model to Opus 5.6 for this session only');

      gui.stage='owned effort switch from the composer chip';
      await choose(effortOption('high'));
      await reads('Opus 5.6','high');
      await shows('Set model to Opus 5.6 for this session only with high effort');

      gui.stage='owned turn after the switch';
      await nextTurnAsks(view,turns,['claude-opus-5-6','high']);
      await reads('Opus 5.6','high');
      // Both switches were for this session: no default was saved.
      expect(await readFile(join(config,'settings.json'),'utf8')).toBe(settings);
    },screen);
  });
},300_000);
