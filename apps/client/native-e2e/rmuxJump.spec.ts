import {expect,it} from 'vitest';
import {NativeGui} from './fixture';
import {ownedRmux,rmux,rmuxClients,rmuxProbe} from './rmuxPane';
import {disconnectOwnedSsh,openOwnedSsh,ownedSshGui,workspaceAction,workspaceToolNames} from './sshUi';
import {probePane} from './tmuxPane';

const fixture=ownedSshGui();
const jumpPanel='section[aria-label="RMUX Jump To"]';

// rmux 0.10 binds no display for Jump To, so the native-linux job runs this case against the pinned 0.11.0 install only.
it.skipIf(process.env.LAZYSH_NATIVE_GUI_RMUX_JUMP!=='1')('attaches an owned rmux 0.11 session, jumps to its second window and leaves the session alive with no client after the tab closes',async()=>{
  fixture.captureSafe=false;
  const owned=await ownedRmux();
  fixture.ssh=owned;
  const {ssh}=owned;
  const version=(JSON.parse(await ssh.rmuxServer(['capabilities','--json']).finish('owned rmux capabilities',5000)) as {version:string}).version;
  expect(version).toBe('0.11.0');
  const name=`jump-${ssh.nonce.slice(0,12)}`;
  await rmux(ssh,['new-session','-d','-s',name,'-n','first']);
  await rmux(ssh,['new-window','-d','-t',name,'-n','second']);
  // The host's own view of the session: window index and name, and each pane's ID and shell PID.
  const windows=async()=>(await rmux(ssh,['list-windows','-t',name,'-F','#{window_index}:#{window_name}:#{window_active}'])).split('\n').filter(Boolean);
  const panes=async()=>(await rmux(ssh,['list-panes','-a','-F','#{window_name}=#{pane_id}:#{pane_pid}'])).split('\n').filter(Boolean).sort();
  const [first,second]=await windows();
  expect(first).toMatch(/^\d+:first:1$/);expect(second).toMatch(/^\d+:second:0$/);
  const secondLabel=second.split(':').slice(0,2).join(': ');

  const gui=fixture.gui=await NativeGui.start();
  const {browser}=await openOwnedSsh(gui,ssh);
  gui.stage='owned rmux Sessions panel';
  await workspaceAction(gui,'Sessions');
  const sessions=await browser.$('[aria-label="Multiplexer workspaces"]');await sessions.waitForDisplayed({timeout:20_000});
  await browser.waitUntil(async()=>new RegExp(`rmux ${version.replaceAll('.','\\.')} \\(\\w+\\)`).test(await sessions.getText()),{timeout:30_000,timeoutMsg:`Sessions did not show the host's rmux ${version}`});
  await (await sessions.$('button=Browse rmux sessions')).click();
  await (await sessions.$(`button=Attach ${name}`)).click();
  const terminal=await browser.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${name}`)}] .xterm-screen`);
  await terminal.waitForDisplayed({timeout:20_000});
  const before=await probePane(browser,terminal,'FIRST','Attached rmux pane identity was not observed',rmuxProbe);
  expect(await panes()).toContain(`first=${before}`);

  gui.stage='owned rmux Jump To';
  // The fixture must expose the display's TTY to the daemon, not just its PID.
  expect((await rmux(ssh,['list-clients','-F','#{client_control_mode}:#{client_tty}'])).split('\n')).toEqual(expect.arrayContaining([expect.stringMatching(/^0:\/dev\/pts\/\d+$/)]));
  // Jump To is listed only once the terminal holds a live binding to the rmux display.
  await browser.waitUntil(async()=>(await workspaceToolNames(gui)).includes('Jump To'),{timeout:30_000,timeoutMsg:'Jump To was not offered for the attached rmux 0.11 session'});
  /** The window each `aria-current` row belongs to: a pane row marks its window's pane, a window row marks itself. */
  const marked=()=>browser.execute((selector:string)=>{
    const found:string[]=[];let window='';
    for(const button of document.querySelectorAll(`${selector} .mux-list button`)) {
      if(!button.closest('.mux-pane-row'))window=button.textContent?.trim()??'';
      if(button.getAttribute('aria-current')==='location')found.push(window);
    }
    return found;
  },jumpPanel);
  /** Shows the panel (a narrow layout closes it after a jump) and waits for the one marked row to name `window`. */
  const showMarked=async(window:string)=>{
    let panel=await browser.$(jumpPanel);
    if(!await panel.isDisplayed()){await workspaceAction(gui,'Jump To');panel=await browser.$(jumpPanel);}
    await panel.waitForDisplayed({timeout:20_000});
    let found:string[]=[];
    await browser.waitUntil(async()=>(found=await marked()).length===1&&found[0].startsWith(window),{timeout:20_000,timeoutMsg:`Jump To did not mark ${window} as current`}).catch(error=>{throw new Error(`${error.message}; marked ${JSON.stringify(found)}`,{cause:error});});
    return panel;
  };
  const panel=await showMarked(first.split(':').slice(0,2).join(': '));
  await (await panel.$(`//button[starts-with(normalize-space(.),${JSON.stringify(secondLabel)}) and not(ancestor::*[contains(@class,'mux-pane-row')])]`)).click();
  await browser.waitUntil(async()=>(await windows())[1]?.endsWith(':1'),{timeout:20_000,timeoutMsg:'Jump To did not make the second rmux window current on the host'});
  await showMarked(secondLabel);

  gui.stage='owned rmux pane of the second window';
  const after=await probePane(browser,terminal,'SECOND','Second rmux window pane identity was not observed',rmuxProbe);
  expect(after).not.toBe(before);
  expect(await panes()).toContain(`second=${after}`);
  expect(await rmuxClients(ssh)).toBeGreaterThan(0);

  await disconnectOwnedSsh(gui,terminal,`Owned SSH GUI host / ${name}`);
  await browser.waitUntil(async()=>await rmuxClients(ssh)===0,{timeout:20_000,timeoutMsg:'Closing the tab left an rmux client attached'});
  expect((await rmux(ssh,['list-sessions','-F','#{session_name}'])).split('\n')).toContain(name);
  // Both panes keep the identity the app saw: the shells survived the closed tab and the jump.
  expect(await panes()).toEqual([`first=${before}`,`second=${after}`]);
  expect((await windows())[1]).toMatch(/:second:1$/);
},300_000);
