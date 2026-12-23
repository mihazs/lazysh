import {expect,spyOn,test} from 'bun:test';
import {appendFile,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters} from 'node:util';
import {nativeBenchmarkInstrumentationCommand} from '../apps/client/bench/androidNativeBench';
import {androidNativeMoshResize,androidNativeProcessRestart,androidNativeSessionAcceptance,classArgument,sessionCases,sessionSelection,validateNativeSessionReport,watchOwnedPtySize} from './support/androidTerminalCore';
import {SshFixture} from './support/sshFixture';

const report=(rows:string[])=>`<?xml version="1.0"?><testsuites><testsuite tests="${rows.length}">${rows.join('')}</testsuite></testsuites>`;
const row=([className,name]:readonly [string,string],body='')=>`<testcase name="${name}" classname="${className}" time="1">${body}</testcase>`;

test('the PTY size receipt survives a whole native session and stays bounded',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'lazysh-pty-receipt-'));
  try {
    const observe=await watchOwnedPtySize({directory} as SshFixture);
    const events=[...Array<string>(16).fill('shell'),...Array.from({length:8},()=>['query','reply']).flat()];
    await appendFile(join(directory,'no-profile.pty-size-events'),events.join('\n')+'\n');
    expect(await observe()).toEqual({events});
    await appendFile(join(directory,'no-profile.pty-size-events'),'shell\n'.repeat(1000));
    expect(await observe()).toEqual({invalid:true});
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('the native session report counts its one case passing exactly once',()=>{
  const [only]=sessionCases;
  expect(()=>validateNativeSessionReport(report([row(only)]))).not.toThrow();
  for(const rows of [[],[row(only),row(only)],[row(only,'<skipped/>')],[row(only,'<failure message="x"/>')],[row(only,'<error message="x"/>')],
    [row([only[0],'otherCase'])],[row(['app.lazysh.client.NativeTerminalCoreTest',only[1]])]])
    expect(()=>validateNativeSessionReport(report(rows))).toThrow('did not pass exactly once');
});

test('the native session asks the runner for its one method, so a skipped sibling in the class never reaches the report',()=>{
  const [[className,name]]=sessionCases;
  expect(classArgument(sessionSelection)).toBe(`-Pandroid.testInstrumentationRunnerArguments.class=${className}#${name}`);
});

test('the shared Android runtime job and the terminal core job leave the native session to the job that builds the feature and runs only it',async()=>{
  const moon=Bun.YAML.parse(await readFile(join(import.meta.dir,'../apps/client/moon.yml'),'utf8')) as {tasks:Record<string,{script:string}>};
  expect(moon.tasks['test-android'].script.match(/notClass=(\S+)/)![1].split(',')).toContain('app.lazysh.client.NativeTerminalSessionTest');
  expect(moon.tasks['test-android'].script.match(/notClass=(\S+)/)![1].split(',')).toContain('app.lazysh.client.NativeHardwareShortcutTest');
  expect(moon.tasks['test-android'].script.match(/notClass=(\S+)/)![1].split(',')).toContain('app.lazysh.client.NativeTerminalFailureTest');
  expect(moon.tasks['test-android'].script.match(/notClass=(\S+)/)![1].split(',')).toContain('app.lazysh.client.NativeAcceptanceTest');
  expect(moon.tasks['test-android'].script.match(/notClass=(\S+)/)![1].split(',')).toContain('app.lazysh.client.NativeScrollFrameTest');
  expect(moon.tasks['test-android'].script.match(/notClass=(\S+)/)![1].split(',')).toContain('app.lazysh.client.NativeProcessRestartTest');
});

test('the packaged benchmark selects only its own AndroidJUnitRunner method and reports before teardown',()=>{
  const command=nativeBenchmarkInstrumentationCommand('emulator-5554','/data/local/tmp/fixture.json',4242,true);
  const selection=command.indexOf('class');
  expect(command.slice(selection-1,selection+2)).toEqual([
    '-e','class','app.lazysh.client.NativeTerminalSessionTest#aNativeSessionDrawsTheShellTakesTypingAndIsDrawnAgainAfterStopAndStart',
  ]);
  const wait=command.indexOf('waitForActivitiesToComplete');
  expect(command.slice(wait-1,wait+2)).toEqual(['-e','waitForActivitiesToComplete','false']);
});

test.skipIf(process.platform!=='linux'||process.env.LAZYSH_TEST_NATIVE_SESSION_SHELL!=='1')('the native session keeps the original owned SSH shell beyond the short fixture lifetime',async()=>{
  const fixtureOnly=new Error('Stop before Android device setup');
  const start=SshFixture.start.bind(SshFixture);
  let fixture:SshFixture|undefined;
  const startSpy=spyOn(SshFixture,'start').mockImplementationOnce(async(...args)=>{
    fixture=await start(...args);
    throw fixtureOnly;
  });
  try {
    await expect(androidNativeSessionAcceptance()).rejects.toBe(fixtureOnly);
    if(!fixture)throw new Error('No SSH fixture opened');
    const client=await fixture.client();
    try {
      const shellPid=async(tag:'before'|'after')=>{
        client.child.stdin!.write(`printf 'LZ_${tag}_%s\\n' "$$"\n`);
        const match=new RegExp(`LZ_${tag}_(\\d+)`);
        const until=performance.now()+5000;
        while(performance.now()<until) {
          const pid=client.stdout.match(match)?.[1];
          if(pid)return pid;
          if(client.child.exitCode!==null)break;
          await Bun.sleep(20);
        }
        throw new Error(`Owned shell did not answer ${tag} the cutoff`);
      };
      const original=await shellPid('before');
      await Promise.race([Bun.sleep(94_000),client.done]);
      expect(await shellPid('after')).toBe(original);
    } finally { await client.stop(); }
  } finally {
    startSpy.mockRestore();
    await fixture?.stop();
  }
},110_000);

// The case needs the x86_64 debug APK built with the native-terminal feature and an explicitly selected emulator or Waydroid guest.
test.skipIf(process.env.LAZYSH_TEST_PTY_SIZE_OBSERVATION!=='1')('the owned SSH shell reports PTY size execution without changing output or exit status',async()=>{
  const fixture=await SshFixture.start();
  try {
    const readPtySize=async()=>{
      const shell=await fixture.client();
      shell.child.stdin!.end("stty rows 19 cols 71\necho pa=$(stty size)\nstty size </dev/null 2>/dev/null || printf 'FAILED\\n'\nexit\n");
      const output=stripVTControlCharacters(await shell.finish('owned SSH PTY size',5000)).replaceAll('\r','').split('\n');
      return output.filter(line=>line==='pa=19 71'||line==='FAILED');
    };
    const baseline=await readPtySize();
    expect(baseline).toEqual(['pa=19 71','FAILED']);
    const observe=await watchOwnedPtySize(fixture);
    expect(await observe()).toEqual({events:[]});
    expect(await readPtySize()).toEqual(baseline);
    expect(await observe()).toEqual({events:['shell','query','reply','query','error']});
  } finally {await fixture.stop();}
},15_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_NATIVE_SESSION!=='1')('actual Android app opens a native session through its real UI, draws the shell on a surface and takes typing',async()=>{
  await androidNativeSessionAcceptance(undefined,process.env.LAZYSH_ANDROID_SOFTWARE_GPU!=='0');
},1_000_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_NATIVE_SESSION!=='1')('actual Android app opens a native session again from what it kept, after its process ended with one open',async()=>{
  await androidNativeProcessRestart(undefined,process.env.LAZYSH_ANDROID_SOFTWARE_GPU!=='0');
},1_800_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_NATIVE_MOSH!=='1')('actual Android native Mosh changes the remote PTY grid and keeps its original shell on rotation',async()=>{
  await androidNativeMoshResize(process.env.LAZYSH_NATIVE_MOSH_SERVER??'/usr/bin/mosh-server');
},1_000_000);
