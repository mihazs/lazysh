import AxeBuilder from '@axe-core/playwright';
import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {designMessages} from './fixtures/agentDesignConversation';

// A reported title is cut at 80 characters, so the narrow windows below are where it does not fit one line (a 1280 px window shows all of it).
const longTitle='Review the nightly synchronization failure across every host and write it up';
const longChips={model:'claude-sonnet-5',mode:'plan',approval:'on-request',sandbox:'workspace-write',folder:'lazysh',branch:'main',worktree:`wt-${'long-name-'.repeat(30)}`,usage:{usedTokens:84000,limitTokens:200000}};
const autoScrollKey='lazysh.agent-auto-scroll.v1';

/** The Agent view with a long or short title; `loop:false` keeps the regions still so a layout is measured as it rests. */
async function open(page:Page,options:{title?:string;loop?:boolean;reduced?:boolean;width?:number;height?:number}={}) {
  await page.setViewportSize({width:options.width??390,height:options.height??800});
  if(options.loop===false) await page.addInitScript(key=>localStorage.setItem(key,'false'),autoScrollKey);
  if(options.reduced) await page.emulateMedia({reducedMotion:'reduce'});
  const agent=await openAgentView(page,{theme:'forest',messages:designMessages,state:'working',activity:'working',session:longChips,title:options.title??longTitle});
  const header=agent.locator('header');
  return {agent,header,title:header.locator('.agent-view-heading > strong'),facts:header.locator('.agent-view-facts')};
}
/** `scrollLeft` is negative in a right-to-left page; `left` is the distance from the start edge either way. */
const metrics=(region:Locator)=>region.evaluate(node=>({left:Math.abs(Math.round(node.scrollLeft)),scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,line:parseFloat(getComputedStyle(node).lineHeight),ellipsis:getComputedStyle(node).textOverflow==='ellipsis'}));
const left=async(region:Locator)=>(await metrics(region)).left;
/** A key pressed while the previous key's smooth scroll still runs is dropped, so wait until the offset stops moving. */
const settled=async(region:Locator)=>{let last=-1;await expect.poll(async()=>{const now=await left(region);const same=now===last;last=now;return same;}).toBe(true);};
const end=async(region:Locator)=>{const m=await metrics(region);return m.scrollWidth-m.clientWidth;};

/** From here the header's timers run only when the test says so. */
async function pausedClock(page:Page) {
  const now=await page.evaluate(()=>Date.now());
  await page.clock.pauseAt(now+500);
}

for(const width of [390,360]) {
  test(`at ${width} px, a long title stays on one line and scrolls sideways; the header keeps its height`,async({page})=>{
    const long=await open(page,{loop:false,width});
    const m=await metrics(long.title);
    expect(m.scrollWidth).toBeGreaterThan(m.clientWidth);
    expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight);
    expect(m.clientHeight).toBeLessThanOrEqual(m.line+1);
    expect(m.ellipsis).toBe(false);
    expect((await long.header.boundingBox())!.height).toBeLessThanOrEqual(44.5);
    await expect(long.title).toHaveAccessibleName('Session title, scrolls when long');
    await expect(long.title).toHaveAttribute('tabindex','0');
    // All of the text is in the page for a screen reader, whatever is scrolled into view.
    await expect(long.title).toHaveText(longTitle);
  });
  test(`at ${width} px, a short title does not scroll and does not take focus`,async({page})=>{
    const short=await open(page,{title:'Fix the build',loop:false,width});
    const m=await metrics(short.title);
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect((await short.header.boundingBox())!.height).toBeLessThanOrEqual(44.5);
    await expect(short.title).not.toHaveAttribute('tabindex');
  });
}

test('with the keyboard open (a short window) the header is the same one line and the chips stay hidden',async({page})=>{
  const {header,title,facts}=await open(page,{loop:false,height:500});
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(44.5);
  const m=await metrics(title);
  expect(m.scrollWidth).toBeGreaterThan(m.clientWidth);
  expect(m.clientHeight).toBeLessThanOrEqual(m.line+1);
  await expect(facts).toBeHidden();
});

