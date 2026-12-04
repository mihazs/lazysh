import {expect,test} from 'bun:test';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir,tmpdir} from 'node:os';

// Gradle 9.6.1 is the version the Android build pins; skip where this machine has no cached distribution or JDK.
const gradleRoot=join(homedir(),'.gradle/wrapper/dists/gradle-9.6.1-bin');
const gradle=existsSync(gradleRoot)?(await readdir(gradleRoot)).map(d=>join(gradleRoot,d,'gradle-9.6.1/bin/gradle')).find(existsSync):undefined;
const javaHome=process.env.JAVA_HOME;
const runnable=gradle&&javaHome&&existsSync(join(javaHome,'bin/java'));
const propsFile=join(import.meta.dir,'../apps/client/src-tauri/gen/android/gradle.properties');
const throttled=3;

/** Serves one POM and JAR, answering 429 to the first `throttled` requests; returns Gradle's outcome and the request count. */
async function resolve(withRepoProperties:boolean){
  let requests=0;
  const server=Bun.serve({port:0,fetch(req){
    requests++;
    const {pathname}=new URL(req.url);
    if(requests<=throttled)return new Response('Too Many Requests',{status:429,headers:{'retry-after':'1'}});
    if(pathname.endsWith('.pom'))return new Response('<project><modelVersion>4.0.0</modelVersion><groupId>t</groupId><artifactId>a</artifactId><version>1</version></project>');
    if(pathname.endsWith('.jar'))return new Response(new Uint8Array([0x50,0x4b,5,6,...new Array(18).fill(0)]));
    return new Response('',{status:404});
  }});
  const dir=await mkdtemp(join(tmpdir(),'lazysh-gradle-429-'));
  try{
    await mkdir(join(dir,'home'));
    await writeFile(join(dir,'settings.gradle'),'rootProject.name="probe"\n');
    await writeFile(join(dir,'build.gradle'),`repositories{maven{url='http://127.0.0.1:${server.port}/';allowInsecureProtocol=true}}
configurations{probe}
dependencies{probe 't:a:1'}
tasks.register('resolveProbe'){def files=configurations.probe;doLast{println 'RESOLVED '+files.files.size()}}\n`);
    if(withRepoProperties){
      const lines=(await readFile(propsFile,'utf8')).split('\n').filter(l=>l.startsWith('systemProp.org.gradle.internal.repository.'));
      await writeFile(join(dir,'gradle.properties'),lines.join('\n')+'\n');
    }
    const proc=Bun.spawn([gradle!,'--no-daemon','--console=plain','--project-dir',dir,'-g',join(dir,'home'),'resolveProbe'],{env:{...process.env,JAVA_HOME:javaHome!},stdout:'pipe',stderr:'pipe'});
    const [out,err]=await Promise.all([new Response(proc.stdout).text(),new Response(proc.stderr).text()]);
    return {code:await proc.exited,out:out+err,requests};
  }finally{server.stop(true);await rm(dir,{recursive:true,force:true});}
}

test.skipIf(!runnable)('Gradle with the checked-in repository properties rides out a short 429 burst, and defaults do not',async()=>{
  const control=await resolve(false);
  expect(control.code).not.toBe(0);
  expect(control.out).toContain('429');
  expect(control.requests).toBe(throttled);

  const configured=await resolve(true);
  expect(configured.out).toContain('RESOLVED 1');
  expect(configured.code).toBe(0);
  expect(configured.requests).toBeGreaterThan(throttled);
},180_000);
