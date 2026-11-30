import {expect,test,type Page} from '@playwright/test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openClipboardTerminal} from './fixtures/localTerminal';
import {allowRemoteCopy,attachPtyClient,hasScript,ownedEnv,shellQuote} from './fixtures/ptyMultiplexer';

// rmux keeps tmux's commands, flags and formats, so the same cases run against it with `rmux -u`; CI installs it and sets LAZYSH_TEST_RMUX.
const multiplexers=[{name:'tmux',binary:process.env.LAZYSH_TEST_TMUX??'tmux',args:[]},{name:'rmux',binary:process.env.LAZYSH_TEST_RMUX,args:['-u']}];

/** A real tmux or rmux server and client in a PTY; lazysh's terminal pane renders the client's bytes. */
async function attachMultiplexer(page:Page,tmux:string,flags:string[],command:string) {
  const root=mkdtempSync(join(tmpdir(),'lazysh-tmux-clipboard-')),socket=join(root,'socket'),config=join(root,'tmux.conf');
  // Quiet `set` keeps older tmux releases without allow-passthrough usable.
  writeFileSync(config,['set -g status off','set -g mode-keys vi','set -g set-clipboard on','set -gq allow-passthrough on',
    "set -as terminal-overrides ',xterm*:Ms=\\E]52;%p1%s;%p2%s\\007'"].join('\n'));
  const env=ownedEnv({});
  expect(spawnSync(tmux,[...flags,'-S',socket,'-f',config,'new-session','-d','-x','80','-y','24',command],{env}).status).toBe(0);
  const client=await attachPtyClient(page,`${[shellQuote(tmux),...flags].join(' ')} -S ${shellQuote(socket)} attach`,env);
  // What tmux itself reports about its panes, so a step can wait for the server's state instead of for the keys' arrival.
  const pane=(format:string)=>spawnSync(tmux,[...flags,'-S',socket,'list-panes','-a','-F',format],{env,encoding:'utf8'}).stdout.trim();
  return {pane,async dispose(){await client.stop();spawnSync(tmux,[...flags,'-S',socket,'kill-server']);rmSync(root,{recursive:true,force:true});}};
}

for(const {name,binary,args:flags} of multiplexers)test.describe(`real ${name}`,()=>{
  const tmux=binary??name,available=spawnSync(tmux,['-V']).status===0&&hasScript;
  // CI installs tmux, so a missing binary there fails the spec rather than hiding it as a skip. rmux is installed only
  // where LAZYSH_TEST_RMUX names it (native-linux-runtimes), so the `client` job, which has tmux alone, skips it.
  test.skip(name==='rmux'?!binary||!available:!available&&!process.env.CI,`Requires ${name} and util-linux script on PATH (LAZYSH_TEST_${name.toUpperCase()} selects a binary).`);
  let session:Awaited<ReturnType<typeof attachMultiplexer>>|undefined;
  test.afterEach(async()=>{await session?.dispose();session=undefined;});

  test('copy mode selects and copies to reach the device clipboard through OSC 52 consent',async({page})=>{
    await openClipboardTerminal(page);
    session=await attachMultiplexer(page,tmux,flags,"printf 'alpha COPY_TARGET omega\\n'; exec sleep 600");
    await expect(page.locator('.terminal-canvas:visible .xterm-rows')).toContainText('COPY_TARGET');
    await page.locator('.terminal-canvas:visible .xterm-helper-textarea').focus();
    // The tmux "Copy mode" shortcut sends the prefix and `[`; the reader then searches and copies.
    // Each key waits for the tmux state it produces: a key that outruns the previous one starts the selection on the wrong cell.
    await page.keyboard.press('Control+b');await page.keyboard.type('[');
    await expect.poll(()=>session!.pane('#{pane_in_mode}')).toBe('1');
    if(name==='tmux') {
      // tmux opens the search prompt asynchronously: characters typed before it shows are read as copy-mode commands and drop out of the pattern ("OPY_TARGET" lands on column 7).
      await page.keyboard.type('?');
      await expect(page.locator('.terminal-canvas:visible .xterm-rows')).toContainText('(search up)');
      await page.keyboard.type('COPY_TARGET');await page.keyboard.press('Enter');
    } else {
      // rmux 0.10.0 draws no search prompt with the status line off, so there is nothing to wait for: walk to the word instead (top of the history, then the next word).
      await page.keyboard.type('g');
      await expect.poll(()=>session!.pane('#{copy_cursor_y}')).toBe('0');
      await page.keyboard.type('w');
    }
    // The cursor is on the first letter of COPY_TARGET, after "alpha ".
    await expect.poll(()=>session!.pane('#{copy_cursor_x}')).toBe('6');
    await page.keyboard.type(' e');
    if(name!=='tmux') {
      // rmux 0.10.0's `e` stops on the cell after the word, where tmux's stops on the word's last letter.
      await expect.poll(()=>session!.pane('#{copy_cursor_x}')).toBe('17');
      await page.keyboard.type('h');
    }
    await expect.poll(()=>session!.pane('#{copy_cursor_x}')).toBe('16');
    await page.keyboard.press('Enter');
    await allowRemoteCopy(page,'COPY_TARGET');
  });

  test('an application OSC 52 passes through tmux to the same consent prompt',async({page})=>{
    await openClipboardTerminal(page);
    session=await attachMultiplexer(page,tmux,flags,"sleep 1; printf '\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\' \"$(printf PASSTHROUGH_TARGET | base64)\"; exec sleep 600");
    await allowRemoteCopy(page,'PASSTHROUGH_TARGET');
  });
});
