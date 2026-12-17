// @vitest-environment jsdom
import {invoke} from '@tauri-apps/api/core';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {chatFollowAccess as access} from './test/chatFollowAccess';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import ChatPanel from './ChatPanel';
import {conversationKey,rememberConversation} from './agentConversationCache';
import {useQuestionCard} from './agentDialogAnswer';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn(),Channel:class{onmessage:((event:unknown)=>void)|undefined;}}));
vi.mock('react-markdown',()=>({default:({children}:{children:string})=>children}));

const PAGE = 50;
let TOTAL = 12_000;
const message = (n: number) => ({id: `m${n}`, role: n % 2 ? 'assistant' : 'user', blocks: [{type: 'text', text: `message ${n}`}]});
/** What the host companion answers for a window of a 12k message session. */
function host(window?: {before?: string; after?: string; fromStart?: boolean}) {
  const index = (id: string) => Number(id.slice(1));
  let from = TOTAL - PAGE;
  if (window?.fromStart) from = 0;
  else if (window?.before) from = Math.max(0, index(window.before) - PAGE);
  else if (window?.after) from = index(window.after) + 1;
  const to = window?.before ? index(window.before) : Math.min(TOTAL, from + PAGE);
  return {schemaVersion: 1, agent: 'claude', view: 'active_branch', nextOffset: 0, hasMore: false, branchId: 'u', truncated: from > 0,
    ...(to < TOTAL ? {hasNewer: true} : {}), messages: Array.from({length: to - from}, (_, offset) => message(from + offset))};
}
/** Messages on screen: the ones inside a closed fold take no room. */
const shownRows = (root: ParentNode = document) => Array.from(root.querySelectorAll('article')).filter(node => !node.closest('details:not([open])')).length;
/** One prompt, then 199 records of autonomous work: a command and its result, and every tenth record something the agent says. */
const work = (n: number) => n === 0 ? {id: 'm0', role: 'user', blocks: [{type: 'text', text: 'Do the long job'}]}
  : n % 10 === 0 ? {id: `m${n}`, role: 'assistant', blocks: [{type: 'text', text: `note ${n}`}]}
  : n % 2 ? {id: `m${n}`, role: 'assistant', blocks: [{type: 'tool_use', id: `t${n}`, name: 'Bash', text: 'ls'}]}
  : {id: `m${n}`, role: 'tool', blocks: [{type: 'tool_result', id: `t${n - 1}`, text: 'ok'}]};
/** A companion without live watches: a paged Codex watch is told to fall back, any other watch has no channel. */
function watchCommand(command: string, args: unknown): {result: string | undefined} | undefined {
  if (command === 'agent_watch_stop') return {result: undefined};
  if (command !== 'agent_watch_start') return undefined;
  const stream = args as {page?: unknown; events: {onmessage: (event: unknown) => void}};
  if (!stream.page) throw new Error('no channel');
  stream.events.onmessage({type: 'unavailable', reason: 'companion_required'});
  return {result: 'old-page-watch'};
}
let oldCompanion: boolean;
const transcriptCalls = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === 'agent_transcript').map(([, args]) => (args as {window?: unknown}).window);
const articles = () => screen.queryAllByRole('article').map(node => node.textContent);

beforeEach(() => {
  vi.mocked(invoke).mockReset(); access(); oldCompanion = false; TOTAL = 12_000;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'agent_transcript') {
      const window = (args as {window?: Parameters<typeof host>[0]}).window;
      if (window && oldCompanion) throw new Error("error: unexpected argument '--before' found");
      return host(window);
    }
    const watch = watchCommand(command, args);
    if (watch) return watch.result;
    throw new Error(`Unexpected ${command}`);
  });
});
afterEach(cleanup);

