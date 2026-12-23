import {expect,test,type Locator,type Page} from '@playwright/test';
import {fitsWidth} from './fixtures/dialogFit';
import {openLocalizedApp} from './fixtures/localizedApp';
import type {Kind,mountAgentLauncher} from './fixtures/AgentLauncherHarness';
declare global {interface Window {agentLauncher:ReturnType<typeof mountAgentLauncher>}}

// The native plan is replaced by a recorded stand-in that returns the argv the Rust plan builders produce; what this
// spec holds is the screen: the request each choice sends, the plan it shows before anything runs, the single
// confirmation, and that the new agent is followed in the Agent view while the terminal stays one tap away.
// The words of the real plans are asserted against real tmux, Zellij and Herdr by `herdr_create` in the cargo tests.
const mount=async(page:Page,kind:Kind,input=false)=>{
  await openLocalizedApp(page,'en');
  await page.evaluate(async ([kind,input])=>{const{mountAgentLauncher}=await import('/e2e/fixtures/AgentLauncherHarness.tsx');window.agentLauncher=mountAgentLauncher(kind as Kind,input as boolean);},[kind,input] as const);
  await expect(page.getByRole('region',{name:'Agent view'})).toBeVisible();
};
const calls=(page:Page,command:string)=>page.evaluate(command=>window.agentLauncher.calls.filter(call=>call.command===command).map(call=>call.args),command);
const commands=(dialog:Locator)=>dialog.locator('ol code').allTextContents();
/** What the plan shows for the multiplexer's own step, after the checks. */
const start={
  tmux:(label:string,directory:string,prompt='')=>`'tmux' '-u' '-L' 'default' 'new-window' '-P' '-F' '#{pane_id}' '-t' '=work:' '-n' '${label}' '-c' '${directory}' '--' 'codex'${prompt}`,
  zellij:(label:string,directory:string,prompt='')=>`'zellij' '--session=main' 'run' '--cwd=${directory}' '--name=${label}' '--' 'codex'${prompt}`,
  herdr:(label:string,directory:string)=>`'herdr' '--session' 'default' 'workspace' 'create' '--no-focus' '--label' '${label}' '--cwd' '${directory}'`,
};

/** Opens the Agent view's options menu and clicks one of its rows. */
const openMenuRow=async(page:Page,name:string)=>{
  await page.getByRole('button',{name:'Agent view options',exact:true}).click();
  await page.getByRole('group',{name:'Agent view options'}).getByRole('button',{name,exact:true}).click();
};

/** Opens New agent and fills the Codex agent and an existing folder, the start of every flow below. */
const fillCodexInFolder=async(page:Page)=>{
  await openMenuRow(page,'New agent');
  const dialog=page.getByRole('dialog',{name:'New agent'});
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('codex');
  await dialog.getByRole('textbox',{name:'Host folder'}).fill('/srv/api');
  return dialog;
};

