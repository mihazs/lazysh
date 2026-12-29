import {fileURLToPath} from 'node:url';

/** The shared stand-in agent: the Rust scripted session, the native GUI case and the Android case run this one script. */
// import.meta.url, not import.meta.dir: the Appium (wdio) config loads this file under Node, which has no `dir`.
export const reportingAgentScript=fileURLToPath(new URL('../../apps/client/src-tauri/src/tmux_agent_session_agent.sh',import.meta.url));

/** `report` is a Claude Code-style agent (a transcript file and hook reports); `opencode` keeps its conversation in a SQLite database and reports its status only. */
export type ReportingAgentFlavour='report'|'opencode';
/** Where the stand-in keeps its conversation, under the fixture's HOME (the companion falls back to `$HOME/.local/share/opencode` without an XDG_DATA_HOME). */
export const reportingAgentTranscript=(flavour:ReportingAgentFlavour)=>flavour==='opencode'?'.local/share/opencode/opencode.db':'session.jsonl';
/**
 * How each of the prompts (hold, sent, typed) must reach the pane. OpenCode takes the one the Agent view sends as a single bracketed
 * paste and the others as keys; a Claude-style agent is held to neither form (the text keys of a paste are the same keys).
 */
export const reportingAgentForms=(flavour:ReportingAgentFlavour)=>flavour==='opencode'?[false,true,false]:undefined;

/**
 * One prompt per delivery path, distinct per run; none starts with a word the stand-in treats as a command except `hold`.
 * `attached` is only the draft typed before the Android case picks an image for it (see `reportingAgentUpload`).
 */
export function reportingAgentPrompts(nonce:string) {
  const tag=nonce.slice(0,8);
  return {hold:`hold ${tag}`,sent:`send ${tag}`,typed:`type ${tag}`,attached:`image ${tag}`};
}

/** The one submitted prompt that names an uploaded image after `draft`, and the host path the app uploaded it to. */
export function reportingAgentUpload(log:string,draft:string) {
  const found=lines(log).flatMap(row=>{
    const match=/^SUBMIT ((.*) '(\/tmp\/lazysh-[a-f0-9]+-lazysh-owned-attach-[0-9a-f-]+\.png)' ?)$/.exec(row);
    return match && match[2]===draft ? [{prompt:match[1],path:match[3]}] : [];
  });
  if(found.length!==1)throw new Error(`Owned tmux Agent view attachment prompt was delivered ${found.length} times`);
  return found[0];
}

const codes=(text:string)=>Array.from(text,character=>String(character.codePointAt(0)));
/**
 * The agent's key log (one decimal code per line; a bracketed-paste marker logs only its ESC) holds exactly these prompts, in
 * order: each typed or pasted, then one Enter as CR or LF. Any other key, a repeated delivery or a missing one is a mismatch.
 * `pasted[index]` pins the form of prompt `index` (true: one bracketed paste, false: keys); without it either form passes.
 */
export function reportingAgentKeysAre(keys:readonly string[],prompts:readonly (string|readonly string[])[],pasted?:readonly boolean[]) {
  let at=0;
  for(const [index,prompt] of prompts.entries()) {
    if(typeof prompt!=='string') {
      if(!prompt.every((code,index)=>keys[at+index]===code))return false;
      at+=prompt.length;continue;
    }
    const text=codes(prompt),paste=['27',...text,'27'];
    const form=(pasted?[pasted[index]?paste:text]:[text,paste]).find(candidate=>candidate.every((code,index)=>keys[at+index]===code) && ['13','10'].includes(keys[at+candidate.length]));
    if(!form)return false;
    at+=form.length+1;
  }
  return at===keys.length;
}

const lines=(text:string)=>text.split('\n').filter(Boolean);