test('chips stay on one line, scroll sideways, and no chip is cut or squeezed',async({page})=>{
  const {facts}=await open(page,{loop:false});
  const m=await metrics(facts);
  expect(m.scrollWidth).toBeGreaterThan(m.clientWidth);
  expect(m.clientHeight).toBeLessThanOrEqual(m.line+1);
  await expect(facts).toHaveAttribute('role','group');
  await expect(facts).toHaveAccessibleName('Session details, scrolls when long');
  const squeezed=await facts.evaluate(row=>[...row.querySelectorAll<HTMLElement>(':scope > *, .agent-pill')].filter(chip=>chip.scrollWidth>chip.clientWidth+1||chip.getBoundingClientRect().height>20).map(chip=>chip.textContent));
  expect(squeezed).toEqual([]);
  await expect(facts).toContainText('Plan mode');
  await expect(facts).toContainText('on-request · workspace-write');
  await expect(facts).toContainText('58% left');
});

test('the title and the chips scroll on their own and never move the page, the conversation or each other, even at their end',async({page},info)=>{
  const {agent,title,facts}=await open(page,{loop:false});
  const list=agent.locator('.chat-messages');
  const others=async()=>({facts:await left(facts),list:await list.evaluate(node=>node.scrollTop),page:await page.evaluate(()=>scrollY)});
  const before=await others();
  const box=(await title.boundingBox())!;
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  const limit=await end(title);
  for(let i=0;i<20;i++) await page.mouse.wheel(40,0);
  await expect.poll(()=>left(title)).toBe(limit);
  // Wheeling on past the end does not chain.
  await page.mouse.wheel(200,0);await page.mouse.wheel(200,0);
  expect(await others()).toEqual(before);
  const row=(await facts.boundingBox())!;
  await page.mouse.move(row.x+4,row.y+row.height/2);
  const rowEnd=await end(facts);
  for(let i=0;i<20;i++) await page.mouse.wheel(40,0);
  await expect.poll(()=>left(facts)).toBe(rowEnd);
  await page.mouse.wheel(300,0);
  expect(await left(title)).toBe(limit);
  expect(await list.evaluate(node=>node.scrollTop)).toBe(before.list);
  expect(await page.evaluate(()=>scrollY)).toBe(before.page);
  if(info.project.name==='phone') {
    // A finger dragging the title sideways from its end moves nothing else either.
    const cdp=await page.context().newCDPSession(page);
    const at=(await title.boundingBox())!;
    await cdp.send('Input.synthesizeScrollGesture',{x:at.x+at.width/2,y:at.y+at.height/2,xDistance:-60,gestureSourceType:'touch',speed:400});
    expect(await left(title)).toBe(limit);
    expect(await left(facts)).toBe(rowEnd);
    expect(await list.evaluate(node=>node.scrollTop)).toBe(before.list);
  }
});

test('in a right-to-left page the regions start at the right, scroll toward the left and take chips in reading order',async({page})=>{
  const {header,title,facts}=await open(page,{loop:false,title:'مراجعة فشل المزامنة الليلية عبر كل المضيفين وتلخيص النتائج للفريق كاملة'});
  await page.evaluate(()=>{document.documentElement.dir='rtl';});
  const m=await metrics(title);
  expect(m.scrollWidth).toBeGreaterThan(m.clientWidth);expect(m.clientHeight).toBeLessThanOrEqual(m.line+1);
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(44.5);
  const row=(await facts.boundingBox())!;
  const first=await facts.evaluate(node=>node.firstElementChild!.getBoundingClientRect().right);
  expect(first).toBeGreaterThan(row.x+row.width-40);
  await title.evaluate(node=>{node.scrollLeft=-(node.scrollWidth-node.clientWidth);});
  expect(await left(title)).toBeGreaterThan(0);
  expect(await title.evaluate(node=>node.scrollLeft)).toBeLessThan(0);
});

test('the scrolling regions pass axe and the arrow keys scroll them, toward the end in either direction of text',async({page})=>{
  const {title,facts}=await open(page,{loop:false});
  expect((await new AxeBuilder({page}).include('header').withRules(['scrollable-region-focusable']).analyze()).violations.map(violation=>violation.id)).toEqual([]);
  for(const region of [title,facts]) {
    await region.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(()=>left(region)).toBeGreaterThan(0);
    await settled(region);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(()=>left(region)).toBe(0);
  }
  // In a right-to-left page the end is on the left, so ArrowLeft goes forward.
  await page.evaluate(()=>{document.documentElement.dir='rtl';});
  await title.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(()=>left(title)).toBeGreaterThan(0);
  await settled(title);
  await page.keyboard.press('ArrowRight');
  await expect.poll(()=>left(title)).toBe(0);
});

