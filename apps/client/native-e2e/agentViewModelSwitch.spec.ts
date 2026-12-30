import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {NativeGui} from './fixture';
import {openOwnedSsh,ownedCompanionSsh,ownedSshGui,typeText,withUiState} from './sshUi';

// The installed Codex, signed in nowhere: its API is the stand-in below. 0.174 is the release whose `/model` dialog the
// companion drives; any other version keeps the chip read-only.
const codexBinary=process.env.LAZYSH_TEST_CODEX_BIN;
const fixture=ownedSshGui();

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
/** A model of Codex's own list, as its cache holds it: the companion lists these, and the TUI shows the same names. */
const model=(slug:string,name:string,priority:number)=>({slug,display_name:name,description:`Owned ${name}`,visibility:'list',priority,
  default_reasoning_level:'low',supported_reasoning_levels:['low','medium','high'].map(level)});

it.skipIf(!codexBinary)('switches the model and the effort of a real Codex session from the composer chip and reads them back',async()=>{
  const {server,turns}=modelStandIn();
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  try {
    fixture.captureSafe=false;
    const {ssh,companion}=await ownedCompanionSsh(fixture,undefined,{tmux:process.env.LAZYSH_TEST_TMUX??true});
    const {directory}=ssh,work=join(directory,'work'),home=join(directory,'.codex');
    await mkdir(work);await mkdir(home,{mode:0o700});await mkdir(join(directory,'bin'),{recursive:true,mode:0o700});
    // The fixture's pane sees its own root and not the host's install prefix, so it runs a copy.
    const codex=join(directory,'bin','codex');
    await copyFile(codexBinary!,codex);
    const config=['model = "gpt-6.2-sol"','model_reasoning_effort = "low"','model_provider = "loopback"','check_for_update_on_startup = false',
      '[model_providers.loopback]','name = "loopback"',`base_url = "http://127.0.0.1:${(server.address() as {port:number}).port}"`,'wire_api = "responses"',
      `[projects."${work}"]`,'trust_level = "trusted"',''].join('\n');
    await writeFile(join(home,'config.toml'),config);
    await writeFile(join(home,'models_cache.json'),JSON.stringify({fetched_at:new Date().toISOString(),models:[model('gpt-6.2-sol','GPT-6.2-Sol',1),model('gpt-6.2-astra','GPT-6.2-Astra',2)]}));
    // The hook names the session and its rollout, which is what binds the Agent view to this pane.
    const report={hooks:[{type:'command',command:`'${companion}' ingest --agent codex --reported-history`,timeout:3}]};
    await writeFile(join(home,'hooks.json'),JSON.stringify({hooks:{UserPromptSubmit:[report],Stop:[report]}}));
    await writeFile(join(directory,'launch.sh'),`cd '${work}'\nexec env -i HOME='${directory}' CODEX_HOME='${home}' LAZYSH_STATE_DIR='${directory}/state' TMUX="$TMUX" TMUX_PANE="$TMUX_PANE" PATH=/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 '${codex}' --dangerously-bypass-hook-trust\n`);

    const gui=fixture.gui=await NativeGui.start();
    const name=`codex-${ssh.nonce.slice(0,12)}`;
    const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'tmux',name});
    const screen=()=>ssh.tmux(['capture-pane','-p','-t',name]);
    const shows=(text:string)=>vi.waitFor(async()=>expect(await screen()).toContain(text),{timeout:30_000,interval:200});
    const type=async(text:string)=>{await terminal.click();await typeText(browser,text);};

    await withUiState(gui,async()=>{
      gui.stage='owned first Codex turn';
      await type(`exec sh ${directory}/launch.sh\n`);
      await shows('Ask Codex to do anything');
      // Enter right behind typed characters is taken for part of a paste, so it is sent once the text is on screen.
      await type('first question');await shows('first question');
      await new Promise(done=>setTimeout(done,500));
      await type('\n');
      await shows('owned reply');

      gui.stage='owned Agent view of the Codex pane';
      await (await browser.$('div[role="group"][aria-label="Session view"] button[aria-label="Agent"]')).click();
      const view=await browser.$('section.agent-view:not([hidden])');
      await view.waitForDisplayed({timeout:20_000});
      await browser.waitUntil(async()=>(await view.getText()).includes('owned reply'),{timeout:30_000,timeoutMsg:'The Agent view did not follow the Codex pane'});
      const chip=await view.$('button.agent-model-chip');
      const reads=async(name:string,effort:'low'|'high')=>{
        const label=`Model ${name}, effort ${effort}. Change`;
        let shown:string|null=null;
        try {await browser.waitUntil(async()=>(shown=await chip.getAttribute('aria-label'))===label&&await chip.getAttribute('aria-busy')===null,{timeout:30_000});}
        catch(error) {throw new Error(`The chip does not read ${JSON.stringify(label)}: ${JSON.stringify(shown)}`,{cause:error});}
      };
      await reads('GPT-6.2-Sol','low');
      const choose=async(option:string)=>{
        await chip.click();
        const sheet=await browser.$('.agent-model-picker');await sheet.waitForDisplayed({timeout:20_000});
        const item=await sheet.$(option);await item.waitForDisplayed({timeout:20_000});await item.click();
        // The sheet closes only once the host read the change back from the pane.
        await sheet.waitForDisplayed({reverse:true,timeout:30_000,timeoutMsg:'The picker did not close on an applied change'});
      };

      gui.stage='owned model switch from the composer chip';
      await choose('.//div[@role="option"][.//strong[normalize-space(.)="GPT-6.2-Astra"]]');
      await reads('GPT-6.2-Astra','low');
      await shows('Model changed to gpt-6.2-astra low for this session only');

      gui.stage='owned effort switch from the composer chip';
      await choose('.//button[@role="radio"][normalize-space(.)="high"]');
      await reads('GPT-6.2-Astra','high');
      await shows('Model changed to gpt-6.2-astra high for this session only');

      // Read back from the agent itself: its next turn asks the provider for the chosen model and effort.
      gui.stage='owned turn after the switch';
      const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
      // What the companion typed into the pane for the switches is not this draft.
      expect(await draft.getValue()).toBe('');
      await draft.setValue('second question');
      const send=await view.$('button[aria-label="Send to the agent"]');
      await send.waitForEnabled({timeout:20_000});await send.click();
      await vi.waitFor(()=>expect(turns.filter(turn=>turn.body.includes('second question')).map(turn=>[turn.model,turn.effort]))
        .toContainEqual(['gpt-6.2-astra','high']),{timeout:30_000,interval:200});
      await reads('GPT-6.2-Astra','high');
      // Both switches were for this session: the saved default is as it was.
      expect(await readFile(join(home,'config.toml'),'utf8')).toContain('model = "gpt-6.2-sol"\nmodel_reasoning_effort = "low"\n');
    },screen);
  } finally {
    server.closeAllConnections();server.close();
  }
},300_000);
