// Companion output for recorded fixtures; asserted by apps/agent/tests/interaction_cards.rs.
import recorded from './interactionPages.json' with {type:'json'};

const {claudeWaiting:waiting,...pages}=recorded;
export const interactionPages={...pages,
  claudeWaiting:{...recorded.claudeIdle,...waiting,messages:recorded.claudeIdle.messages.slice(0,waiting.messages)}};

// Bounded optional metadata from the Codex 0.175.0 completed async AgentMessage projection.
export const recordedCodexQuestionsPage={
  schemaVersion:1,agent:'codex',view:'active_branch',nextOffset:100,hasMore:false,
  messages:[{id:'recorded',role:'assistant',blocks:[{type:'text',text:'Which color?\n- Red\n- Green\n\nWhich color?',recordedAsyncQuestions:[
    {id:'["request_user_input_async","call",0]',title:'Which color?',options:['Red','Green']},
    {id:'["request_user_input_async","call",1]',title:'Which color?',options:[]},
  ]}]}],
};
