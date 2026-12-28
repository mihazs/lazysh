import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {appendFile} from 'node:fs/promises';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {createInterface} from 'node:readline';

export const ownedCodexReply = 'Owned Codex first-prompt reply';
export const ownedCodexKey = 'lazysh-owned-provider-key';
const bodyLimit = 2 * 1024 * 1024;

export const promptReceipt = (prompt: string) => ({
  bytes: Buffer.byteLength(prompt),
  sha256: createHash('sha256').update(prompt).digest('hex'),
});

type InputItem = {role?: string; content?: {type?: string; text?: string}[]};
async function readPrompt(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of request) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    bytes += chunk.length;
    if (bytes > bodyLimit) throw new Error('Owned Codex request exceeded its bound');
    chunks.push(chunk);
  }
  // Codex may include earlier user-role entries for environment context.
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    input?: InputItem[];
    text?: {format?: {type?:string;schema?:{required?:string[]}}};
  };
  const lastUser = Array.isArray(body.input) ? body.input.reverse().find(item => item?.role === 'user') : undefined;
  const text = lastUser?.content;
  if (!Array.isArray(text) || text.length !== 1 || text[0]?.type !== 'input_text' || typeof text[0].text !== 'string')
    throw new Error('Owned Codex request did not carry one text prompt');
  const format=body.text?.format;
  // Codex 0.175.0 generates a title in a separate structured request. It is not a user turn.
  const title=format?.type==='json_schema' && format.schema?.required?.length===1 &&
    format.schema.required[0]==='title' && text[0].text.startsWith('Generate a concise, single-line task title') &&
    text[0].text.includes('\n\nUser prompt:\n');
  return {prompt:text[0].text,title};
}

function answer(response: ServerResponse, text = ownedCodexReply) {
  const item = {id:'msg_owned',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};
  const events = [
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response:{id:'resp_owned',object:'response',status:'completed',output:[item],
      usage:{input_tokens:1,output_tokens:1,total_tokens:2,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}}},
  ];
  response.writeHead(200, {'Content-Type':'text/event-stream'});
  response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
}

/** A loopback-only Responses endpoint for the pinned real Codex fixture. Records only lengths and SHA-256, including attempted replay. */
export async function startOwnedCodexProvider(receipt: string) {
  let requests = 0, titles = 0;
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses' || request.headers.authorization !== `Bearer ${ownedCodexKey}`) {
      request.resume();
      response.writeHead(404).end();
      return;
    }
    void readPrompt(request).then(async ({prompt,title}) => {
      if(title) {
        if(++titles===1)answer(response,JSON.stringify({title:'Owned first prompt'}));
        else response.writeHead(409).end();
        return;
      }
      const sequence = ++requests;
      if (sequence <= 2) await appendFile(receipt, JSON.stringify(promptReceipt(prompt)) + '\n', {mode:0o600});
      if (sequence !== 1) response.writeHead(409).end();
      else answer(response);
    }).catch(() => response.writeHead(400).end());
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0,'127.0.0.1',resolve); });
  const {port} = server.address() as {port:number};
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const config = `model = "owned-model"
model_provider = "owned"
[model_providers.owned]
name = "Owned"
base_url = "${baseUrl}"
env_key = "LAZYSH_FIXTURE_KEY"
wire_api = "responses"
`;
  return {baseUrl,config,stop:async () => {
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }};
}

type Hook = {key:string;source:string;command:string;currentHash:string;trustStatus:string};

/** Persists trust for the single reviewed fixture command in its private CODEX_HOME using Codex's normal app-server API. */
export async function trustOwnedCodexHook(binary:string,cwd:string,env:NodeJS.ProcessEnv,command:string) {
  const child = spawn(binary,['app-server','--listen','stdio://'],{cwd,env,stdio:['pipe','pipe','ignore'],timeout:15_000});
  const stopped = once(child,'close');
  // Observe launch errors before doing network or stream work.
  void stopped.catch(()=>undefined);
  const output = createInterface({input:child.stdout});
  const lines = output[Symbol.asyncIterator]();
  let id = 0;
  async function rpc<T>(method:string,params:object):Promise<T> {
    const next = ++id;
    child.stdin.write(JSON.stringify({id:next,method,params})+'\n');
    for (;;) {
      const read = await lines.next();
      if (read.done || read.value.length > 32_768) throw new Error('Owned Codex hook approval reply unavailable');
      const reply = JSON.parse(read.value) as {id?:number;result?:T};
      if (reply.id !== next) continue;
      if (reply.result === undefined) throw new Error(`Owned Codex hook approval failed at ${method}`);
      return reply.result;
    }
  }
  try {
    await rpc('initialize',{clientInfo:{name:'lazysh-owned-fixture',version:'1'},capabilities:{experimentalApi:true}});
    child.stdin.write('{"method":"initialized"}\n');
    const read = () => rpc<{data:{cwd:string;errors:unknown[];hooks:Hook[]}[]}>('hooks/list',{cwds:[cwd]});
    const {data} = await read();
    const entry = data[0], hook = entry?.hooks[0];
    if (data.length !== 1 || entry.cwd !== cwd || entry.errors.length || entry.hooks.length !== 1 ||
      hook.source !== 'user' || hook.command !== command || !hook.key.endsWith(':user_prompt_submit:0:0') ||
      !/^sha256:[0-9a-f]{64}$/.test(hook.currentHash)) throw new Error('Owned Codex hook declaration did not match the fixture command');
    await rpc('config/batchWrite',{edits:[{keyPath:`hooks.state.${JSON.stringify(hook.key)}.trusted_hash`,value:hook.currentHash,mergeStrategy:'upsert'}],reloadUserConfig:true});
    if ((await read()).data[0]?.hooks[0]?.trustStatus !== 'trusted') throw new Error('Owned Codex hook trust is not persisted');
  } finally {
    output.close();
    child.stdin.end();
    child.kill();
    await stopped;
  }
}
