import {readFileSync} from 'node:fs';

// Lossless row interning of the redacted, real restore captures of Claude Code 2.1.326 and 2.1.354.
const frames=['2.1.326','2.1.354'].flatMap(version=>{
  const prefix=`claude-${version}-rewind-restore-`;
  const data=JSON.parse(readFileSync(`src/test/agentDialogs/${prefix.slice(0,-1)}.json`,'utf8')) as {rows:string[];frames:Record<string,number[]>};
  return Object.entries(data.frames).map(([name,indexes])=>[prefix+name,indexes.map(index=>data.rows[index])] as const);
});
// The dialog registry covers the 2.1.326 frames; 2.1.354 is read by the rewind tests only.
export const rewindRestoreNames=frames.map(([name])=>name).filter(name=>name.startsWith('claude-2.1.326-'));
export function rewindRestoreCapture(name:string):string[]|undefined {
  return frames.find(([candidate])=>candidate===name)?.[1].slice();
}
