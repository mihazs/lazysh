// @vitest-environment jsdom
import {Profiler} from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,render} from '@testing-library/react';
import {DWELL_MS,IDLE_RESUME_MS,TWEEN_MS,scrollPlan,watchRegion} from './agentAutoScroll';
import {AgentHeaderRegion} from './AgentHeaderRegion';
import {agentAutoScrollKey,setAgentAutoScroll,useAgentAutoScroll} from './agentAutoScrollSetting';
import {act,renderHook} from '@testing-library/react';

describe('scrollPlan',()=>{
  it('pages by the whole visible width and lands exactly on the end',()=>{
    expect(scrollPlan(126,36)).toEqual([0,36,72,90]);
    expect(scrollPlan(54,36)).toEqual([0,18]);
    expect(scrollPlan(80,36)).toEqual([0,36,44]);
  });
  it('has nothing to scroll when the text fits, and survives an unknown width',()=>{
    expect(scrollPlan(36,36)).toEqual([0]);
    expect(scrollPlan(0,0)).toEqual([0]);
    expect(scrollPlan(3,0)).toEqual([0,1,2,3]);
  });
});

let reduced=false;
let reduceListeners:(()=>void)[]=[];
/** jsdom has no layout: the region's sizes are what the test says. Taller-than-wide text (the old vertical axis) must never move it. */
function region(sizes:{scrollWidth:number;clientWidth:number;scrollHeight?:number;clientHeight?:number},direction?:'rtl'){
  const node=document.createElement('strong');
  if(direction) node.style.direction=direction;
  for(const [key,value] of Object.entries(sizes)) Object.defineProperty(node,key,{configurable:true,get:()=>value});
  document.body.append(node);
  return node;
}
const at=(node:HTMLElement)=>Math.abs(Math.round(node.scrollLeft));

beforeEach(()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout','requestAnimationFrame','cancelAnimationFrame','performance','Date']});
  reduced=false;reduceListeners=[];
  vi.stubGlobal('matchMedia',(query:string)=>({
    get matches(){return query.includes('reduce')?reduced:false;},
    addEventListener:(_:string,listener:()=>void)=>{if(query.includes('reduce'))reduceListeners.push(listener);},
    removeEventListener:()=>undefined,
  }));
});
afterEach(()=>{cleanup();document.body.replaceChildren();vi.useRealTimers();vi.unstubAllGlobals();});

