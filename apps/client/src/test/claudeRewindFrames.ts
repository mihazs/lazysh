import {readFileSync} from 'node:fs';

// Lossless row interning of the real restore captures of Claude Code: 2.1.326 redacted, 2.1.354 recorded (summary pages by `docs/reference/agent-file-edit-records/rewind.py`).
const read=(file:string)=>{
  const data=JSON.parse(readFileSync(`src/test/agentDialogs/${file}.json`,'utf8')) as {rows:string[];frames:Record<string,number[]>};
  return Object.entries(data.frames).map(([name,rows]):[string,string[]]=>[`${file}-${name}`,rows.map(index=>data.rows[index])]);
};
const redacted=read('claude-2.1.326-rewind-restore');
const frames=new Map<string,string[]>([...redacted,...read('claude-2.1.354-rewind-restore'),...read('claude-2.1.354-rewind-summary')]);
/** The frames in the dialog registry. 2.1.354's are the rewind reader's own: the generic reader takes no part in them. */
export const rewindRestoreNames=redacted.map(([name])=>name);
export function rewindRestoreCapture(name:string):string[]|undefined {
  const frame=frames.get(name);
  return frame&&[...frame];
}
