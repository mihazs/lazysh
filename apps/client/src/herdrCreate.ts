import type {HerdrTree} from './useHerdrNavigation';

/** Mirrors the native checks so the dialog explains a problem before any host call. */
const control=/[\x00-\x1f\x7f-\x9f]/u;
const bytes=(value:string)=>new TextEncoder().encode(value).length;
function freeText(value:string,limit:number) {
  return value.trim().length>0 && bytes(value)<=limit && !control.test(value) && !value.includes('\\');
}
export function validLabel(value:string) {return freeText(value,200);}
export function validAbsolutePath(value:string) {
  return freeText(value,4096) && value.startsWith('/') && !value.split('/').slice(1).some(part=>part==='.'||part==='..');
}
const windowsRoot=/^[A-Za-z]:[\\/]/;
export function validWindowsAbsolutePath(value:string) {
  return windowsRoot.test(value) && bytes(value)<=4096 && !control.test(value)
    && value.slice(3).split(/[\\/]/).every(part=>part!=='.' && part!=='..' && !/[<>:"|?*]/.test(part));
}
export function joinHostDirectory(path:string,name:string,nativeWindows=false) {
  const separator=nativeWindows?'\\':'/';
  const parent=nativeWindows?path.replace(/[\\/]+$/,'').replaceAll('/','\\'):path==='/'?'':path;
  return `${parent}${separator}${name}`;
}
export function parentHostDirectory(path:string,nativeWindows=false) {
  if(!nativeWindows)return path.slice(0,Math.max(1,path.lastIndexOf('/')));
  const normalized=path.replaceAll('/','\\').replace(/\\+$/,'');
  const separator=normalized.lastIndexOf('\\');
  return separator>2?normalized.slice(0,separator):`${normalized.slice(0,2)}\\`;
}
/** `git check-ref-format --branch` rules, checked without the repository. */
export function validBranch(value:string) {
  if(!value || bytes(value)>200 || value==='HEAD' || value==='@')return false;
  return !(value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.endsWith('.')
    || value.includes('..') || value.includes('//') || value.includes('@{') || control.test(value) || /[ ~^:?*[\\]/.test(value)
    || value.split('/').some(part=>part.startsWith('.') || part.endsWith('.lock')));
}
export function validBase(value:string) {
  return freeText(value,256) && !value.startsWith('-') && !/\s/.test(value);
}
const launchPromptBytes=2000;
/** This is the reviewed CLI launch argument limit, not an editor length limit. */
export const launchPromptTooLarge=(value:string)=>value.trim()!=='' && (value.length>launchPromptBytes || bytes(value)>launchPromptBytes);
/** `multiline` is for a tmux or Zellij launch, whose argv carries line breaks and tabs verbatim; Herdr's `agent start` takes one line. */
export function validPrompt(value:string,multiline=false) {
  return value.trim()==='' || (freeText(multiline?value.replace(/[\n\t]/g,' '):value,launchPromptBytes) && !value.startsWith('-'));
}

/** An earlier session's ID as the agents' resume commands take it: it never starts with `-`, so it cannot read as an option. Mirrors the host's check. */
export const validSessionId=(value:string)=>/^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(value);
/** The agent's own command to continue an earlier session; the same words the launcher runs in a new pane. */
export const resumeCommand=(agent:'claude'|'codex',id:string)=>`${agent==='claude'?'claude --resume':'codex resume'} ${id}`;

/** A branch suggestion from a workspace label that differs from the current HEAD. */
export function branchFromLabel(label:string,head?:string) {
  const slug=label.toLocaleLowerCase().normalize('NFKD').replace(/[^a-z0-9/_-]+/g,'-').replace(/\/+/g,'/')
    .split('/').map(part=>part.replace(/^[-.]+|[-.]+$/g,'').replace(/\.lock$/,'')).filter(Boolean).join('/').slice(0,80).replace(/[-./]+$/,'');
  const branch=validBranch(slug)?slug:'worktree';
  return branch===head?`${branch}-2`:branch;
}
const name=(path:string)=>path.slice(path.lastIndexOf('/')+1);
/** The repository's own convention when every linked worktree shares a parent, else `<repo>-worktrees`. */
export function suggestWorktreePath(repository:{main:string;worktrees:readonly string[]},branch:string,nativeWindows=false) {
  const leaf=branch.replaceAll('/','-');
  const linked=repository.worktrees.filter(path=>path!==repository.main);
  const parents=new Set(linked.map(path=>parentHostDirectory(path,nativeWindows)));
  const main=nativeWindows?repository.main.replaceAll('\\','/'):repository.main;
  const directory=parents.size===1?[...parents][0]:joinHostDirectory(parentHostDirectory(main,nativeWindows),`${name(main)}-worktrees`,nativeWindows);
  return joinHostDirectory(directory,leaf,nativeWindows);
}
/** Herdr agent names are `[a-z][a-z0-9_-]{0,31}` and unique per server. */
/** The identifier a launched terminal exports as `LAZYSH_TERMINAL`: 32 random lowercase hex digits, the form the companion reports as `lazysh:<id>`. */
export const newTerminalId=(random:Uint8Array=crypto.getRandomValues(new Uint8Array(16)))=>Array.from(random,byte=>byte.toString(16).padStart(2,'0')).join('');
export function agentName(kind:string,random:Uint8Array=crypto.getRandomValues(new Uint8Array(4))) {
  return `${kind}-${[...random].map(value=>value.toString(16).padStart(2,'0')).join('')}`;
}
/** The first reported directory of a workspace, in tab order. */
export function workspaceDirectory(tree:HerdrTree,workspace:string) {
  const tabs=tree.tabs.filter(tab=>tab.workspace_id===workspace).sort((a,b)=>a.number-b.number);
  for(const tab of tabs){const pane=tree.panes.find(pane=>pane.tab_id===tab.tab_id && pane.cwd);if(pane?.cwd)return pane.cwd;}
  return undefined;
}
/** The workspace a worktree can start from, with its directory: the focused one, else the first that reported a directory. */
export function worktreeSource(tree:HerdrTree) {
  for(const {workspace_id,label} of [...tree.workspaces].sort((a,b)=>Number(b.focused)-Number(a.focused))) {
    const directory=workspaceDirectory(tree,workspace_id);
    if(directory)return {workspace_id,label,directory};
  }
  return undefined;
}
export function knownDirectories(tree:HerdrTree|undefined,projects:readonly string[]=[],nativeWindows=false) {
  return [...new Set([...(tree?.panes.map(pane=>pane.cwd??'')??[]),...projects].filter(nativeWindows?validWindowsAbsolutePath:validAbsolutePath))];
}
