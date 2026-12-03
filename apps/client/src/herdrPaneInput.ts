import {record,uuid} from './ChatTerminalInput';
import {homeRelativePath,type useHerdrNavigation} from './useHerdrNavigation';

/** The pane's current occupant as Herdr reported it to the host; every text is bounded by the host and shown as plain text. */
export type PaneOccupant=Readonly<{paneId:string;terminalId:string;agent:string|null;cwd:string|null;label:string|null;title:string|null}>;
/** A pane of the attached server's tree that the user may pick; the host reads its occupant afresh when it is reviewed. */
export type PaneChoice=Readonly<{key:string;pane:string;terminal?:string;place:string;agent:string|null;cwd:string|null}>;
/** A native reply that is not the shape the bridge promises. */
const invalidPaneReply={kind:'herdr_pane_input_invalid_reply',message:'Unsupported Herdr pane input reply'};
const text=(value:unknown):string|null=>{
  if(value===null)return null;
  if(typeof value!=='string')throw invalidPaneReply;
  // Terminal titles and directories can carry control sequences: they are shown, never interpreted.
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g,'�').slice(0,512)||null;
};
function occupant(value:unknown,pane:string):PaneOccupant {
  const row=record(value,['paneId','terminalId','focused','agent','cwd','label','title']);
  if(row.paneId!==pane || typeof row.terminalId!=='string' || !row.terminalId || row.terminalId.length>256 || /[\x00-\x1f\x7f-\x9f]/.test(row.terminalId)
    || (row.focused!==null && typeof row.focused!=='boolean'))throw invalidPaneReply;
  return Object.freeze({paneId:pane,terminalId:row.terminalId,agent:text(row.agent),cwd:text(row.cwd),label:text(row.label),title:text(row.title)});
}
export function parsePanePrepared(value:unknown,pane:string):{candidate:string;occupant:PaneOccupant} {
  const row=record(value,['kind','candidate','occupant']);
  if(row.kind!=='prepared' || !uuid(row.candidate))throw invalidPaneReply;
  return {candidate:row.candidate,occupant:occupant(row.occupant,pane)};
}
/** The confirmation holds only while the host still reads the terminal the user was shown. */
export function parsePaneBound(value:unknown,shown:PaneOccupant):{receipt:string;occupant:PaneOccupant} {
  const row=record(value,['kind','receipt','occupant','nextOperation']);
  if(row.kind!=='bound' || !uuid(row.receipt) || row.nextOperation!==1)throw invalidPaneReply;
  const now=occupant(row.occupant,shown.paneId);
  if(now.terminalId!==shown.terminalId)throw {kind:'herdr_pane_input_stale',message:'The pane holds another terminal'};
  return {receipt:row.receipt,occupant:now};
}
/** Every pane of the selected server's tree, with the agent Herdr detects in it. */
export function paneChoices(data:ReturnType<typeof useHerdrNavigation>['data'],server:string,host:string):PaneChoice[] {
  const tree=data?.loaded && data.server===server?data.snapshot:undefined;
  if(!tree)return [];
  return tree.panes.map(pane=>{
    const agent=data!.rows.find(row=>row.pane_id===pane.pane_id && row.terminal_id===pane.terminal_id);
    const place=[tree.workspaces.find(item=>item.workspace_id===pane.workspace_id)?.label??pane.workspace_id,tree.tabs.find(item=>item.tab_id===pane.tab_id)?.label??pane.tab_id].join(' · ');
    return {key:JSON.stringify([pane.workspace_id,pane.tab_id,pane.pane_id,pane.terminal_id]),pane:pane.pane_id,terminal:pane.terminal_id,place,agent:agent?(agent.name??agent.agent):null,cwd:pane.cwd?homeRelativePath(pane.cwd,host):null};
  });
}
