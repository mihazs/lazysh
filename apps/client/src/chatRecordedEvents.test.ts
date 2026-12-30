import {expect,it} from 'vitest';
import {parseTranscript,groupTurns,foldWork} from './ChatPanel';
import {subAgentEventKinds} from './chatInjected';

const page=(messages:unknown[],agent='claude',view='active_branch')=>({schemaVersion:1,agent,view,messages,nextOffset:1,hasMore:false});
const goal={id:'e1',role:'event',blocks:[],event:{kind:'goal',text:'Merge every ready PR'}};

it('accepts the event messages of a Claude conversation and starts a new turn at each',()=>{
  const parsed=parseTranscript(page([{id:'p',role:'user',blocks:[{type:'text',text:'Go'}]},goal,{id:'a',role:'assistant',blocks:[{type:'text',text:'Done'}]}]));
  expect(parsed.messages.map(message=>message.role)).toEqual(['user','event','assistant']);
  expect(groupTurns(parsed.messages).map(turn=>[!!turn.prompt,!!turn.event])).toEqual([[true,false],[false,true]]);
});

it.each([
  ['an unknown kind',{...goal,event:{kind:'shout',text:'x'}}],
  ['blocks next to the event',{...goal,blocks:[{type:'text',text:'x'}]}],
  ['no event',{id:'e1',role:'event',blocks:[]}],
  ['an event on a user message',{id:'u',role:'user',blocks:[],event:{kind:'goal',text:'x'}}],
  ['an oversized detail',{...goal,event:{kind:'goal',text:'x',detail:'y'.repeat(5000)}}],
])('refuses %s',(_,message)=>{
  expect(()=>parseTranscript(page([message]))).toThrow();
});

it('accepts event messages of a Codex conversation but not of other agents or the records view',()=>{
  expect(parseTranscript(page([goal],'codex')).messages).toHaveLength(1);
  expect(()=>parseTranscript(page([goal],'gemini'))).toThrow();
  expect(()=>parseTranscript(page([goal],'claude','records'))).toThrow();
});

// The companion writes this event for a Codex `compacted` record and an OpenCode compaction; the page must not be refused for it.
it.each(['codex','opencode'])('shows the compaction line the companion writes for %s',agent=>{
  const compacted={id:'c1',role:'event',blocks:[],event:{kind:'compacted',text:''}};
  const extra=agent==='opencode'?{branchId:'ses_1',truncated:false,nextOffset:0}:{};
  expect(parseTranscript({...page([compacted],agent),...extra}).messages.map(message=>message.role)).toEqual(['event']);
});

it('keeps the lines of a Codex sub-agent in their turn, between the folds of its work',()=>{
  const line=(id:string,kind:string)=>({id,role:'event',blocks:[],event:{kind,text:'Bacon (reviewer) \u00b7 /root/auth_review',detail:'said it'}});
  const command={id:'c',role:'assistant',blocks:[{type:'tool_use',id:'c',name:'command',text:'git diff'},{type:'tool_result',id:'c',text:'ok'}]};
  const parsed=parseTranscript(page([
    {id:'p',role:'user',blocks:[{type:'text',text:'Go'}]},line('s',subAgentEventKinds[0]),command,line('a',subAgentEventKinds[3]),{...command,id:'d'},goal,line('w','subAgentWaited'),
    {id:'z',role:'assistant',blocks:[{type:'text',text:'Done'}]},
  ],'codex')).messages;
  const turns=groupTurns(parsed);
  // Only the harness goal starts a turn; the lines are activity of the turn they came in.
  expect(turns.map(turn=>[turn.prompt?.id,turn.event?.id,turn.activity.map(message=>message.id)])).toEqual([['p',undefined,['s','c','a','d']],[undefined,'e1',['w']]]);
  expect(foldWork(turns[0].activity).map(part=>Array.isArray(part)?part.map(message=>message.id):part.id)).toEqual(['s',['c'],'a',['d']]);
  expect(turns[1].answer?.id).toBe('z');
});

it('refuses a sub-agent line of a kind no companion writes',()=>{
  expect(()=>parseTranscript(page([{id:'x',role:'event',blocks:[],event:{kind:'subAgentDeleted',text:'x'}}],'codex'))).toThrow();
});

