import {expect,it,vi} from 'vitest';
import {conversationSource,recordsAgents} from './agentConversationSource';

it('binds Kimi Code records only to one exact reported session',async()=>{
  const row={path:'/owned/work/session_1/agents/main/wire.jsonl',name:'session_1',sessionId:'session_1'};
  const invoke=vi.fn().mockResolvedValue({sessions:[row]});
  expect(recordsAgents['Kimi Code']).toBe('kimi-code');
  expect(await conversationSource(invoke as never,'ssh','kimi-code','session_1')).toEqual({path:row.path});
  expect(await conversationSource(invoke as never,'ssh','kimi-code','session_2')).toBeUndefined();
  invoke.mockResolvedValue({sessions:[row,row]});
  expect(await conversationSource(invoke as never,'ssh','kimi-code','session_1')).toBeUndefined();
});