test.describe('the loop, on a clock the test drives',()=>{
  test.beforeEach(async({page})=>{await page.clock.install();});

  test('rests five seconds, advances a page at a time, rests at the end, returns to the top and loops, without moving the header',async({page})=>{
    const {header,title,facts}=await open(page);
    await pausedClock(page);
    const box=await header.boundingBox();
    // One look a second for 40 s: the title rests on each page about five seconds, visits the top and the end, and goes round again.
    const samples:number[]=[],chips:number[]=[];
    for(let second=0;second<40;second++) {await page.clock.runFor(1000);samples.push(await left(title));chips.push(await left(facts));}
    const last=await end(title);
    expect(samples).toContain(0);expect(samples).toContain(last);
    const runs=samples.reduce<number[]>((all,value,index)=>{if(index&&value===samples[index-1])all[all.length-1]++;else all.push(1);return all;},[]);
    expect(Math.max(...runs),`runs ${runs}`).toBeGreaterThanOrEqual(4);
    expect(Math.max(...runs),`runs ${runs}`).toBeLessThanOrEqual(7);
    // It rests only on the top, on whole pages and on the end; between those it is in a 400 ms tween.
    const {clientWidth}=await metrics(title);
    const resting=samples.filter((value,index)=>value===samples[index-1]&&value===samples[index-2]);
    for(const value of resting) expect(value===0||value===last||value%clientWidth===0,`rested at ${value}`).toBe(true);
    // The chips loop on their own, and the header never changed size.
    expect(Math.max(...chips)).toBeGreaterThan(0);
    expect(await header.boundingBox()).toEqual(box);
  });

  test('input hands a region to the user, and it resumes from where it is after ten idle seconds, the other region unaffected',async({page})=>{
    // Long enough to need several pages, so the held region is still mid-way when it resumes.
    const {title,facts}=await open(page,{title:`${longTitle} ${longTitle} ${longTitle}`});
    await pausedClock(page);
    await page.clock.runFor(6000);
    const chipsBefore=await left(facts);
    expect(await left(title)).toBeGreaterThan(0);
    await title.dispatchEvent('wheel');
    const held=await left(title);
    await page.clock.runFor(9000);
    expect(await left(title)).toBe(held);
    // The chips kept their own loop meanwhile.
    // With the header buttons in the menu the chips have room for fewer pages, so the loop may already have returned to the start: it moved on either way.
    expect(await left(facts)).not.toBe(chipsBefore);
    await page.clock.runFor(2000);
    expect(await left(title)).toBeGreaterThan(held);
    // A key press and focus in the region stop it just the same.
    await title.focus();
    const focused=await left(title);
    await page.clock.runFor(30_000);
    expect(await left(title)).toBe(focused);
  });

  test('a device that asks for reduced motion never auto-scrolls, still scrolls by hand, and starts when it stops asking',async({page})=>{
    const {title,facts}=await open(page,{reduced:true});
    const box=(await title.boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.wheel(40,0);
    await expect.poll(()=>left(title)).toBeGreaterThan(0);
    await title.evaluate(node=>{node.scrollLeft=0;});await facts.evaluate(node=>{node.scrollLeft=0;});
    await page.mouse.move(0,0);
    await pausedClock(page);
    await page.clock.runFor(60_000);
    expect(await left(title)).toBe(0);expect(await left(facts)).toBe(0);
    await page.emulateMedia({reducedMotion:'no-preference'});
    // The media query's change event is delivered with the next frame, which the paused clock does not hold back.
    await page.waitForTimeout(200);
    await page.clock.runFor(6000);
    expect(await left(title)).toBeGreaterThan(0);expect(await left(facts)).toBeGreaterThan(0);
  });

  test('the Preferences switch off keeps both regions still; they still scroll by hand',async({page})=>{
    await page.addInitScript(key=>localStorage.setItem(key,'false'),autoScrollKey);
    const {title,facts}=await open(page);
    await pausedClock(page);
    await page.clock.runFor(60_000);
    expect(await left(title)).toBe(0);expect(await left(facts)).toBe(0);
    await title.evaluate(node=>{node.scrollLeft=10;});
    expect(await left(title)).toBe(10);
  });
});
