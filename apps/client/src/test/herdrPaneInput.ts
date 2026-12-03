import {herdrNavigationTree} from './herdrNavigation';
/** Synthetic native replies of an unchanged stock Herdr's explicit pane input; no remote server or process runs. */
export const paneCandidate='52345678-1234-4234-8234-123456789abc';
export const paneReceipt='62345678-1234-4234-8234-123456789abc';
export const paneOccupant={paneId:'w2E:pF',terminalId:'term-one',focused:false,agent:'codex',cwd:'/work/codex',label:'Build 世界',title:'codex · build'};
export const panePrepared={kind:'prepared',candidate:paneCandidate,occupant:paneOccupant};
export const paneBound={kind:'bound',receipt:paneReceipt,occupant:paneOccupant,nextOperation:1};
/** One server with a Codex pane and a plain shell. */
export const paneTree={...herdrNavigationTree,panes:[...herdrNavigationTree.panes,{pane_id:'w2E:pG',terminal_id:'term-two',workspace_id:'w2E',tab_id:'w2E:tC',cwd:'/home/owner/shell dir',focused:false,agent_status:'idle'}]};
/** What each outcome of the host looks like to the app: `kind` is the native error kind the bridge returns. */
export const paneFailure=(kind:string)=>({kind:`herdr_pane_input_${kind}`,message:`Native detail for ${kind}`});
export function paneInputReply(command:string,args:unknown) {
  if(command==='multiplexer_sessions')return Promise.resolve([{name:'work'}]);
  if(command==='herdr_tree')return Promise.resolve(paneTree);
  const action=(args as {action:{kind:string;operation?:number}}).action;
  return Promise.resolve(action.kind==='prepare'?panePrepared:action.kind==='confirm'?paneBound:action.kind==='release'?{kind:'released'}:{kind:'delivered',nextOperation:action.operation!+1});
}