for(const kind of ['tmux','zellij','herdr'] as const) {
  test(`${kind}: new agent in an existing folder, a new folder and a new worktree, reviewed before anything runs`,async({page})=>{
    await mount(page,kind);
    await openMenuRow(page,'New agent');
    const dialog=page.getByRole('dialog',{name:'New agent'});
    const agent=dialog.getByRole('combobox',{name:'Agent'});
    // Missing agents show as unavailable; the ones found on the host can be picked.
    await expect(agent.locator('option')).toHaveText(['Choose an agent','Codex (codex)','Claude Code (claude) · not installed','OpenCode (opencode)']);
    await expect(agent.locator('option:disabled')).toHaveText(['Claude Code (claude) · not installed']);
    await dialog.getByRole('button',{name:'Review commands'}).click();
    await expect(dialog.getByRole('alert')).toHaveText('Choose which agent to start.');
    await agent.selectOption('codex');
    await fitsWidth(page);
    const prompt=dialog.getByRole('textbox',{name:'Initial prompt (optional)'});
    // tmux and Zellij take a prompt with line breaks as one argument; Herdr's agent start takes one line.
    expect(await prompt.evaluate(node=>node.tagName)).toBe(kind==='herdr'?'INPUT':'TEXTAREA');
    const text=kind==='herdr'?"review 'this'":"review 'this'\nthen go";
    const shown=kind==='herdr'?"'--' 'review '\\''this'\\'''":"'review '\\''this'\\''\nthen go'";
    const argument=kind==='herdr'?'':` ${shown}`;
    const review=async(request:Record<string,unknown>)=>{
      await dialog.getByRole('button',{name:'Review commands'}).click();
      await expect(dialog.locator('ol code').first()).toBeVisible();
      const plans=await calls(page,kind==='herdr'?'herdr_workspace_plan':'multiplexer_launch_plan');
      expect(plans.at(-1)).toEqual(kind==='herdr'?{name:'default',request}:{multiplexer:{kind,name:kind==='tmux'?'work':'main'},request});
      await fitsWidth(page);
    };
    const agentRequest={kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/) as unknown as string,prompt:text};
    // Herdr names the agent it starts, and starts it as a last step in the new workspace's first pane.
    const finish=async(plan:string[])=>{
      if(kind!=='herdr')return plan;
      const {agent:{name}}=(await calls(page,'herdr_workspace_plan')).at(-1)!.request as {agent:{name:string}};
      return [...plan,`'herdr' '--session' 'default' 'agent' 'start' '${name}' '--kind' 'codex' '--pane' '<new-workspace-pane>' '--timeout' '60000' ${shown}`];
    };

    // An existing folder.
    await prompt.fill(text);
    await dialog.getByRole('textbox',{name:'Host folder'}).fill('/srv/api');
    await review({target:{type:'directory',label:'api',directory:'/srv/api'},agent:agentRequest});
    expect(await commands(dialog)).toEqual(await finish([
      "'command' '-v' '--' 'codex'",
      ...(kind==='herdr'?[]:["'test' '-d' '/srv/api'"]),
      kind==='herdr'?start.herdr('api','/srv/api'):start[kind]('api','/srv/api',argument),
    ]));
    await dialog.getByRole('button',{name:'Back'}).click();

    // A new folder: the host creates it, with its parents, before the agent starts in it.
    await dialog.getByRole('radio',{name:'A new folder'}).check();
    await dialog.getByRole('textbox',{name:'Host folder'}).fill('/srv/new project');
    await dialog.getByRole('textbox',{name:kind==='herdr'?'Workspace name (optional)':'Label (optional)'}).fill('scratch');
    await review({target:{type:'directory',label:'scratch',directory:'/srv/new project',create:true},agent:agentRequest});
    expect(await commands(dialog)).toEqual(await finish([
      "'command' '-v' '--' 'codex'",
      "'mkdir' '-p' '--' '/srv/new project'",
      kind==='herdr'?start.herdr('scratch','/srv/new project'):start[kind]('scratch','/srv/new project',argument),
    ]));
    await dialog.getByRole('button',{name:'Back'}).click();

    // A new worktree of the repository that holds a folder.
    await dialog.getByRole('radio',{name:'A new Git worktree'}).check();
    await expect(dialog.getByRole('button',{name:'Review commands'})).toBeDisabled();
    await dialog.getByRole('textbox',{name:'A folder inside the Git repository'}).fill('/srv/app/src');
    await dialog.getByRole('button',{name:'Read the repository'}).click();
    await dialog.getByRole('textbox',{name:'New branch'}).fill('feat/launcher');
    await expect(dialog.getByRole('textbox',{name:'Worktree path'})).toHaveValue('/srv/app-worktrees/feat-launcher');
    expect(await calls(page,'herdr_repository')).toEqual([{sessionId:'launcher-host',directory:'/srv/app/src'}]);
    await review({target:{type:'worktree',repository:'/srv/app',branch:'feat/launcher',base:'main',path:'/srv/app-worktrees/feat-launcher'},agent:agentRequest});
    expect(await commands(dialog)).toEqual(await finish([
      "'command' '-v' '--' 'codex'",
      "'git' '-C' '/srv/app' 'worktree' 'add' '-b' 'feat/launcher' '--' '/srv/app-worktrees/feat-launcher' 'main'",
      kind==='herdr'?start.herdr('feat/launcher','/srv/app-worktrees/feat-launcher'):start[kind]('feat/launcher','/srv/app-worktrees/feat-launcher',argument),
    ]));

    // Nothing ran while the commands were being reviewed; confirming runs exactly the reviewed request.
    expect(await calls(page,kind==='herdr'?'herdr_workspace_create':'multiplexer_launch')).toEqual([]);
    const reviewed=(await calls(page,kind==='herdr'?'herdr_workspace_plan':'multiplexer_launch_plan')).at(-1)!.request;
    await dialog.getByRole('button',{name:'Create and start agent'}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await calls(page,kind==='herdr'?'herdr_workspace_create':'multiplexer_launch')).toEqual([
      {sessionId:'launcher-host',...(kind==='herdr'?{name:'default'}:{multiplexer:{kind,name:kind==='tmux'?'work':'main'}}),request:reviewed},
    ]);

    // The Agent view follows the new agent without the terminal, which stays one tap away.
    await expect(page.getByText('Hello from the new agent')).toBeVisible({timeout:15_000});
    if(kind==='herdr')expect(await calls(page,'herdr_action')).toEqual([{sessionId:'launcher-host',name:'default',action:{type:'focusWorkspace',target:'wNEW'}}]);
    else expect((await calls(page,'tmux_chat')).filter(args=>(args.action as {kind:string}).kind==='input')).toEqual([]);
    expect(await page.evaluate(()=>window.agentLauncher.terminal.shown)).toBe(0);
    await openMenuRow(page,'Terminal');
    expect(await page.evaluate(()=>window.agentLauncher.terminal.shown)).toBe(1);
  });
}

