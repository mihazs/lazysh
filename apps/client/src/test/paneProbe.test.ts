import {expect,it} from 'vitest';
import {probePane,type PaneProbe} from '../../native-e2e/tmuxPane';

/** A browser and terminal that poll like WebDriver; the pane prints its identity only for the `answers`th typed probe. */
function fakePane(answers:number) {
  let typed=0,output='';
  const browser={
    action:()=>{const chain={down:()=>chain,up:()=>chain,pause:()=>chain,perform:async()=>{typed+=1;if(typed===answers)output='PANE<7:BEFORE>';}};return chain;},
    waitUntil:async(condition:()=>Promise<boolean>,{timeout,timeoutMsg}:{timeout:number;timeoutMsg:string})=>{
      const deadline=Date.now()+timeout;
      while(!await condition()){if(Date.now()>deadline)throw new Error(timeoutMsg);await new Promise(resolve=>setTimeout(resolve,5));}
    },
  };
  const terminal={click:async()=>{},getText:async()=>output};
  return {browser:browser as never,terminal:terminal as never,typed:()=>typed};
}
const pane=(retype?:number):PaneProbe=>({command:tag=>`probe ${tag}\n`,identity:(text,tag)=>text.match(new RegExp(`PANE<(\\d+):${tag}>`))?.[1],timeout:300,retype});
// `typeText` performs one chain per call, so one typed probe is one `perform`.

it('types the probe again when a cold pane swallowed the first one',async()=>{
  const {browser,terminal,typed}=fakePane(2);
  expect(await probePane(browser,terminal,'BEFORE','never seen',pane(20))).toBe('7');
  expect(typed()).toBe(2);
});

it('types the probe once when the pane answers it and when the probe does not ask to retype',async()=>{
  const first=fakePane(1);
  expect(await probePane(first.browser,first.terminal,'BEFORE','never seen',pane(20))).toBe('7');
  expect(first.typed()).toBe(1);
  const lost=fakePane(2);
  await expect(probePane(lost.browser,lost.terminal,'BEFORE','never seen',pane())).rejects.toThrow('never seen');
  expect(lost.typed()).toBe(1);
});