export function reportingAgentReceipt(log:string,keys:string,pane:string,prompts:readonly string[],wholeSession=false) {
  const rows=lines(log),keyRows=lines(keys);
  const received=keyRows.map(key=>/^[0-9]{1,3}$/.test(key)?String.fromCharCode(Number(key)):'\ufffd').join('');
  const enters=keyRows.flatMap((key,index)=>key==='13'||key==='10'?[index]:[]);
  let start=0;
  return {ready:rows.includes('READY'),keys:keyRows.length,enters:enters.length,
    prompts:prompts.map((prompt,index)=>{
      // Compare ordered Enter-delimited receiver frames; do not publish codes or fixture text.
      const enter=enters[index],end=enter??keyRows.length;
      const outerEscapes=end-start>=2&&keyRows[start]==='27'&&keyRows[end-1]==='27';
      const frame=keyRows.slice(start+Number(outerEscapes),end-Number(outerEscapes)),expected=codes(prompt);
      start=enter===undefined?keyRows.length:enter+1;
      const length=Math.min(frame.length,expected.length);
      let prefix=0,suffix=0;
      while(prefix<length&&frame[prefix]===expected[prefix])prefix++;
      while(prefix+suffix<length&&frame.at(-1-suffix)===expected.at(-1-suffix))suffix++;
      return {typed:received.includes(prompt),submitted:rows.filter(row=>row===`SUBMIT ${prompt}`).length,
        echoed:pane.split(`> ${prompt}`).length-1,frame:{keys:frame.length,entered:enter!==undefined,outerEscapes,prefix,suffix}};
    }),...(wholeSession?{answer:{
      asked:rows.filter(row=>row==='ASKING').length,
      selected:rows.filter(row=>row==='ANSWER 2').length,
      other:rows.filter(row=>row.startsWith('ANSWER ')&&row!=='ANSWER 2').length,
    }}:{})};
}

/**
 * The stand-in's own records of a run: it logged each prompt once and in order, held the first turn and let the next prompt end
 * it, received no other key, and its pane shows each prompt once. `pane` is the full `capture-pane -p -J` text.
 */
export function reportingAgentDeliveredOnce(log:string,keys:string,pane:string,prompts:readonly string[],pasted?:readonly boolean[]) {
  const rows=lines(log),submitted=rows.filter(row=>row.startsWith('SUBMIT ')).map(row=>row.slice(7));
  const markers=['READY','HOLD','HOLD_ENDED'].map(row=>rows.filter(value=>value===row).length);
  if(JSON.stringify(submitted)!==JSON.stringify(prompts) || markers.some(count=>count!==1)){
    const expected=prompts.map(prompt=>submitted.filter(value=>value===prompt).length);
    const first=submitted.slice(0,6).map(prompt=>prompts.indexOf(prompt)+1); // 0 is any unrecognized submission, never its text.
    throw new Error(`Owned tmux reporting agent did not log the prompts once, in order [total=${submitted.length}; expected=${expected}; first=${first}; ready/hold/ended=${markers}]`);
  }
  if(!reportingAgentKeysAre(lines(keys),prompts,pasted))throw new Error('Owned tmux reporting agent received a key other than its prompts');
  if(prompts.some(prompt=>pane.split(`> ${prompt}`).length!==2))throw new Error('Owned tmux reporting agent pane does not show each prompt once');
}


// The Android whole-session scenario starts from one host-seeded conversation, then uses only the Agent view. After the mode switch (which redraws the
// stand-in's screen), these prompts are independently echoed by the pane. A choice is one digit; approval contributes no key.
export const agentSessionPrompts=['ask layout','permission request','background until next','subagent until next','hold the build','change notes'] as const;
export function reportingAgentSessionDeliveredOnce(log:string,keys:string,pane:string,initial:readonly string[]) {
  const rows=lines(log), [ask,permission,background,subagent,hold,change]=agentSessionPrompts;
  const expected=[...initial,...agentSessionPrompts];
  const submitted=rows.filter(row=>row.startsWith('SUBMIT ')).map(row=>row.slice(7));
  const once=(row:string)=>rows.filter(value=>value===row).length===1;
  if(JSON.stringify(submitted)!==JSON.stringify(expected) || !['READY','MODE accept edits on','ASKING','ANSWER 2','PERMISSION_ASKED','PERMISSION allow','BACKGROUND','BACKGROUND_ENDED','SUBAGENT','SUBAGENT_ENDED','INTERRUPT','CHANGED_NOTES'].every(once)
    || !once('HOLD') || rows.some(row=>row==='PERMISSION deny'))throw new Error('Owned tmux Agent view session event receipt mismatch');
  if(!reportingAgentKeysAre(lines(keys),[...initial,['27'],ask,['50'],permission,background,subagent,hold,['27'],change]))throw new Error('Owned tmux Agent view session received unexpected pane keys');
  if(agentSessionPrompts.some(prompt=>pane.split(`> ${prompt}`).length!==2))throw new Error('Owned tmux Agent view session pane does not show each prompt once');
}
