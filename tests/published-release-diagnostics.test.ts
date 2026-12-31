import {expect,test} from 'bun:test';
import {EventEmitter} from 'node:events';
import type {request} from 'node:https';
import {createHash} from 'node:crypto';
import {bytes,json,publishedCompanion,type Clock} from '../apps/client/published-native-e2e/release';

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
// A virtual clock: waits are recorded, never slept.
const virtual=(start=1_000_000):Clock&{waits:number[]}=>{
  let time=start;const waits:number[]=[];
  return {waits,now:()=>time,sleep:async ms=>{waits.push(ms);time+=ms;}};
};
const failure=async(reply:Reply|Error)=>String(await json('releases/latest',transport(reply),virtual()).then(()=>'no failure',error=>error.message));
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

const exhausted=(reset:number):Reply=>({status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(reset)},body:'private body'});

test('an exhausted quota that resets soon is waited out once and then succeeds',async()=>{
  const clock=virtual(1_000_000);
  expect(await json('releases/latest',transport(exhausted(1_010),{status:200,body:'{"id":7}'}),clock)).toEqual({id:7});
  expect(clock.waits).toEqual([10_000]);
});

test('a Retry-After answer is honoured and a persistent one still fails with the fixed message',async()=>{
  const clock=virtual();
  const limited:Reply={status:403,headers:{'retry-after':'2'},body:'private'};
  const error=await json('releases/latest',transport(limited,limited,limited,limited,limited),clock).catch(value=>value);
  expect(error.message).toBe('Direct public GitHub evidence request failed: HTTP status 403 (GitHub API; retry requested)');
  expect(clock.waits).toEqual([2000,2000,2000]);
});

test('a quota that resets beyond the cap fails at once without waiting',async()=>{
  const clock=virtual(1_000_000);
  const error=await json('releases/latest',transport(exhausted(1_000_000/1000+3600)),clock).catch(value=>value);
  expect(error.message).toBe('Direct public GitHub evidence request failed: HTTP status 403 (GitHub API; primary rate limit exhausted)');
  expect(clock.waits).toEqual([]);
});

test('an unclassified 403 and a release asset failure are not retried',async()=>{
  const clock=virtual();
  const send=transport({status:403,body:'secret'});
  await expect(json('releases/latest',send,clock)).rejects.toThrow(/HTTP status 403 \(GitHub API\)$/);
  await expect(bytes(new URL('https://release-assets.githubusercontent.com/file'),32,true,0,transport({status:403,headers:{'retry-after':'1'}}),clock)).rejects.toThrow(/\(release asset\)$/);
  expect(clock.waits).toEqual([]);
});

test('a 429 is retried after a short wait',async()=>{
  const clock=virtual();
  expect(await json('releases/latest',transport({status:429},{status:200,body:'{"id":1}'}),clock)).toEqual({id:1});
  expect(clock.waits).toEqual([5000]);
});

test('a pinned companion is read from its own release after a newer one is published',async()=>{
  const sha='a'.repeat(40),name='lazysh-1.2.3-linux-agent-x64.bin',digest='b'.repeat(64);
  const manifest=JSON.stringify({schema:1,version:'1.2.3',sha,platforms:[{schema:1,target:'linux-agent-x64',version:'1.2.3',sha,signing:'unsigned',files:[{name,bytes:5,sha256:digest}]}]});
  const release=(version:string)=>JSON.stringify({id:1,tag_name:`v${version}`,draft:false,prerelease:false,assets:[
    {id:2,name:'release.json',size:manifest.length,digest:`sha256:${createHash('sha256').update(manifest).digest('hex')}`},
    {id:3,name,size:5,digest:`sha256:${digest}`}]});
  const replies:Record<string,string>={'releases/latest':release('1.2.4'),'releases/tags/v1.2.3':release('1.2.3'),'releases/assets/2':manifest,
    'git/ref/tags/v1.2.3':JSON.stringify({ref:'refs/tags/v1.2.3',object:{type:'commit',sha}})};
  const send=((url:URL,options:never,answer:never)=>(transport({status:200,body:replies[url.pathname.replace('/repos/mihazs/lazysh/','')]??''}) as Function)(url,options,answer)) as never;
  expect(await publishedCompanion('1.2.3',send)).toEqual({releaseId:1,version:'1.2.3',source:sha,assetId:3,name,bytes:5,sha256:digest});
});
