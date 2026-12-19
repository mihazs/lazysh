import {consentStore} from './companionUpdate';

/** Host setup (#3939): the companion's `setup` command as the app reads it. Every state is a closed set; anything else is refused. */
export type SetupAgent='claude'|'codex'|'droid'|'gemini'|'cursor'|'opencode'|'cline'|'copilot'|'amp'|'kimi-code'|'grok'|'antigravity';
export type HostSetupRequest=
  | {action:'check'}
  | {action:'repair'}
  /** Removes the shim and the recorded hooks and forgets the opt-in; `purge` also deletes the companion from the host. */
  | {action:'uninstall';purge?:boolean}
  /** Name at least one item: the shim, or the hooks of detected agents. */
  | {action:'apply';shim?:boolean;hooks?:SetupAgent[]};
export type ShimState='installed'|'partial'|'absent'|'failed'|'unsupported';
export type HookState='absent'|'prepared'|'configured'|'removed'|'installed'|'conflict'|'unsupported'|'missingProfile'|'failed';
export type HostSetupReport={
  schemaVersion:1;action:'check'|'apply'|'repair'|'uninstall';
  /** The companion's version. */
  version:string;
  /** False when an item did not end as asked; the items say which. */
  complete:boolean;
  /** What the user opted into on this host. */
  recorded:{shim:boolean;hooks:SetupAgent[]};
  /** Only a removal that asked for it says whether the companion's managed directory was deleted. */
  purged?:boolean;
  items:{
    /** `null` when this run did not touch the shim. */
    shim:{state:ShimState;reason:string|null}|null;
    hooks:{agent:SetupAgent;state:HookState;profileRoot:string|null}[];
  };
};
/** `companionTooOld`: the host's companion has no `setup`, and nothing was changed. */
export type HostSetupOutcome={status:'companionTooOld'}|({status:'report'}&HostSetupReport);

const AGENTS:readonly string[]=['claude','codex','droid','gemini','cursor','opencode','cline','copilot','amp','kimi-code','grok','antigravity'];
const SHIM:readonly string[]=['installed','partial','absent','failed','unsupported'];
const HOOKS:readonly string[]=['absent','prepared','configured','removed','installed','conflict','unsupported','missingProfile','failed'];
const MAX_HOOKS=16;
const bad=():never=>{throw new Error('Invalid host setup response');};
const record=(value:unknown,keys:string[]):Record<string,unknown>=>{
  if(typeof value!=='object'||value===null||Array.isArray(value)||Object.keys(value).sort().join()!==[...keys].sort().join())return bad();
  return value as Record<string,unknown>;
};
const member=<T extends string>(value:unknown,set:readonly string[]):T=>typeof value==='string'&&set.includes(value)?value as T:bad();
const list=<T>(value:unknown,read:(item:unknown)=>T):T[]=>Array.isArray(value)&&value.length<=MAX_HOOKS?value.map(read):bad();
const text=(value:unknown,max:number):string=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value)?value:bad();

export function parseHostSetup(value:unknown):HostSetupOutcome {
  if(typeof value==='object'&&value!==null&&(value as {status?:unknown}).status==='companionTooOld'){record(value,['status']);return {status:'companionTooOld'};}
  const keys=['status','schemaVersion','action','version','complete','recorded','items'];
  const {status,schemaVersion,action,version,complete,recorded,items,purged}=record(value,typeof value==='object'&&value!==null&&'purged' in value?[...keys,'purged']:keys);
  if(status!=='report'||schemaVersion!==1||typeof complete!=='boolean'||(purged!==undefined&&(action!=='uninstall'||typeof purged!=='boolean')))return bad();
  const known=record(recorded,['shim','hooks']);
  const rows=record(items,['shim','hooks']);
  if(typeof known.shim!=='boolean')return bad();
  const shim=rows.shim===null?null:(()=>{const row=record(rows.shim,['state','reason']);return {state:member<ShimState>(row.state,SHIM),reason:row.reason===null?null:text(row.reason,64)};})();
  return {
    status:'report',schemaVersion:1,action:member<HostSetupReport['action']>(action,['check','apply','repair','uninstall']),version:text(version,64),complete,...(purged===undefined?{}:{purged}),
    recorded:{shim:known.shim,hooks:list(known.hooks,agent=>member<SetupAgent>(agent,AGENTS))},
    items:{shim,hooks:list(rows.hooks,item=>{
      const row=record(item,['agent','state','profileRoot']);
      return {agent:member<SetupAgent>(row.agent,AGENTS),state:member<HookState>(row.state,HOOKS),profileRoot:row.profileRoot===null?null:text(row.profileRoot,4096)};
    })},
  };
}

/** The per-host answer to "Set up lazysh on this host": Always, Not now (this session only, so never stored) or Never. */
export const setupConsent=consentStore('lazysh.host-setup-consent.v1','lazysh-host-setup-consent');

/** What the card would write: the companion (absent or too old to have `setup`), the browser shim, and the lifecycle hooks of detected agents whose profile directory exists. `conflicts` are shown and never changed. */
export type SetupPlan={companion:boolean;shim:boolean;hooks:SetupAgent[];conflicts:SetupAgent[];
  /** The managed Herdr (#3943): only offered, never part of Always. */
  herdr?:boolean};
/** `undefined` when there is nothing to offer: the shim is on or impossible here and no detected agent can take the hooks. */
export function planHostSetup(outcome:HostSetupOutcome):SetupPlan|undefined {
  if(outcome.status==='companionTooOld')return {companion:true,shim:true,hooks:[],conflicts:[]};
  const shim=outcome.items.shim?.state;
  const agents=(...states:HookState[])=>outcome.items.hooks.filter(row=>states.includes(row.state)).map(row=>row.agent);
  const plan={companion:false,shim:shim==='absent'||shim==='partial'||shim==='failed',hooks:agents('absent','prepared'),conflicts:agents('conflict')};
  return plan.shim||plan.hooks.length?plan:undefined;
}
