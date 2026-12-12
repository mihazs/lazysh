import {readFileSync} from 'node:fs';

// Lossless row interning of the four redacted, real 2.1.326 restore captures.
const prefix='claude-2.1.326-rewind-restore-';
const data=JSON.parse(readFileSync('src/test/agentDialogs/claude-2.1.326-rewind-restore.json','utf8')) as {rows:string[];frames:Record<string,number[]>};
export const rewindRestoreNames=Object.keys(data.frames).map(name=>prefix+name);
export function rewindRestoreCapture(name:string):string[]|undefined {
  const frame=name.startsWith(prefix)?data.frames[name.slice(prefix.length)]:undefined;
  return frame?.map(index=>data.rows[index]);
}
