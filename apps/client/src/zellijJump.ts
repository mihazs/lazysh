import type {TmuxJumpSnapshot} from './bridge';

/** `zellij_jump_tabs`' answer: the tabs (a tab without a stable id cannot be a destination) and how many clients are attached. */
export type ZellijJumpTabs={tabs:{id?:number;position:number;name:string;active:boolean}[];clients:number;/** The terminal pane focused by the one attached client. */pane?:number};

/**
 * Jump To's snapshot of one Zellij session: its tabs as the windows of a single session, numbered from 1 like the tab strip.
 * Zellij cannot address a client from the command line, so a tab is current, and a jump allowed, only while this terminal is the
 * one client attached (#2046); otherwise no row claims to be current and the panel offers no jump.
 */
export function zellijSnapshot(name:string,{tabs,clients}:ZellijJumpTabs):TmuxJumpSnapshot {
  const activeTabs=tabs.filter(tab=>tab.active);
  // The native adapter reads tabs and clients separately. A detach can leave two active rows with one reported client.
  const zellijClientState=clients===0?'none':clients!==1?'multiple':activeTabs.length>1?'inconsistent':undefined;
  const active=zellijClientState===undefined ? activeTabs[0] : undefined;
  return {
    generation:'',
    current:{sessionId:name,windowId:active?.id!==undefined ? String(active.id) : ''},
    ...(zellijClientState ? {zellijClientState} : {}),
    sessions:[{id:name,name,restoreName:name,windows:tabs.flatMap(tab=>tab.id===undefined ? [] : [{id:String(tab.id),index:tab.position+1,name:tab.name}])}],
  };
}