for(const kind of ['tmux','zellij','herdr'] as const) {
  test(`${kind}: shows progress while the agent is created and until it reports, without moving the header or taking focus`,async({page})=>{
    await mount(page,kind);
    await page.evaluate(()=>{window.agentLauncher.gate.launch=true;window.agentLauncher.gate.report=false;});
    const header=page.locator('.agent-view-header');
    const top=await header.boundingBox();
    const dialog=await fillCodexInFolder(page);
    await dialog.getByRole('button',{name:'Review commands'}).click();
    await dialog.getByRole('button',{name:'Create and start agent'}).click();
    // The commands run: the status spins and the confirm button is busy, inside the sheet's own body.
    await expect(dialog.getByRole('status').filter({hasText:'Running the commands…'}).locator('.spinner')).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Starting…'})).toBeDisabled();
    await fitsWidth(page);
    await page.evaluate(()=>window.agentLauncher.gate.release());
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Created, but the agent has not reported: the view says so in one row under the header.
    const strip=page.getByRole('status').filter({hasText:'Starting Codex…'});
    await expect(strip).toBeVisible();
    await expect(strip).toContainText('/srv/api');
    await expect(strip.locator('.spinner')).toBeVisible();
    expect(await header.boundingBox()).toEqual(top);
    expect(await strip.evaluate(node=>node.contains(document.activeElement))).toBe(false);
    await page.evaluate(()=>{window.agentLauncher.gate.report=true;});
    await expect(page.getByText('Hello from the new agent')).toBeVisible({timeout:15_000});
    await expect(strip).toHaveCount(0);
  });
}

for(const kind of ['tmux','zellij','herdr'] as const) {
  test(`${kind}: arguments and the YOLO flag are reviewed as separate words and sent in the request`,async({page})=>{
    await mount(page,kind);
    const dialog=await fillCodexInFolder(page);
    await dialog.getByRole('textbox',{name:'Arguments (optional)'}).fill(`--model "two words" '$(id);'`);
    // YOLO is off until it is ticked; the note says what it turns off.
    const flag='--dangerously-bypass-approvals-and-sandbox';
    const yolo=dialog.getByRole('checkbox',{name:`YOLO: skip approval prompts (${flag})`});
    await expect(yolo).not.toBeChecked();
    await expect(dialog.getByRole('note')).toHaveCount(0);
    await fitsWidth(page);
    await yolo.check();
    await expect(dialog.getByRole('note')).toContainText("YOLO turns off Codex's approval prompts");
    await fitsWidth(page);
    const words=[flag,'--model','two words','$(id);'];
    const review=async()=>{
      await dialog.getByRole('button',{name:'Review commands'}).click();
      await expect(dialog.locator('ol code').first()).toBeVisible();
      const plan=(await calls(page,kind==='herdr'?'herdr_workspace_plan':'multiplexer_launch_plan')).at(-1)!;
      const request=(plan.request as {agent:{args?:string[]}}).agent;
      return {request,last:(await commands(dialog)).at(-1)};
    };
    const on=await review();
    expect(on.request.args).toEqual(words);
    expect(on.last).toContain(words.map(word=>`'${word}'`).join(' '));
    await expect(dialog.getByRole('note')).toContainText('runs commands and changes files without asking');
    await fitsWidth(page);
    // Back, YOLO off: the flag leaves the reviewed command and the request.
    await dialog.getByRole('button',{name:'Back'}).click();
    await yolo.uncheck();
    const off=await review();
    expect(off.request.args).toEqual(words.slice(1));
    expect(off.last).not.toContain(flag);
    await expect(dialog.getByRole('note')).toHaveCount(0);
  });
}