/** The reader scrolled up from the newest message: jsdom has no layout, so the list reports a distance. */
const scrollAway = () => {
  const list = screen.getByRole('region', {name: 'Conversation messages'});
  for (const [key, value] of Object.entries({scrollHeight: 5000, clientHeight: 500, scrollTop: 100})) Object.defineProperty(list, key, {configurable: true, get: () => value, set: () => {}});
  fireEvent.scroll(list);
};
const open = async () => {
  render(<ChatPanel sessionId="host" bound={{agent: 'claude', path: '/host/session.jsonl'}} />);
  await screen.findByText(`message ${TOTAL - 1}`);
};

it('does not add an older duplicate prompt receipt to the latest verified frontier while paging',async()=>{
  TOTAL=75;
  const hash='a'.repeat(64), onPrompts=vi.fn<(...args:unknown[])=>void>();
  const bound={agent:'claude',path:'/host/session.jsonl'} as const;
  rememberConversation(conversationKey('host',bound,false),{messages:host().messages,older:true,queued:[]});
  let allowLatest!:()=>void;
  const held=new Promise<void>(resolve=>{allowLatest=resolve;});
  const pages=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    const page=await pages(command,args) as ReturnType<typeof host>;
    if(command==='agent_transcript')await held;
    return command==='agent_transcript'?{...page,messages:page.messages.map(message=>['m0','m74'].includes(message.id)?{...message,promptSha256:hash}:message)}:page;
  });
  render(<ChatPanel sessionId="host" bound={bound} onPrompts={onPrompts}/>);
  await screen.findByText('message 74');
  const proof=()=>onPrompts.mock.lastCall?.[2] as {latest:boolean;prompts:unknown[];messageIds:string[]};
  // Cached paint is deliberately not a receipt. Release the actual host read, then observe its exact frontier.
  expect(proof()).toMatchObject({latest:false,prompts:[]});
  allowLatest();
  const latest={latest:true,prompts:[{id:'m74',sha256:hash}]};
  await waitFor(()=>expect(proof()).toMatchObject(latest));
  scrollAway();fireEvent.click(screen.getByRole('button',{name:'Load earlier messages'}));
  await screen.findByText('message 0');
  await waitFor(()=>expect(proof()).toMatchObject(latest));
  expect(proof().messageIds).not.toContain('m0');
  expect(onPrompts.mock.calls.filter(call=>(call[2] as {latest:boolean}).latest).every(call=>!(call[2] as {messageIds:string[]}).messageIds.includes('m0'))).toBe(true);
});

it('keeps an older unanswered-on-this-page question out of the live composer', async () => {
  TOTAL = 75;
  const question = (id: string, prompt: string, label: string) => ({
    type: 'tool_use', id, name: 'request_user_input', text: '{}',
    card: {kind: 'question', questions: [{question: prompt, multiple: false, options: [{label}, {label: 'Other choice'}]}]},
  });
  const old = question('old-call', 'Historical choice', 'Historical answer');
  const current = question('new-call', 'Current choice', 'Current answer');
  const result = {type: 'tool_result', id: old.id, text: 'Answered earlier'};
  const pages = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const page = await pages(command, args) as ReturnType<typeof host>;
    const known = new Map([['m1', old], ['m65', result], ['m73', current]]);
    return {...page, agent: 'codex', messages: page.messages.map(message => {
      const block = known.get(message.id);
      return block ? {...message, role: block.type === 'tool_result' ? 'tool' : 'assistant', blocks: [block]} : message;
    })};
  });
  function ComposerOwner() {
    return <output aria-label="Live question ownership">{useQuestionCard('host') ? 'claimed' : 'available'}</output>;
  }
  const owner = () => screen.getByLabelText('Live question ownership').textContent;
  render(<><ChatPanel sessionId="host" timeline bound={{agent: 'codex', path: '/host/session.jsonl'}} /><ComposerOwner /></>);
  await screen.findByRole('button', {name: 'Current answer'});
  expect(owner()).toBe('claimed');
  scrollAway();
  fireEvent.click(screen.getByRole('button', {name: 'Jump to start'}));
  await screen.findByText('Historical choice');
  expect(owner()).toBe('available');
  expect(screen.getByText('Historical answer')).toBeTruthy();
  expect(screen.queryByRole('button', {name: 'Historical answer'})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Jump to latest'}));
  await screen.findByRole('button', {name: 'Current answer'});
  expect(owner()).toBe('claimed');
});