it('keeps an MCP server line in the turn it was recorded in, between the prompt and the reply',()=>{
  const mcp={id:'m',role:'event',blocks:[],event:{kind:'mcpFailed',text:'broken',signIn:'signin'}};
  const parsed=parseTranscript(page([
    {id:'p',role:'user',blocks:[{type:'text',text:'Go'}]},mcp,
    {id:'a',role:'assistant',blocks:[{type:'text',text:'Done'}]},
  ])).messages;
  const turns=groupTurns(parsed);
  expect(turns.map(turn=>[turn.prompt?.id,turn.activity.map(message=>message.id),turn.answer?.id])).toEqual([['p',['m'],'a']]);
  expect(foldWork(turns[0].activity).map(part=>Array.isArray(part)?'fold':part.id)).toEqual(['m']);
  expect(()=>parseTranscript(page([{...mcp,event:{...mcp.event,signIn:'y'.repeat(5000)}}]))).toThrow();
});

// The records readers label an unknown record and a compaction this way; refusing either line lost the whole page.
it.each(['pi','droid','cursor','kimi'])('opens a %s records view that holds Not shown natively and compaction lines',agent=>{
  const lines=[{id:'u',role:'event',blocks:[],event:{kind:'unmapped',text:'session.warning'}},{id:'c',role:'event',blocks:[],event:{kind:'compacted',text:''}}];
  expect(parseTranscript(page(lines,agent,'record_stream')).messages).toHaveLength(2);
});

it.each(['droid','kimi-code'])('refuses a %s records view line that no records reader writes',agent=>{
  expect(()=>parseTranscript(page([goal],agent,'record_stream'))).toThrow();
});

it('keeps hook and skill lines in their turn, and puts one that follows the answer below it',()=>{
  const line=(id:string,kind:string)=>({id,role:'event',blocks:[],event:{kind,text:'PostToolUse:Read'}});
  const say=(id:string)=>({id,role:'assistant',blocks:[{type:'text',text:'Done'}]});
  const command={id:'c',role:'assistant',blocks:[{type:'tool_use',id:'c',name:'command',text:'ls'},{type:'tool_result',id:'c',text:'ok'}]};
  const turns=groupTurns(parseTranscript(page([
    {id:'p',role:'user',blocks:[{type:'text',text:'Go'}]},line('s','hookMessage'),command,line('h','hookFailed'),say('z'),line('t','hookProblem'),
  ])).messages);
  expect(turns.map(turn=>[turn.prompt?.id,turn.event?.id,turn.activity.map(message=>message.id),turn.answer?.id])).toEqual([['p',undefined,['s','c','h'],'z'],[undefined,'t',[],undefined]]);
  expect(foldWork(turns[0].activity).map(part=>Array.isArray(part)?part.map(message=>message.id):part.id)).toEqual(['s',['c'],'h']);
});

// The companion labels what a records view does not know; refusing the line lost the whole transcript.
it.each(['copilot','droid','kimi','hermes'])('opens a %s records view that holds a Not shown natively line',agent=>{
  const label={id:'u',role:'event',blocks:[],event:{kind:'unmapped',text:'session.warning'}};
  expect(parseTranscript(page([label],agent,'record_stream')).messages).toHaveLength(1);
});

// The Grok Build conversation reader labels an unknown update this way; refusing the line lost the whole page.
it('opens a Grok Build conversation that holds a Not shown natively line',()=>{
  const line={id:'g',role:'event',blocks:[],event:{kind:'unmapped',text:'plugin_status'}};
  expect(parseTranscript(page([line],'grok-acp')).messages).toHaveLength(1);
});

it.each([['grok-acp','active_branch'],['kimi-code','record_stream']])('shows the MCP server lines of a %s page',(agent,view)=>{
  const lines=[{id:'f',role:'event',blocks:[],event:{kind:'mcpFailed',text:'broken'}},{id:'s',role:'event',blocks:[],event:{kind:'mcpSignIn',text:'signin'}}];
  expect(parseTranscript(page(lines,agent,view)).messages.map(message=>message.id)).toEqual(['f','s']);
});
