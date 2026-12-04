import {createHash} from 'node:crypto';
import {join} from 'node:path';
const rejection=()=>new Error('Owned Gotify acceptance rejected');
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');

/** One official server, with verified HTTPS and a separate loopback HTTP listener. */
export function gotifyServerEnvironment(directory:string,httpsPort:number,clientPort:number,password:string):Record<string,string> {
  if(![httpsPort,clientPort].every(port=>Number.isInteger(port)&&port>=1&&port<=65535)||httpsPort===clientPort)throw rejection();
  return {PATH:process.env.PATH??'',GOMAXPROCS:'2',GOTIFY_CONFIG_FILE:'/dev/null',
    GOTIFY_SERVER_LISTENADDR:'127.0.0.1',GOTIFY_SERVER_PORT:String(clientPort),GOTIFY_SERVER_SSL_ENABLED:'true',GOTIFY_SERVER_SSL_REDIRECTTOHTTPS:'false',
    GOTIFY_SERVER_SSL_LISTENADDR:'127.0.0.1',GOTIFY_SERVER_SSL_PORT:String(httpsPort),GOTIFY_SERVER_SSL_CERTFILE:join(directory,'server.pem'),
    GOTIFY_SERVER_SSL_CERTKEY:join(directory,'server-key.pem'),GOTIFY_DEFAULTUSER_PASS:password};
}
export function gotifyProxyAdmission(env=process.env) {
  if(['HTTP_PROXY','http_proxy','HTTPS_PROXY','https_proxy','ALL_PROXY','all_proxy'].some(name=>!!env[name]))
    throw new Error('Owned Gotify fixture requires a proxy-free child environment');
}
export function gotifyOfficialArtifact(bytes:Buffer,pin:{size:number;sha256:string},signer?:{output:string;sha256:string}) {
  if(bytes.length!==pin.size||digest(bytes)!==pin.sha256)throw rejection();
  if(signer) {
    const values=[...signer.output.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$/gm)].map(match=>match[1]);
    if(values.length!==1||values[0]!==signer.sha256)throw rejection();
  }
}
export async function gotifyJsonRequest(origin:string,path:string,method:string,authorization:string|undefined,body:unknown,ca?:Buffer,extra:Record<string,string>={}) {
  gotifyProxyAdmission();
  const data=body===undefined?undefined:Buffer.from(JSON.stringify(body));
  const headers={'Content-Type':'application/json',...extra,...(authorization?{Authorization:authorization}:{}),...(data?{'Content-Length':String(data.length)}:{})};
  const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),3000);
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  try {
    // Pinned Bun1.3.14 has no verified per-request environment-proxy disable.
    // Admit only the explicitly proxy-free dedicated fixture child.
    const response=await fetch(new URL(path,origin),{method,headers,body:data,redirect:'error',signal:abort.signal,...(ca?{tls:{ca}}:{})});
    if(!response.ok)throw rejection();
    reader=response.body?.getReader();const chunks:Uint8Array[]=[];let size=0;
    if(reader)while(true) {
      const item=await reader.read();if(item.done)break;
      size+=item.value.byteLength;if(size>65536)throw rejection();chunks.push(item.value);
    }
    const text=Buffer.concat(chunks).toString();return text?JSON.parse(text):null;
  }catch{throw rejection();}
  finally {
    clearTimeout(timer);abort.abort();
    try{await reader?.cancel();}catch{/* An already-aborted body may reject cancellation. */}
    reader?.releaseLock();data?.fill(0);
  }
}