describe('reading a 12k message session from the Agent view', () => {
  it('opts into Codex history paging and reaches the start', async () => {
    TOTAL = 75;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'agent_transcript') {
        const options = args as {window?: Parameters<typeof host>[0]; allowLargeHistory?: boolean};
        expect(options.allowLargeHistory).toBe(true);
        return {...host(options.window), agent: 'codex'};
      }
      const watch = watchCommand(command, args);
      if (watch) return watch.result;
      throw new Error(`Unexpected ${command}`);
    });
    render(<ChatPanel sessionId="host" bound={{agent: 'codex', path: '/host/session.jsonl'}} />);
    await screen.findByText('message 74');
    scrollAway();
    expect(screen.getByRole('button', {name: 'Jump to start'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'Load earlier messages'}));
    await screen.findByText('message 0');
    expect(screen.getByText('Start of the session')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Load earlier messages'})).toBeNull();
  });

  it('shows what the agent said during a long tool-heavy turn, and its prompt once the pages reach it', async () => {
    TOTAL = 200;
    const pages = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const page = await pages(command, args) as ReturnType<typeof host>;
      return command === 'agent_transcript' ? {...page, messages: page.messages.map(row => work(Number(row.id.slice(1))))} : page;
    });
    render(<ChatPanel sessionId="host" timeline bound={{agent: 'claude', path: '/host/session.jsonl'}} />);
    await screen.findByText('note 190');
    expect(screen.getAllByRole('region', {name: 'Turn'})).toHaveLength(1);
    expect(shownRows()).toBe(5);
    for (const rows of [10, 15, 20]) {
      fireEvent.click(screen.getByRole('button', {name: 'Load earlier messages'}));
      await waitFor(() => expect(shownRows()).toBe(rows));
    }
    expect(screen.getByRole('article', {name: 'user'}).textContent).toContain('Do the long job');
    expect(screen.getByText('Start of the session')).toBeTruthy();
  });

  describe('when the newest page does not fill the list', () => {
    // The list is 1200 px tall and every message takes 10 px, so a page of 50 leaves it unscrollable.
    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', {configurable: true, get(this: HTMLElement) {return this.classList.contains('chat-messages') ? 1200 : 0;}});
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {configurable: true, get(this: HTMLElement) {return shownRows(this) * 10;}});
    });
    afterEach(() => {
      const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
      delete prototype.clientHeight; delete prototype.scrollHeight;
    });

    it('reads earlier pages until the list scrolls, and stays at the newest message', async () => {
      TOTAL = 1_000;
      await open();
      await screen.findByText('message 850');
      await waitFor(() => expect((screen.getByRole('button', {name: 'Load earlier messages'}) as HTMLButtonElement).disabled).toBe(false));
      expect(transcriptCalls()).toEqual([undefined, {before: 'm950'}, {before: 'm900'}]);
      expect(articles()).toHaveLength(3 * PAGE);
      expect(screen.getByRole('region', {name: 'Conversation messages'}).scrollTop).toBe(1500);
    });

    it('asks a host that cannot page only once', async () => {
      oldCompanion = true;
      await open();
      await screen.findByText(/Update the host companion/);
      await waitFor(() => expect((screen.getByRole('button', {name: 'Load earlier messages'}) as HTMLButtonElement).disabled).toBe(false));
      expect(transcriptCalls()).toEqual([undefined, {before: `m${TOTAL - PAGE}`}]);
    });
  });

  it('loads earlier pages in place until the first message, and never holds more than the window', async () => {
    TOTAL = 1_000;
    await open();
    expect(articles()).toHaveLength(PAGE);
    expect(screen.queryByText('Start of the session')).toBeNull();
    let reads = 0;
    while (screen.queryByText('Start of the session') === null) {
      fireEvent.click(screen.getByRole('button', {name: 'Load earlier messages'}));
      await waitFor(() => expect(transcriptCalls()).toHaveLength(2 + reads++));
      await waitFor(() => expect((screen.queryByRole('button', {name: 'Load earlier messages'}) as HTMLButtonElement | null)?.disabled ?? false).toBe(false));
      expect(articles().length).toBeLessThanOrEqual(400);
      if (reads > 400) throw new Error('never reached the start');
    }
    expect(screen.getByText('message 0')).toBeTruthy();
    // Each request named the message the window started at, so the page continued exactly where it ended.
    expect(transcriptCalls().slice(1, 3)).toEqual([{before: 'm950'}, {before: 'm900'}]);
    // The window gave up the newest messages to stay within its bounds: Jump to latest reads them back.
    expect(screen.queryByText('message 999')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Jump to latest'}));
    await screen.findByText('message 999');
    expect(transcriptCalls().at(-1)).toBeUndefined();
  }, 60_000);

  it('jumps to the start, reads forward from there, and returns to the newest page', async () => {
    await open();
    expect(screen.queryByRole('button', {name: 'Jump to start'})).toBeNull();
    scrollAway();
    fireEvent.click(screen.getByRole('button', {name: 'Jump to start'}));
    await screen.findByText('message 0');
    expect(transcriptCalls().at(-1)).toEqual({fromStart: true});
    expect(screen.getByText('Start of the session')).toBeTruthy();
    expect(screen.queryByText('message 11999')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Load later messages'}));
    await screen.findByText('message 99');
    expect(transcriptCalls().at(-1)).toEqual({after: 'm49'});
    expect(articles()).toHaveLength(100);
    fireEvent.click(screen.getByRole('button', {name: 'Jump to latest'}));
    await screen.findByText('message 11999');
    expect(screen.queryByText('Load later messages')).toBeNull();
  });

  it('keeps what is loaded and asks for a companion update when the host cannot page', async () => {
    await open();
    oldCompanion = true;
    fireEvent.click(screen.getByRole('button', {name: 'Load earlier messages'}));
    expect((await screen.findByRole('alert')).textContent).toContain('Update the host companion');
    expect(articles()).toHaveLength(PAGE);
    expect(screen.getByText('message 11999')).toBeTruthy();
  });
});

