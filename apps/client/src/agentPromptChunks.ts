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
