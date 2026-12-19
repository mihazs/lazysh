/** Synthetic native guarded-Herdr replies; no remote server or process runs. */
export const herdrCandidate='32345678-1234-4234-8234-123456789abc';
export const herdrReceipt='42345678-1234-4234-8234-123456789abc';
export const herdrTarget={workspace:'workspace 世界',tab:'tab $(literal)',pane:'pane-one',terminal:'terminal-original',runtimeGeneration:'18446744073709551615',viewport:{x:0,y:1,width:80,height:24}};
export const herdrPrepared={kind:'prepared',candidate:herdrCandidate,destination:herdrTarget};
export const herdrBound={kind:'bound',receipt:herdrReceipt,destination:herdrTarget,nextOperation:1};
export const herdrCapabilities={kind:"capabilities",pickSpace:true,asyncQuestions:true,advancedAsyncQuestions:true};
export const herdrBlockingQuestionCapability={kind:"blocking_question_capability",supported:true};
export const herdrBlockingQuestionPagesCapability={kind:"blocking_question_pages_capability",supported:true};
export const herdrAsyncOtherCapability={kind:"async_other_capability",supported:true};
export const herdrPromptStreamCapability={kind:"prompt_stream_capability",supported:false};
export function herdrChatReply(_command:string,args:unknown) {
  const action=(args as {action:{kind:string;operation?:number}}).action;
  return Promise.resolve(action.kind==='status'?{kind:'status',available:true}:action.kind==='prepare'?herdrPrepared:action.kind==='confirm'?herdrBound:action.kind==='capabilities'?herdrCapabilities:action.kind==='blocking_question_capability'?herdrBlockingQuestionCapability:action.kind==='blocking_question_pages_capability'?herdrBlockingQuestionPagesCapability:action.kind==='async_other_capability'?herdrAsyncOtherCapability:action.kind==='prompt_stream_capability'?herdrPromptStreamCapability:action.kind==='release'?{kind:'released'}:{kind:'delivered',nextOperation:action.operation!+1});
}