/** An IntersectionObserver whose sentinels are in range of the list as the test says, and that reports as the browser does: on observe. */
const reading = {top: false, bottom: false};
const observers: {options: IntersectionObserverInit}[] = [];
class FakeObserver {
  private live = true;
  constructor(private callback: (entries: {isIntersecting: boolean}[]) => void, options: IntersectionObserverInit) {observers.push({options});}
  observe(node: HTMLElement) {queueMicrotask(() => this.live && this.callback([{isIntersecting: node.dataset.edge === 'top' ? reading.top : reading.bottom}]));}
  disconnect() {this.live = false;}
}
const earlier = () => screen.getByRole('group', {name: 'Earlier messages'});

describe('reading on by scrolling, without a tap', () => {
  let inFlight: number, peak: number;
  beforeEach(() => {
    reading.top = reading.bottom = false; observers.length = 0; inFlight = peak = 0; TOTAL = 1_000;
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const serve = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command !== 'agent_transcript') return serve(command, args);
      peak = Math.max(peak, ++inFlight);
      try {await Promise.resolve(); return await serve(command, args);} finally {inFlight--;}
    });
  });
  afterEach(() => {cleanup(); vi.unstubAllGlobals();});

  it('reads earlier pages while the top is in range until the first message, one at a time and within the window', async () => {
    await open();
    reading.top = true;
    // Entering the margin starts the read: the sentinel is only reported once something re-arms it.
    fireEvent.click(within(earlier()).getByRole('button', {name: 'Load earlier messages'}));
    await screen.findByText('Start of the session', {}, {timeout: 20_000});
    expect(screen.getByText('message 0')).toBeTruthy();
    expect(peak).toBe(1);
    expect(articles().length).toBeLessThanOrEqual(400);
    expect(transcriptCalls().slice(1, 3)).toEqual([{before: 'm950'}, {before: 'm900'}]);
    // The prefetch margin is a screen and a half of the list, so a page lands before its edge is reached.
    expect(observers.every(({options}) => options.rootMargin === '150% 0px')).toBe(true);
    expect(screen.queryByText('Loading earlier messages')).toBeNull();
  }, 60_000);

  it('reads later pages while the bottom is in range until the end, and says where the session ends', async () => {
    await open();
    scrollAway();
    fireEvent.click(screen.getByRole('button', {name: 'Jump to start'}));
    await screen.findByText('Start of the session');
    expect(screen.queryByText('End of the session so far')).toBeNull();
    reading.bottom = true;
    fireEvent.click(screen.getByRole('button', {name: 'Load later messages'}));
    await screen.findByText('End of the session so far', {}, {timeout: 20_000});
    expect(screen.getByText('message 999')).toBeTruthy();
    expect(peak).toBe(1);
    expect(articles().length).toBeLessThanOrEqual(400);
    // The first message was released on the way: reading back up is possible.
    expect(within(earlier()).getByRole('button', {name: 'Load earlier messages'})).toBeTruthy();
  }, 60_000);

  it('stops at a failed page with a Retry row instead of trying again, and Retry reads it', async () => {
    await open();
    const serve = vi.mocked(invoke).getMockImplementation()!;
    let failures = 1;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if ((args as {window?: unknown}).window && failures-- > 0) throw new Error('connection reset');
      return serve(command, args);
    });
    reading.top = true;
    fireEvent.click(within(earlier()).getByRole('button', {name: 'Load earlier messages'}));
    expect((await screen.findByRole('alert')).textContent).toContain('connection reset');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(transcriptCalls()).toHaveLength(2);
    expect(articles()).toHaveLength(PAGE);
    fireEvent.click(screen.getByRole('button', {name: 'Retry'}));
    await screen.findByText('message 900');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops at a page that adds nothing instead of asking the host for it again and again', async () => {
    await open();
    const serve = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => (args as {window?: unknown}).window ? {...host(), messages: [], truncated: true} : serve(command, args));
    reading.top = true;
    fireEvent.click(within(earlier()).getByRole('button', {name: 'Load earlier messages'}));
    await screen.findByText('Start of the session');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(transcriptCalls()).toHaveLength(2);
  });

  it('holds a repeated page for explicit Retry without advancing or rearming the edge', async () => {
    await open();
    const serve = vi.mocked(invoke).getMockImplementation()!;
    let repeated = false;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'agent_transcript' && (args as {window?: unknown}).window) {
        if (!repeated) {repeated = true; return host();}
        reading.top = false;
      }
      return serve(command, args);
    });
    scrollAway();
    reading.top = true;
    fireEvent.click(within(earlier()).getByRole('button', {name: 'Load earlier messages'}));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Invalid transcript response.');
    expect(transcriptCalls()).toEqual([undefined, {before: 'm950'}]);
    expect(articles()).toHaveLength(PAGE);

    fireEvent.click(within(alert).getByRole('button', {name: 'Retry'}));
    await screen.findByText('message 900');
    expect(transcriptCalls()).toEqual([undefined, {before: 'm950'}, {before: 'm950'}]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('waits while text in the list is selected and resumes when the selection is gone', async () => {
    await open();
    const selection = vi.spyOn(document, 'getSelection');
    selection.mockReturnValue({isCollapsed: false, anchorNode: screen.getByText('message 999')} as unknown as Selection);
    document.dispatchEvent(new Event('selectionchange'));
    reading.top = true;
    await waitFor(() => expect(within(earlier()).getByRole('button', {name: 'Load earlier messages'})).toBeTruthy());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(transcriptCalls()).toHaveLength(1);
    selection.mockReturnValue({isCollapsed: true, anchorNode: null} as unknown as Selection);
    document.dispatchEvent(new Event('selectionchange'));
    await screen.findByText('message 900');
    selection.mockRestore();
  });
});
