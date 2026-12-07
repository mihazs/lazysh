import {expect,test} from 'bun:test';
import {EventEmitter} from 'node:events';
import type {request} from 'node:https';
import {bytes,json} from '../apps/client/published-native-e2e/release';

type Reply={status:number;headers?:Record<string,string>;body?:string;error?:Error};
// A controlled transport: the reader's own logic runs against a scripted reply, never the network.
const transport=(...replies:(Reply|Error)[]):typeof request=>((_url:unknown,_options:unknown,answer:(response:EventEmitter&{statusCode:number;headers:Record<string,string>;destroy():void})=>void)=>{
  const req=Object.assign(new EventEmitter(),{end(){
    queueMicrotask(()=>{
      const reply=replies.shift()!;
      if(reply instanceof Error){req.emit('error',reply);return;}
      const response=Object.assign(new EventEmitter(),{statusCode:reply.status,headers:reply.headers??{},destroy(){}});
      answer(response);
      if(reply.body!==undefined)response.emit('data',Buffer.from(reply.body));
      response.emit('end');
    });
  }});
  return req;
}) as never;
const failure=async(reply:Reply|Error)=>String(await json('releases/latest',transport(reply)).then(()=>'no failure',error=>error.message));
const code=Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com secret-host'),{code:'ENOTFOUND'});

test('a valid public metadata response is parsed',async()=>{
  expect(await json('releases/latest',transport({status:200,body:'{"id":7}'}))).toEqual({id:7});
});

test.each([
  ['a request error names its system code only',code,'network error ENOTFOUND'],
  ['a timeout is its own category',Object.assign(new Error('x'),{name:'TimeoutError'}),'timeout'],
  ['an exhausted primary quota is identified without exposing headers',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'private-reset'},body:'private body'},'HTTP status 403 (GitHub API; primary rate limit exhausted)'],
  ['a retry hint is identified without exposing its value',{status:403,headers:{'retry-after':'private-retry'},body:'private body'},'HTTP status 403 (GitHub API; retry requested)'],
  ['an unclassified 403 remains explicit',{status:403,body:'{"message":"rate limit secret"}'},'HTTP status 403 (GitHub API)'],
  ['a nonzero quota does not claim exhaustion',{status:403,headers:{'x-ratelimit-remaining':'1'},body:'private body'},'HTTP status 403 (GitHub API)'],
  ['a server error names its status',{status:503},'HTTP status 503 (GitHub API)'],
  ['an oversize body is reported as such',{status:200,body:'x'.repeat(262_145)},'response too large'],
  ['a compressed body is reported as such',{status:200,headers:{'content-encoding':'gzip'}},'unsupported content encoding'],
] as const)('%s and leaks no response detail',async(_name,reply,category)=>{
  const message=await failure(reply as Reply|Error);
  expect(message).toBe(`Direct public GitHub evidence request failed: ${category}`);
});

test('a non-JSON body is reported as a decode failure without its content',async()=>{
  expect(await failure({status:200,body:'<html>secret</html>'})).toBe('Direct public GitHub metadata is invalid: response is not JSON');
});

test('a redirected HTTP failure identifies the asset hop without exposing the signed URL',async()=>{
  const response=bytes(new URL('https://api.github.com/repos/mihazs/lazysh/releases/assets/1'),32,true,0,transport(
    {status:302,headers:{location:'https://release-assets.githubusercontent.com/file?token=private'}},
    {status:618,body:'private asset response'},
  ));
  await expect(response).rejects.toThrow(/^Direct public GitHub evidence request failed: HTTP status 618 \(release asset\)$/);
});

test('the hosted token authenticates API lookups only and never a release asset hop',async()=>{
  const seen:Record<string,unknown>[]=[];
  const spy=(...replies:Reply[]):typeof request=>{
    const send=transport(...replies);
    return ((url:URL,options:{headers:Record<string,unknown>},answer:never)=>{seen.push(options.headers);return (send as Function)(url,options,answer);}) as never;
  };
  const before=process.env.LAZYSH_COMPANION_RELEASE_TOKEN;
  process.env.LAZYSH_COMPANION_RELEASE_TOKEN='t0ken';
  try {
    await bytes(new URL('https://api.github.com/repos/mihazs/lazysh/releases/assets/1'),32,true,0,spy(
      {status:302,headers:{location:'https://release-assets.githubusercontent.com/file'}},{status:200,body:'ok'}));
    delete process.env.LAZYSH_COMPANION_RELEASE_TOKEN;
    await json('releases/latest',spy({status:200,body:'{}'}));
  } finally {
    if(before===undefined)delete process.env.LAZYSH_COMPANION_RELEASE_TOKEN;else process.env.LAZYSH_COMPANION_RELEASE_TOKEN=before;
  }
  expect(seen.map(headers=>headers.Authorization)).toEqual(['Bearer t0ken',undefined,undefined]);
});
