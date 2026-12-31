/** Bounded UTF-8 wire chunks. The complete draft is never encoded into another aggregate buffer. */
export function* promptChunks(text:string,maximum:number):Generator<string> {
  let chunk='',bytes=0;
  for(const character of text){
    const code=character.codePointAt(0)!;
    const size=code<0x80?1:code<0x800?2:code<0x10000?3:4;
    if(bytes+size>maximum){yield chunk;chunk='';bytes=0;}
    chunk+=character;bytes+=size;
  }
  if(chunk)yield chunk;
}

/** Whether the agent records this draft exactly when it arrives in tmux as one large paste: OpenCode 2.3.2 and Gemini CLI 0.74.1 cut
 * outer whitespace, and Grok Build 1.0.116 rewrites tabs. No other agent has a checked paste. */
export const tmuxStreamText=(agent:string,text:string)=>agent==='claude'||agent==='codex'
  ||(agent==='opencode'||agent==='gemini')&&!!text&&!/^\s|\s$/u.test(text)
  ||agent==='grok-acp'&&!text.includes('\t');

/** The text to stage, so the agent records exactly what was sent and its digest settles the receipt. Claude Code 2.1.354 composes
 * accents, records a tab as four spaces and drops a short prompt's trailing whitespace.
 * shortcut: it also removes zero-width characters; those stay, and such a prompt is left unconfirmed until that is recorded. */
export const recordedPrompt=(agent:string,text:string)=>agent==='claude'&&text.trim()?text.normalize().replaceAll('\t','    ').trimEnd():text;
