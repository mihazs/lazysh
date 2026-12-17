export const MAX_QUEUED_PROMPTS=20;
/** Only the verified newest conversation window can settle an exact prompt receipt. IDs are in transcript order. */
export type PromptDigests = Readonly<{
  latest: boolean;
  prompts: readonly Readonly<{id:string;sha256:string}>[];
  messageIds: readonly string[];
  queued: readonly string[];
}>;
export const noPromptDigests:PromptDigests={latest:false,prompts:[],messageIds:[],queued:[]};
export const promptSha256=(value:unknown):string|undefined=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value)?value:undefined;
type DigestMessage={id:string;promptSha256?:string};
type DigestText={promptSha256?:string};

export type ReceiptWindow={key:string;messages:DigestMessage[];queued:readonly string[]};
export const receiptMessages=(messages: readonly DigestMessage[]):DigestMessage[]=>messages.map(({id,promptSha256})=>({id,promptSha256}));
export const receiptQueue=(queued: readonly DigestText[]):string[]=>queued.flatMap(entry=>entry.promptSha256?[entry.promptSha256]:[]);
export function latestPromptDigests(window:ReceiptWindow):PromptDigests {
  const messageIds=window.messages.map(message=>message.id);
  if(messageIds.some(id=>!id)||new Set(messageIds).size!==messageIds.length)return noPromptDigests;
  return {latest:true,messageIds,queued:window.queued,prompts:window.messages.flatMap(message=>message.promptSha256?[{id:message.id,sha256:message.promptSha256}]:[])};
}