describe('the header auto-scroll loop',()=>{
  const long={scrollWidth:126,clientWidth:36};

  it('rests, advances a page every dwell, rests at the end, returns to the start and repeats',()=>{
    const node=region(long);
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(DWELL_MS-100);
    expect(at(node)).toBe(0);
    vi.advanceTimersByTime(100+TWEEN_MS+50);
    expect(at(node)).toBe(36);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(at(node)).toBe(72);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(at(node)).toBe(90);
    // Resting at the end for a dwell, then back to the start, then the first rest again.
    vi.advanceTimersByTime(DWELL_MS-500);expect(at(node)).toBe(90);
    vi.advanceTimersByTime(500+TWEEN_MS+50);expect(at(node)).toBe(0);
    vi.advanceTimersByTime(DWELL_MS-500);expect(at(node)).toBe(0);
    vi.advanceTimersByTime(500+TWEEN_MS+50);expect(at(node)).toBe(36);
    watch.destroy();
  });

  it('walks right-to-left text toward negative offsets and returns to the start',()=>{
    const node=region(long,'rtl');
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(node.scrollLeft).toBe(-36);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(node.scrollLeft).toBe(-72);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(node.scrollLeft).toBe(-90);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(at(node)).toBe(0);
    watch.destroy();
  });

  it('ignores text that overflows only vertically: no focus stop, no movement',()=>{
    const node=region({scrollWidth:36,clientWidth:36,scrollHeight:126,clientHeight:36});
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(60_000);expect(at(node)).toBe(0);expect(node.scrollTop).toBe(0);
    expect(node.hasAttribute('tabindex')).toBe(false);
    watch.destroy();
  });

  it('hands the region to the user on input and resumes from where it is after the idle time',()=>{
    const node=region(long);
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(at(node)).toBe(36);
    node.dispatchEvent(new Event('wheel'));
    vi.advanceTimersByTime(IDLE_RESUME_MS-100);expect(at(node)).toBe(36);
    // Another touch moves the resume time out again.
    node.dispatchEvent(new Event('touchstart'));
    vi.advanceTimersByTime(IDLE_RESUME_MS-100);expect(at(node)).toBe(36);
    vi.advanceTimersByTime(100+TWEEN_MS+50);expect(at(node)).toBe(72);
    watch.destroy();
  });

  it('keeps still under reduced motion, then starts when the system allows motion',()=>{
    const node=region(long);
    reduced=true;
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(60_000);expect(at(node)).toBe(0);
    reduced=false;reduceListeners.forEach(listener=>listener());
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(at(node)).toBe(36);
    reduced=true;reduceListeners.forEach(listener=>listener());
    vi.advanceTimersByTime(60_000);expect(at(node)).toBe(36);
    watch.destroy();
  });

  it('does not move when the preference is off, but still names and focuses a region that overflows',()=>{
    const node=region(long);
    const watch=watchRegion(node,'Session title',false);
    vi.advanceTimersByTime(60_000);expect(at(node)).toBe(0);
    expect(node.tabIndex).toBe(0);expect(node.getAttribute('aria-label')).toBe('Session title');
    watch.destroy();
    expect(node.hasAttribute('tabindex')).toBe(false);expect(node.hasAttribute('aria-label')).toBe(false);
  });

  it('leaves text that fits alone: no focus stop, no name, no movement',()=>{
    const node=region({scrollWidth:36,clientWidth:36});
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(60_000);expect(at(node)).toBe(0);
    expect(node.hasAttribute('tabindex')).toBe(false);expect(node.hasAttribute('aria-label')).toBe(false);
    watch.destroy();
  });

  it('a text-only update keeps the rest running, a new title starts again at the start',()=>{
    const node=region(long);
    node.textContent='a';
    const watch=watchRegion(node,'Title',true);
    vi.advanceTimersByTime(DWELL_MS+TWEEN_MS+50);expect(at(node)).toBe(36);
    vi.advanceTimersByTime(DWELL_MS-1000);
    node.textContent='b';
    // The mutation observer reports it; the pending advance still fires on time.
    return Promise.resolve().then(()=>{
      vi.advanceTimersByTime(1000+TWEEN_MS+50);expect(at(node)).toBe(72);
      watch.restart();expect(at(node)).toBe(0);
      watch.destroy();
    });
  });
});

describe('AgentHeaderRegion',()=>{
  it('commits once however long the loop runs',()=>{
    for(const [key,value] of Object.entries({scrollWidth:126,clientWidth:36})) Object.defineProperty(HTMLElement.prototype,key,{configurable:true,get:()=>value});
    const commits=vi.fn();
    render(<Profiler id="header" onRender={commits}><AgentHeaderRegion as="strong" label="Title" resetKey="a">A long title</AgentHeaderRegion></Profiler>);
    const first=commits.mock.calls.length;
    vi.advanceTimersByTime(60_000);
    expect(commits.mock.calls.length).toBe(first);
    expect(document.querySelector('strong')!.scrollLeft).toBeGreaterThan(0);
    Reflect.deleteProperty(HTMLElement.prototype,'scrollWidth');Reflect.deleteProperty(HTMLElement.prototype,'clientWidth');
  });
});

describe('the auto-scroll preference',()=>{
  afterEach(()=>localStorage.clear());
  it('is on by default, off once switched, and remembered on this device',()=>{
    const {result}=renderHook(()=>useAgentAutoScroll());
    expect(result.current).toBe(true);
    act(()=>setAgentAutoScroll(false));
    expect(result.current).toBe(false);expect(localStorage.getItem(agentAutoScrollKey)).toBe('false');
    act(()=>setAgentAutoScroll(true));
    expect(result.current).toBe(true);
  });
  it('holds the choice for this run when storage is blocked',()=>{
    vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('blocked');});
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('blocked');});
    const {result}=renderHook(()=>useAgentAutoScroll());
    act(()=>setAgentAutoScroll(false));
    expect(result.current).toBe(false);
    act(()=>setAgentAutoScroll(true));
    vi.restoreAllMocks();
  });
});
