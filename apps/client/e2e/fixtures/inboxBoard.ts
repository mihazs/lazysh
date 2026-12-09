import {mountAgentBoard} from './AgentBoardHarness';

/** Mounts the Agent board whose Activity inbox lists the stored rows and records the detail of every `lazysh-inbox-open` they raise in `window.opened`. */
export function mountInboxBoard() {
  (window as unknown as {opened:unknown[]}).opened=[];
  window.addEventListener('lazysh-inbox-open',event=>(window as unknown as {opened:unknown[]}).opened.push((event as CustomEvent).detail));
  (window as unknown as {agentBoard:ReturnType<typeof mountAgentBoard>}).agentBoard=mountAgentBoard({key:'owned-host',label:'Build box'});
}