// No rmux display is bound here (as on rmux 0.10), so the request itself must name the labelled server.
test('rmux: new agent opens a window on the attached labelled server, reviewed first, and the terminal shows it',async({page})=>{
  await mount(page,'rmux');
  const dialog=await fillCodexInFolder(page);
  await dialog.getByRole('button',{name:'Review commands'}).click();
  await expect(dialog.getByText('a new rmux window in this session')).toBeVisible();
  expect((await commands(dialog)).at(-1)).toBe("'rmux' '-u' '-L' 'lab' 'new-window' '-P' '-F' '#{pane_id}' '-t' '=work:' '-n' 'api' '-c' '/srv/api' '--' 'codex'");
  await fitsWidth(page);
  const multiplexer={kind:'rmux',name:'work',tmuxServer:'lab'};
  const [planned]=await calls(page,'multiplexer_launch_plan');
  expect(planned.multiplexer).toEqual(multiplexer);
  expect(await calls(page,'multiplexer_launch')).toEqual([]);
  await dialog.getByRole('button',{name:'Create and start agent'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await calls(page,'multiplexer_launch')).toEqual([{sessionId:'launcher-host',multiplexer,request:planned.request}]);
  // This view cannot follow an unbound rmux pane, so it must not wait for that agent to report.
  await expect(page.getByRole('status').filter({hasText:'Starting Codex…'})).toHaveCount(0);
});

test('herdr: the agent starts in a new workspace by default or in a new tab of an existing one, reviewed first',async({page})=>{
  await mount(page,'herdr');
  await openMenuRow(page,'New agent');
  const dialog=page.getByRole('dialog',{name:'New agent'});
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('codex');
  const placement=dialog.getByRole('group',{name:'Herdr placement'});
  await expect(placement.getByRole('radio',{name:'New workspace'})).toBeChecked();
  await expect(dialog.getByRole('combobox',{name:'Workspace'})).toHaveCount(0);
  await dialog.getByRole('textbox',{name:'Host folder'}).fill('/srv/api');
  await expect(dialog.getByRole('textbox',{name:'Workspace name (optional)'})).toBeVisible();
  await fitsWidth(page);
  const review=async()=>{
    await dialog.getByRole('button',{name:'Review commands'}).click();
    await expect(dialog.locator('ol code').first()).toBeVisible();
    return {plan:(await calls(page,'herdr_workspace_plan')).at(-1)!.request as Record<string,unknown>,shown:await commands(dialog)};
  };
  // The default is today's request: no placement, a new workspace.
  const workspace=await review();
  expect(workspace.plan).not.toHaveProperty('placement');
  expect(workspace.shown[1]).toBe(start.herdr('api','/srv/api'));
  await dialog.getByRole('button',{name:'Back'}).click();

  await placement.getByRole('radio',{name:'New tab in an existing workspace'}).check();
  const pick=dialog.getByRole('combobox',{name:'Workspace'});
  await expect(pick.locator('option')).toHaveText(['Work · /work/codex']);
  // The chosen workspace's folder fills the folder field; the tab label is optional.
  await expect(dialog.getByRole('textbox',{name:'Host folder'})).toHaveValue('/work/codex');
  await expect(dialog.getByRole('textbox',{name:'Tab label (optional)'})).toBeVisible();
  await fitsWidth(page);
  // With the soft keyboard open the form scrolls and Review stays reachable.
  await page.setViewportSize({width:page.viewportSize()!.width,height:320});
  const tab=await review();
  expect(tab.plan.placement).toEqual({type:'tab',workspace:'w2E'});
  expect(tab.shown[1]).toBe("'herdr' '--session' 'default' 'tab' 'create' '--no-focus' '--workspace' 'w2E' '--label' 'codex' '--cwd' '/work/codex'");
  await expect(dialog.getByText(/becomes the first pane of the new tab/)).toBeVisible();
  await dialog.getByRole('button',{name:'Create and start agent'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await calls(page,'herdr_workspace_create')).toEqual([{sessionId:'launcher-host',name:'default',request:tab.plan}]);
  expect(await calls(page,'herdr_action')).toEqual([{sessionId:'launcher-host',name:'default',action:{type:'focusWorkspace',target:'w2E'}}]);
});

test('YOLO is remembered only for the agent the person asked, shown as ticked on the next dialog and cleared by unticking',async({page})=>{
  await mount(page,'tmux');
  const open=async()=>{
    await openMenuRow(page,'New agent');
    return page.getByRole('dialog',{name:'New agent'});
  };
  const yolo=(dialog:Locator)=>dialog.getByRole('checkbox',{name:/^YOLO: skip approval prompts/});
  const remember=(dialog:Locator)=>dialog.getByRole('checkbox',{name:/^Remember for/});
  let dialog=await open();
  const agent=dialog.getByRole('combobox',{name:'Agent'});
  await agent.selectOption('codex');
  await expect(remember(dialog)).toHaveCount(0);
  await yolo(dialog).check();
  await remember(dialog).check();
  await fitsWidth(page);
  await dialog.getByRole('button',{name:'Cancel'}).click();
  dialog=await open();
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('opencode');
  await expect(yolo(dialog)).not.toBeChecked();
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('codex');
  await expect(yolo(dialog)).toBeChecked();
  await expect(remember(dialog)).toBeChecked();
  await remember(dialog).uncheck();
  await dialog.getByRole('button',{name:'Cancel'}).click();
  dialog=await open();
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('codex');
  await expect(yolo(dialog)).not.toBeChecked();
});

test('terminal: with no multiplexer the plan ends in a new terminal session, opened only after the confirmation',async({page})=>{
  await mount(page,'terminal');
  await openMenuRow(page,'New agent');
  const dialog=page.getByRole('dialog',{name:'New agent'});
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('codex');
  // The prompt is one argument of the agent, so it may span lines, as under tmux and Zellij.
  expect(await dialog.getByRole('textbox',{name:'Initial prompt (optional)'}).evaluate(node=>node.tagName)).toBe('TEXTAREA');
  await dialog.getByRole('textbox',{name:'Host folder'}).fill('/srv/api');
  await dialog.getByRole('button',{name:'Review commands'}).click();
  await expect(dialog.locator('ol code').first()).toBeVisible();
  await fitsWidth(page);
  const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/) as unknown as string},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/) as unknown as string};
  expect((await calls(page,'terminal_launch_plan')).at(-1)).toEqual({request});
  const {terminalId}=(await calls(page,'terminal_launch_plan')).at(-1)!.request as {terminalId:string};
  expect(await commands(dialog)).toEqual(["'command' '-v' '--' 'codex'","'test' '-d' '/srv/api'",`'sh' '-c' 'cd \"$1\" && shift && exec \"$@\"' 'sh' '/srv/api' 'env' 'LAZYSH_TERMINAL=${terminalId}' 'codex'`]);
  await expect(dialog.getByText(/opens as its own tab/)).toBeVisible();
  // Reviewing ran nothing and opened no session.
  expect(await calls(page,'terminal_launch_prepare')).toEqual([]);
  expect(await page.evaluate(()=>window.agentLauncher.terminals)).toEqual([]);
  await dialog.getByRole('button',{name:'Create and start agent'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const reviewed=(await calls(page,'terminal_launch_plan')).at(-1)!.request;
  expect(await calls(page,'terminal_launch_prepare')).toEqual([{sessionId:'launcher-host',request:reviewed}]);
  expect(await page.evaluate(()=>window.agentLauncher.terminals)).toEqual([reviewed]);
  expect(await calls(page,'multiplexer_launch')).toEqual([]);
  // The new terminal's Agent view binds the one report that names the identifier the launch exported, with no manual pick.
  await expect(page.getByText('Hello from the new agent')).toBeVisible({timeout:15_000});
  await expect(page.getByRole('region',{name:'Last-reported agent sessions'})).toHaveCount(0);
  await openMenuRow(page,'Earlier sessions');
  await page.getByRole('button',{name:/Codex · Earlier design/}).click();
  await expect(page.getByText('Earlier fixture answer')).toBeVisible();
  await openMenuRow(page,'Resume in a new session');
  const resume=page.getByRole('dialog',{name:'Resume in a new session'});
  const prior='019aaaaa-0000-7000-8000-000000000000';
  await expect(resume.locator('ol code').last()).toContainText(`'codex' 'resume' '${prior}'`);
  const reviewedResume=(await calls(page,'terminal_launch_plan')).at(-1)!.request as typeof request;
  expect(reviewedResume).toMatchObject({target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',resume:prior},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)});
  expect(reviewedResume.terminalId).not.toBe(terminalId);
  expect(await page.evaluate(()=>window.agentLauncher.terminals)).toEqual([reviewed]);
  await resume.getByRole('button',{name:'Resume in a new session',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(()=>window.agentLauncher.terminals)).toEqual([reviewed,reviewedResume]);
  expect(await calls(page,'terminal_launch_prepare')).toEqual([{sessionId:'launcher-host',request:reviewed},{sessionId:'launcher-host',request:reviewedResume}]);
  expect(await page.evaluate(()=>window.agentLauncher.terminal.shown)).toBe(0);
  await expect(page.getByText('Hello from the new agent')).toBeVisible();

});

for(const kind of ['tmux','herdr'] as const)test(`${kind}: an oversized initial launch argument stays complete in the native editor`,async({page})=>{
  await mount(page,kind);
  const dialog=await fillCodexInFolder(page);
  const field=dialog.getByRole('textbox',{name:'Initial prompt (optional)'});
  const text=(kind==='tmux'?'line 😀\n':'line 😀 ').repeat(400);
  await field.fill(text);
  expect((await field.inputValue()).length).toBe(text.length);
  await dialog.getByRole('button',{name:'Review commands'}).click();
  await expect(dialog.getByRole('alert')).toHaveText('The initial launch argument can carry up to 2,000 UTF-8 bytes. Your full text is still in this editor.');
  await expect(field).toHaveValue(text);
  expect(await calls(page,kind==='tmux'?'multiplexer_launch_plan':'herdr_workspace_plan')).toEqual([]);
});

// A tmux pane names its first prompt by its id; a managed Herdr runtime by its pane and the terminal the launch reported, and it is claimed once its agent reports.
for(const kind of ['tmux','herdr'] as const)test(`${kind}: a first prompt beyond the launch argument starts the agent without it and keeps every character for the new runtime`,async({page})=>{
  await mount(page,kind,true);
  const dialog=await fillCodexInFolder(page);
  const field=dialog.getByRole('textbox',{name:'Initial prompt (optional)'});
  const text='line 😀 ünï\n'.repeat(200);
  await field.fill(text);
  await dialog.getByRole('button',{name:'Review commands'}).click();
  await expect(dialog.getByText(/Nothing is sent until you press Send there/)).toBeVisible();
  await fitsWidth(page);
  const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/) as unknown as string}};
  const [plan,launch]=kind==='tmux'?['multiplexer_launch_plan','multiplexer_launch']:['herdr_workspace_plan','herdr_workspace_create'];
  const host=kind==='tmux'?{multiplexer:{kind:'tmux',name:'work'}}:{name:'default'};
  expect(await calls(page,plan)).toEqual([{...host,request}]);
  expect(await commands(dialog)).toEqual(expect.not.arrayContaining([expect.stringContaining('line')]));
  expect(await calls(page,launch)).toEqual([]);
  await dialog.getByRole('button',{name:'Create and start agent'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await calls(page,launch)).toEqual([{sessionId:'launcher-host',...host,request}]);
  // Nothing was typed into any pane.
  expect((await calls(page,kind==='tmux'?'tmux_chat':'herdr_chat')).filter(args=>(args as {action:{kind:string}}).action.kind==='input')).toEqual([]);
  const read=(key:string)=>page.evaluate(async([kind,key])=>{
    const drafts=await import('/src/agentDrafts.ts');
    return drafts.readDraft(kind==='tmux'?drafts.paneDraftKey(JSON.stringify(['launcher-host','tmux:default']),'codex','%7'):drafts.draftKey('launcher-host','codex',key))?.text;
  },[kind,key]);
  // tmux keeps the whole text for the pane; the Herdr agent that reports from the runtime the launch made has taken it into its conversation, unsent.
  await expect.poll(async()=>(await read('session-new'))?.length,{timeout:15000}).toBe(text.length);
  expect((await read('session-new'))===text).toBe(true);
});
