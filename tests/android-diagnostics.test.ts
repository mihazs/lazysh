import { afterEach, expect, test } from 'bun:test';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {OwnedProcess} from './support/ownedProcess';
import {commandLine,moonScript,moonTask,plannedTargets} from './support/moon';
import {interpolate} from './support/workflowGraph';
import {quarantine,shard,tiers} from '../apps/client/mobile-e2e/support/ci';

const temporary: string[] = [];
const workflow = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/checks.yml', import.meta.url)).text()) as {
  jobs: Record<string, { needs?:string|string[]; 'runs-on'?: string; 'timeout-minutes'?: number; env?: Record<string,string>; steps: { uses?:string; name?: string; 'timeout-minutes'?: number; env?: Record<string,string>; if?: string; run?: string; with?: { name?:string; path?:string; script?: string; 'env-vars'?: string; 'disk-size'?: string } }[] }>;
};
const decoded = workflow.jobs['native-android-runtime'].steps.find(step => step.name === 'Run native Android instrumentation')!.with!.script!;
// Match emulator-runner v2's parseScript: each retained line is a separate sh -c.
function emulatorCommands(script:string) {return script.trim().split(/\r\n|\n|\r/).map(line=>line.trim()).filter(line=>!line.startsWith('#') && line.length>0);}
const commands=emulatorCommands(decoded);

afterEach(async () => {
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true });
});

test('Google ntfy reclaims only unused host toolchains before APK and system-image provisioning',()=>{
  const name='Reclaim unused host toolchains for Google ntfy';
  const job=workflow.jobs['native-android-ntfy'],steps=job.steps;
  const cleanup=steps.findIndex(step=>step.name===name);
  expect(cleanup).toBeGreaterThanOrEqual(0);
  expect(job['runs-on']).toBe('ubuntu-24.04');
  expect(steps[cleanup].if).toBe("matrix.push-variant == 'google'");
  expect(emulatorCommands(steps[cleanup].run!)).toEqual([
    'df -h /','sudo rm -rf -- /usr/share/dotnet /usr/local/.ghcup','df -h /',
  ]);
  const build=steps.findIndex(step=>step.name==='Build current Google APK for Firebase-free push acceptance');
  expect(cleanup).toBe(build-1);
  expect(steps.findIndex(step=>step.name==='Real ntfy encrypted native enrollment')).toBeGreaterThan(build);
  for(const [key,other] of Object.entries(workflow.jobs))
    if(key!=='native-android-ntfy')expect(other.steps?.some(step=>step.name===name)??false).toBe(false);
});

test.skipIf(process.platform!=='linux').each([['google',0],['fdroid',0],['google',23],['fdroid',23]] as const)('ntfy %s dispatch executes complete runner lines and preserves enrollment argv/environment with exit %i',async (variant,exit)=>{
  const job=workflow.jobs['native-android-ntfy'];
  const step=job.steps.find(step=>step.name==='Real ntfy encrypted native enrollment')!;
  expect(step.uses).toBe('mihazs/lazysh-android-emulator-runner@a051ec19c021263a3d6deb3683510feee0e372a3');
  expect(step.with?.['disk-size']).toBe('4G');
  expect(job['timeout-minutes']).toBe(35);
  expect(job.env).toEqual({ANDROID_SERIAL:'emulator-5580'});
  const lines=emulatorCommands(step.with!.script!.replaceAll('${{ matrix.push-variant }}',variant));
  const directory=await mkdtemp(join(tmpdir(),'lazysh-ntfy-dispatch-'));temporary.push(directory);
  const bin=join(directory,'bin'),receipt=join(directory,'invocation');await mkdir(bin);
  await writeFile(join(bin,'bun'),"#!/bin/sh\nprintf '%s\\n' \"$LAZYSH_ANDROID_QR_EMULATOR_PID_FILE\" \"$LAZYSH_NTFY_ANDROID_VARIANT\" \"$@\" >> \"$INVOCATION\"\nexit \"$NATIVE_EXIT\"\n",{mode:0o700});
  const runnerTemp=join(directory,'owned temporary directory');
  for(const line of lines){
    const child=new OwnedProcess('/bin/sh',['-c',line],directory,{PATH:bin,RUNNER_TEMP:runnerTemp,INVOCATION:receipt,NATIVE_EXIT:String(exit)});
    const result=child.finish('decoded ntfy enrollment dispatch',5000);
    if(exit===0)await result;else await expect(result).rejects.toThrow('Owned fixture failed: decoded ntfy enrollment dispatch; exit=23');
    expect(child.stdout).toBe('');expect(child.stderr).toBe('');
  }
  expect(lines).toHaveLength(1);
  expect((await readFile(receipt,'utf8')).split('\n')).toEqual([
    join(runnerTemp,'lazysh-ntfy-emulator.pid'),'',
    'run',variant==='google'?'test:android-ntfy:google':'test:android-ntfy','',
  ]);
});

test('the Google ntfy task runs the Google APK built before it instead of rebuilding the FOSS one',async()=>{
  const scripts=(await Bun.file(new URL('../package.json',import.meta.url)).json()).scripts as Record<string,string>;
  const target=/^moon run (\S+)$/.exec(scripts['test:android-ntfy:google'])![1];
  const google=await moonTask(target),fdroid=await moonTask('client:test-android-ntfy');
  // Both builds write app-universal-debug.apk, so a FOSS build ahead of the Google task would replace the APK under test.
  expect(await plannedTargets(target)).toEqual([target]);
  expect(await plannedTargets(fdroid.target)).toEqual(['client:build-android-fdroid-emulator',fdroid.target]);
  expect(google.env).toEqual({LAZYSH_NTFY_ANDROID_VARIANT:'google'});
  expect(commandLine(google)).toBe(commandLine(fdroid));
});

test('native fixture namespaces are admitted without privilege changes before Linux tests or Android boot', () => {
  expect(workflow.jobs['native-linux']['runs-on']).toBe('ubuntu-22.04');
  expect(workflow.jobs['native-android-runtime']['runs-on']).toBe(workflow.jobs['native-linux']['runs-on']);
  const linux = workflow.jobs['native-linux'].steps;
  const admission = linux.findIndex(step => step.name === 'Verify native GUI namespace prerequisites');
  expect(linux[admission].env?.LAZYSH_NATIVE_NAMESPACE_NETWORK).toBe('private');
  expect(linux[admission].run).toContain('namespace_command=(bwrap --unshare-user --unshare-net --dev-bind / / -- bwrap --unshare-user --unshare-net)');
  expect(linux[admission].run).toContain('"${namespace_command[@]}" --unshare-pid --dev-bind / / --proc /proc');
  expect(linux[admission].run).toContain('--ro-bind /etc/group /etc/group');
  expect(linux[admission].run).toContain('test "$(id -u)" -ne 0');
  const owner = linux.findIndex(step => step.run?.includes('LAZYSH_TEST_SSH_USER_NAMESPACE=1'));
  expect(owner).toBeGreaterThan(admission);
  expect(linux[owner].run).toContain("bun test tests/android-ssh-host.test.ts --test-name-pattern 'owned namespaced SSH'");
  const android=workflow.jobs['native-android-runtime'].steps;
  const dependencies=android.findIndex(step=>step.name==='Install native Mosh fixture dependencies');
  const namespace=android.findIndex(step=>step.name===linux[admission].name);
  const emulator=android.findIndex(step=>step.name==='Run native Android instrumentation');
  expect(android[dependencies].run).toContain('mosh bubblewrap');
  expect(namespace).toBeGreaterThan(dependencies);
  expect(emulator).toBeGreaterThan(namespace);
  expect(android[namespace].env?.LAZYSH_NATIVE_NAMESPACE_NETWORK).toBe('shared');
  expect(android[namespace].run).toBe(linux[admission].run);
  expect(decoded).toContain('test:android-ssh');
});

test('independent Android auxiliary owners have their own finite native job and unchanged prerequisites',()=>{
  const guarded=workflow.jobs['native-android-runtime'],auxiliary=workflow.jobs['native-android-auxiliary'];
  expect(auxiliary).toBeDefined();
  expect(auxiliary['timeout-minutes']).toBe(55);
  expect(auxiliary['runs-on']).toBe('ubuntu-24.04');
  // Only the documentation-only gate precedes it; no client or Herdr build prerequisite.
  expect(auxiliary.needs).toBe('changes');
  expect(auxiliary.env).toEqual({ANDROID_SERIAL:'emulator-5580',LAZYSH_ANDROID_RUNTIME_OWNER:'auxiliary',LAZYSH_ANDROID_RUNTIME_ARTIFACT:'lazysh-android-auxiliary-results',VITE_LAZYSH_QR_CAMERA_TRACE:'1'});
  // The lock-screen owner reuses these steps on its own emulator.
  const biometric=workflow.jobs['native-android-biometric'];
  expect(biometric.steps).toBe(auxiliary.steps);
  expect(biometric.env).toEqual({ANDROID_SERIAL:'emulator-5580',LAZYSH_ANDROID_RUNTIME_OWNER:'biometric',LAZYSH_ANDROID_RUNTIME_ARTIFACT:'lazysh-android-biometric-results'});
  for(const name of ['Grant this runner access to KVM','Run native Android instrumentation'])
    expect(auxiliary.steps.find(step=>step.name===name)).toEqual(guarded.steps.find(step=>step.name===name));
  expect(auxiliary.steps.some(step=>step.name==='Install native Mosh fixture dependencies'||step.name==='Verify native GUI namespace prerequisites'||step.name==='Build the pinned official Mosh fixture outside the checkout'||step.name==='Build real companion and receiver for owned Android cases'||step.uses==='actions/download-artifact@v4')).toBe(false);
  const outputs=[guarded,auxiliary,workflow.jobs['native-android-herdr-navigation'],workflow.jobs['native-android-mosh'],biometric].map(job=>{const output=job.steps.find(step=>step.uses==='actions/upload-artifact@v4')!.with!;return {...output,name:job.env?.LAZYSH_ANDROID_RUNTIME_ARTIFACT??output.name};});
  expect(new Set(outputs.map(output=>output.name)).size).toBe(5);
  expect(outputs[1].name).toBe('lazysh-android-auxiliary-results');
  expect(outputs[1].path).toBe(outputs[0].path);
});

test('standalone native Mosh has its own bounded emulator owner without a client or Herdr prerequisite',()=>{
  const mosh=workflow.jobs['native-android-mosh'],guarded=workflow.jobs['native-android-runtime'];
  expect(mosh.needs).toBe('changes');
  expect(guarded.needs).toEqual(['changes','herdr-native']);
  expect(guarded.env?.GUARDED_HERDR_SHA256).toBe('${{ needs.herdr-native.outputs.guarded-sha256 }}');
  expect(mosh['timeout-minutes']).toBe(30);
  expect(mosh['runs-on']).toBe(guarded['runs-on']);
  expect(mosh.env).toEqual({ANDROID_SERIAL:'emulator-5580',LAZYSH_ANDROID_RUNTIME_OWNER:'mosh',LAZYSH_ANDROID_RUNTIME_ARTIFACT:'lazysh-android-mosh-results'});
  expect(mosh.steps).toBe(guarded.steps);
  for(const name of ['Verify native GUI namespace prerequisites','Build the pinned official Mosh fixture outside the checkout','Fingerprint Android native build tools','Grant this runner access to KVM','Run native Android instrumentation'])
    expect(mosh.steps.find(step=>step.name===name)).toEqual(guarded.steps.find(step=>step.name===name));
  for(const step of mosh.steps.filter(step=>step.name==='Verify same-run guarded Herdr'||step.uses==='actions/download-artifact@v4'))
    expect(step.if).toBe("env.LAZYSH_ANDROID_RUNTIME_OWNER == 'guarded'");
  expect(mosh.steps.find(step=>step.name==='Build real companion and receiver for owned Android cases')!.if).toBe("env.LAZYSH_ANDROID_RUNTIME_OWNER != 'mosh' && env.LAZYSH_ANDROID_RUNTIME_OWNER != 'tmux' && env.LAZYSH_ANDROID_RUNTIME_OWNER != 'rmux' && env.LAZYSH_ANDROID_RUNTIME_OWNER != 'ssh-parity'");
  expect(mosh.steps.find(step=>step.uses==='actions/upload-artifact@v4')!.with!.name).toBe('${{ env.LAZYSH_ANDROID_RUNTIME_ARTIFACT }}');
});

test('the Appium jobs select tiers, shard and quarantine the suite accepts, build the APK before the emulator and always upload reports',()=>{
  const gating=workflow.jobs['native-android-appium'],quarantined=workflow.jobs['native-android-appium-quarantine'],runtime=workflow.jobs['native-android-runtime'];
  expect(gating.needs).toEqual(['changes','herdr-native']);
  expect(gating['timeout-minutes']).toBeLessThan(runtime['timeout-minutes']!);
  expect(quarantined.steps).toBe(gating.steps);
  expect((quarantined as {'continue-on-error'?:boolean})['continue-on-error']).toBe(true);
  const matrix=(gating as unknown as {strategy:{matrix:{shard:string[]}}}).strategy.matrix.shard;
  const envFor=(job:typeof gating,event:string,shardValue='')=>Object.fromEntries(Object.entries(job.env!).map(([key,value])=>
    [key,String(interpolate(value,{github:{event_name:event,workspace:'/work'},matrix:{shard:shardValue}}))]));
  for(const value of matrix) {
    const request=envFor(gating,'pull_request',value),main=envFor(gating,'push',value);
    expect(tiers(request.LAZYSH_E2E_TIERS)).toEqual(['smoke','regression']);
    expect(tiers(main.LAZYSH_E2E_TIERS)).toEqual(['smoke','regression','journeys']);
    expect(shard(request.LAZYSH_E2E_SHARD)).toEqual({current:Number(value.split('/')[0]),total:Number(value.split('/')[1])});
    expect(quarantine(request.LAZYSH_E2E_FLAKY)).toBe('exclude');
  }
  const nightly=envFor(quarantined,'schedule');
  expect(quarantine(nightly.LAZYSH_E2E_FLAKY)).toBe('only');
  expect(tiers(nightly.LAZYSH_E2E_TIERS)).toEqual(['smoke','regression','journeys']);
  expect(nightly.LAZYSH_E2E_APK).toBe('/work/apps/client/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk');
  const names=gating.steps.map(step=>step.name??step.uses??'');
  const build=names.indexOf('Build the x86_64 debug APK'),emulator=gating.steps.findIndex(step=>step.uses?.startsWith('mihazs/lazysh-android-emulator-runner@')),upload=gating.steps.findIndex(step=>step.uses==='actions/upload-artifact@v4');
  expect(build).toBeGreaterThan(-1);expect(emulator).toBeGreaterThan(build);expect(upload).toBeGreaterThan(emulator);
  expect(gating.steps[upload].if).toBe('always()');
  expect(gating.steps[upload].with!.path).toContain('apps/client/mobile-e2e/reports/');
});

test.skipIf(process.platform!=='linux')('decoded Android toolchain fingerprint separates host glibc and architecture for every cache caller',async()=>{
  const name='Fingerprint Android native build tools';
  const script=workflow.jobs['native-android'].steps.find(step=>step.name===name)!.run!;
  for(const job of ['native-android','native-android-runtime','native-android-mosh','native-android-herdr-navigation','native-android-appium','native-android-auxiliary','native-android-biometric','native-android-ntfy']) {
    const steps=workflow.jobs[job].steps;
    const fingerprint=steps.findIndex(step=>step.name===name);
    const cache=steps.findIndex(step=>step.with?.['env-vars']==='LAZYSH_ANDROID_TOOLCHAIN');
    expect(fingerprint).toBeGreaterThanOrEqual(0);
    expect(cache).toBeGreaterThan(fingerprint);
    expect(steps[fingerprint].run).toBe(script);
  }
  const directory=await mkdtemp(join(tmpdir(),'lazysh-android-host-abi-'));temporary.push(directory);
  const bin=join(directory,'bin'),ndk=join(directory,'ndk'),environmentFile=join(directory,'environment');
  for(const [path,body] of [
    [join(bin,'cmake'),'test "$1" = --version || exit 9; printf "same cmake\\n"'],
    [join(ndk,'toolchains/llvm/prebuilt/linux-x86_64/bin/clang'),'test "$1" = --version || exit 9; printf "same clang\\n"'],
    [join(bin,'getconf'),'test "$1" = GNU_LIBC_VERSION || exit 9; printf "%s\\n" "$LAZYSH_TEST_HOST_GLIBC"'],
    [join(bin,'uname'),'test "$1" = -m || exit 9; printf "%s\\n" "$LAZYSH_TEST_HOST_ARCH"'],
  ]) {
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,'#!/bin/sh\n'+body+'\n',{mode:0o700});
  }
  const fingerprint=async(glibc:string,architecture:string)=>{
    await rm(environmentFile,{force:true});
    const child=new OwnedProcess('/bin/bash',['-e','-o','pipefail','-c',script],directory,
      {...process.env,PATH:bin+':'+process.env.PATH,NDK_HOME:ndk,GITHUB_ENV:environmentFile,
        LAZYSH_TEST_HOST_GLIBC:glibc,LAZYSH_TEST_HOST_ARCH:architecture});
    await child.finish('decoded Android toolchain fingerprint',5000);
    const match=/^LAZYSH_ANDROID_TOOLCHAIN=([a-f0-9]{64})\n$/.exec(await readFile(environmentFile,'utf8'));
    expect(match!==null).toBe(true);
    return match![1];
  };
  const baseline=await fingerprint('glibc 2.35','x86_64');
  expect(await fingerprint('glibc 2.39','x86_64')).not.toBe(baseline);
  expect(await fingerprint('glibc 2.35','aarch64')).not.toBe(baseline);
  expect(await fingerprint('glibc 2.35','x86_64')).toBe(baseline);
});

test.skipIf(process.platform!=='linux').each([undefined,'private-secret-mode'])('decoded namespace prerequisite rejects invalid mode %s without leaking its value',async mode=>{
  const script=workflow.jobs['native-android-runtime'].steps.find(step=>step.name==='Verify native GUI namespace prerequisites')!.run!;
  const environment={...process.env};
  if(mode===undefined)delete environment.LAZYSH_NATIVE_NAMESPACE_NETWORK;
  else environment.LAZYSH_NATIVE_NAMESPACE_NETWORK=mode;
  const child=new OwnedProcess('/bin/bash',['-e','-o','pipefail','-c',script],undefined,environment);
  await expect(child.finish('invalid namespace mode',5000)).rejects.toThrow('Owned fixture failed: invalid namespace mode; exit=1');
  expect(child.stderr.trim()).toBe('Unsupported native fixture namespace mode');
  expect(child.stdout).toBe('');
});

test('packaged companion UI acceptance has an explicit owned Android invocation',async()=>{
  expect(workflow.jobs['native-android-runtime'].env?.LAZYSH_ANDROID_UI_COMPANION).toBe('1');
  expect(decoded).toContain('test:android-ssh');
  expect(commandLine(await moonTask('client:test-android'))).toContain('NativeWorkspaceTest#ownedCompanionInstallsThroughRealUi');
  const gradle=await Bun.file(new URL('../apps/client/src-tauri/gen/android/app/build.gradle.kts',import.meta.url)).text();
  expect(gradle).toContain('lazyshCompanionAcceptance');
  expect(gradle).toContain('outputs/androidTest-results/companion-ui');
});

test('Android and Linux share the guarded official Mosh producer before emulator boot',async()=>{
  const name='Build the pinned official Mosh fixture outside the checkout';
  const producer=workflow.jobs['native-linux'].steps.find(step=>step.name===name)!;
  const android=workflow.jobs['native-android-runtime'].steps;
  const build=android.findIndex(step=>step.name===name);
  expect(android[build]).toEqual(producer);
  expect(build).toBeGreaterThan(android.findIndex(step=>step.name==='Verify native GUI namespace prerequisites'));
  expect(android.findIndex(step=>step.name==='Run native Android instrumentation')).toBeGreaterThan(build);
  expect(producer['timeout-minutes']).toBe(10);
  expect(workflow.jobs['native-android-runtime']['timeout-minutes']).toBe(75);
  expect(producer.run).toContain("--proto '=https' --tlsv1.2 --connect-timeout 20 --max-time 120 --max-filesize 2097152");
  expect(producer.run).toContain('872e4b134e5df29c8933dff12350785054d2fd2839b5ae6b5587b14db1465ddd');
  expect(producer.run).toContain('sha256sum --check --strict');
  expect(producer.run).toContain("= 'mosh-server (mosh 1.4.0) [build mosh 1.4.0]'");
  expect(producer.run).toContain('LAZYSH_NATIVE_MOSH_SERVER=$mosh_root/install/bin/mosh-server');
  expect(producer.run).toContain('echo "$mosh_root/install/bin" >> "$GITHUB_PATH"');
  expect(android.find(step=>step.name==='Install native Mosh fixture dependencies')!.run).toContain('libncurses-dev');
  expect((await moonTask('client:test-native-gui')).options).toMatchObject({cache:false,os:['linux']});
});

// moon forwards the whole process environment, so there is no allow-list to keep in sync. The one
// subtlety is that a task env constant loses to a conflicting process value unless envOverride is set.
test('actual moon forwards admitted native fixture environment and applies task constants with envOverride',async()=>{
  const real=await moonTask('client:test-android-ssh');
  expect(real.options.envOverride).toBe(true);
  expect(real.env).toMatchObject({LAZYSH_ANDROID_UI_SSH:'1',LAZYSH_ANDROID_UI_DPAD:'1'});
  const directory=await mkdtemp(join(tmpdir(),'lazysh-android-moon-'));temporary.push(directory);
  await mkdir(join(directory,'.moon'));await mkdir(join(directory,'probe'));
  await writeFile(join(directory,'.moon/workspace.yml'),JSON.stringify({projects:{probe:'probe'}}));
  const probe={env:real.env};
  await writeFile(join(directory,'probe/moon.yml'),JSON.stringify({tasks:{
    override:{...probe,command:'bun env-probe.ts override',options:{cache:false,envOverride:true}},plain:{...probe,command:'bun env-probe.ts plain',options:{cache:false}}}}));
  const keys=['LAZYSH_TEST_AGENT_BIN','LAZYSH_ANDROID_UI_COMPANION','LAZYSH_NATIVE_MOSH_SERVER','GITHUB_ACTIONS','RUNNER_ENVIRONMENT','LAZYSH_NATIVE_GUI_SECRET_SERVICE'];
  const values=['/owned/current-source/lazysh-agent','1','/owned/pinned/mosh-server','true','github-hosted','/owned/pinned/gnome-keyring-daemon'];
  await writeFile(join(directory,'probe/env-probe.ts'),`await Bun.write('observed-'+process.argv[2]+'.json',JSON.stringify({values:${JSON.stringify(keys)}.map(key=>process.env[key]??null),flag:process.env.LAZYSH_ANDROID_UI_SSH??null}));`);
  const git=Bun.spawnSync(['git','init','-q'],{cwd:directory});expect(git.exitCode).toBe(0);
  for(const name of ['override','plain']) {
    const child=new OwnedProcess(process.execPath,[moonScript,'run',`probe:${name}`],directory,
      {PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',MOON_TELEMETRY:'false',...Object.fromEntries(keys.map((key,index)=>[key,values[index]])),LAZYSH_ANDROID_UI_SSH:'conflicting-process-value'});
    await child.finish('actual moon task environment',20_000);
    expect(JSON.parse(await readFile(join(directory,`probe/observed-${name}.json`),'utf8'))).toEqual({values,flag:name==='override'?'1':'conflicting-process-value'});
  }
},40_000);

test.each([
  { owner:'mosh', mosh:0, instrumentation:23, qr:29, fdroid:41, sdk:31, diagnosticFailure:false, overflow:false },
  { owner:'mosh', mosh:37, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'guarded', mosh:0, instrumentation:0, qr:29, fdroid:41, sdk:31, diagnosticFailure:false, overflow:false },
  { mosh:37, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:true },
  { mosh:37, instrumentation:23, qr:0, fdroid:41, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'auxiliary', mosh:37, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'auxiliary', mosh:0, instrumentation:0, qr:29, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'auxiliary', mosh:0, instrumentation:0, qr:0, fdroid:41, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'auxiliary', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:31, diagnosticFailure:true, overflow:false },
  { owner:'auxiliary', mosh:0, instrumentation:0, qr:0, voice:53, fdroid:0, sdk:31, diagnosticFailure:true, overflow:false },
  { owner:'auxiliary', mosh:0, instrumentation:0, qr:29, fdroid:41, sdk:31, diagnosticFailure:false, overflow:true },
  { owner:'herdr-navigation', nativeHerdr:true, mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'herdr-navigation', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'herdr-navigation', mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'tmux', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'rmux', mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'tmux', mosh:37, instrumentation:23, qr:29, fdroid:41, sdk:31, diagnosticFailure:true, overflow:false },
  { owner:'tmux', nativeTmux:true, mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'zellij', nativeZellij:true, mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'zellij', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'zellij', mosh:37, instrumentation:23, qr:29, fdroid:41, sdk:31, diagnosticFailure:true, overflow:false },
  { owner:'ssh-parity', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'ssh-parity', mosh:37, instrumentation:23, qr:29, fdroid:41, sdk:31, diagnosticFailure:true, overflow:false },
  { owner:'appium', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false },
  { owner:'appium', mosh:37, instrumentation:23, qr:29, fdroid:41, sdk:31, diagnosticFailure:true, overflow:false },
  { owner:'unknown', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'', mosh:0, instrumentation:0, qr:0, fdroid:0, sdk:0, diagnosticFailure:true, overflow:false },
  { owner:'tmux', mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false, adbServerLog:false },
  // A run still going after the watchdog's delay is captured while it runs, once, and the watchdog is gone when the run ends.
  { mosh:0, instrumentation:23, qr:0, fdroid:0, sdk:0, diagnosticFailure:false, overflow:false, watchdog:true },
])('emulator script preserves exits and reaps collector: %j', async ({ owner = 'guarded', mosh, instrumentation, qr, voice = 0, fdroid, sdk, diagnosticFailure, overflow, adbServerLog = true, watchdog = false, nativeTmux = false, nativeZellij = false, nativeHerdr = false }) => {
  expect(commands).toHaveLength(1);
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-android-diagnostics-'));
  temporary.push(directory);
  const bin = join(directory, 'bin');
  await mkdir(bin);
  const marker = join(directory, 'collector.pid');
  const invocations = join(directory, 'invocations.txt');
  const fakeBun = join(bin, 'bun');
  const fakeAdb = join(bin, 'adb');
  const fakeCargo = join(bin, 'cargo');
  // The server's log outgrows the 1 MiB cap, so only its tail (the last transport event) can be retained.
  const lastServerEvent = '10-24 23:56:30.414 381553 381561 I adb     : transport.cpp:1222 emulator-5580: connection terminated: read failed\n';
  if (adbServerLog) await writeFile(join(directory, `adb.${process.getuid!()}.log`), `--- adb starting (pid 381553) ---\nOLDEST-SERVER-LINE\n${'10-24 23:39:16.686 381553 381553 I adb     : main.cpp:65 padding\n'.repeat(20_000)}${lastServerEvent}`);
  const sdkSerial = join(directory, 'sdk-serial.txt');
  const sdkArguments = join(directory, 'sdk-arguments.bin');
  const qrPidFile = join(directory, 'qr-pid-file.txt');
  await writeFile(fakeBun, `#!/bin/bash
for ((attempt=0; attempt<100; attempt++)); do
  test -f "$COLLECTOR_PID" && break
  sleep 0.01
done
test -f "$COLLECTOR_PID" || exit 88
printf '%s\\n' "$*" >> "$INVOCATIONS"
if [[ "$2" == test:android-mosh ]]; then exit "$MOSH_EXIT"; fi
if [[ "$2" == test:android-fdroid ]]; then exit "$FDROID_EXIT"; fi
if [[ "$2" == test:android-qr ]]; then
  printf '%s\\n' "$LAZYSH_ANDROID_QR_EMULATOR_PID_FILE" > "$QR_PID_FILE"
  exit "$QR_EXIT"
fi
if [[ "$2" == test:android-voice ]]; then exit "$VOICE_EXIT"; fi
if [[ -n "$INSTRUMENTATION_DELAY" ]]; then sleep "$INSTRUMENTATION_DELAY"; fi
exit "$INSTRUMENTATION_EXIT"
`);
  const lifecycleEvents = [
    ...Array.from({ length: 30 }, (_, i) => `I/am_proc_bound(  700): [0,${1000 + i},app.lazysh.client]`),
    'I/am_proc_start(  700): [0,4242,10234,app.lazysh.client,activity,private-component]',
    'I/am_proc_bound(  700): [0,4242,app.lazysh.client]',
    'I/am_proc_died(  700): [0,4242,app.lazysh.client,0,2]',
    'I/am_process_start_timeout(  700): [0,4243,10234,app.lazysh.client]',
    'I/am_proc_bound(  700): [0,5999,app.lazysh.client:other]',
    'I/am_proc_start(  700): [0,5998,10234,other.package,activity,app.lazysh.client]',
    'I/am_proc_bound(  700): [0,invalid,app.lazysh.client]',
  ];
  await writeFile(fakeAdb, `#!/bin/bash
if [[ "$*" == '-s emulator-5580 logcat -b events -d -v brief am_proc_start:I am_proc_bound:I am_process_start_timeout:I am_proc_died:I *:S' ]]; then
  if [[ "$DIAGNOSTIC_FAILURE" == 1 ]]; then exit 79; fi
  printf '%s\\n' ${lifecycleEvents.map(event => `'${event}'`).join(' ')}
  exit 0
fi
if [[ "$*" == 'logcat -b events -d -s am_anr' ]]; then exit 0; fi
if [[ "$*" == 'shell pidof com.android.systemui' ]]; then printf '4242\\n'; exit 0; fi
if [[ "$1" == logcat ]]; then
  printf '%s\\n' "$$" > "$COLLECTOR_PID"
  printf 'ActivityManager: bounded fixture collector\\n'
  exec sleep 1800
fi
if [[ "$DIAGNOSTIC_FAILURE" == 1 ]]; then exit 79; fi
if [[ "$DIAGNOSTIC_OVERFLOW" == 1 && "$*" == *lastanr-traces ]]; then exec yes native-frame; fi
if [[ "$1" == exec-out ]]; then printf '<hierarchy rotation="0"></hierarchy>'; exit 0; fi
printf 'native diagnostic fixture\\n'
`);
  await writeFile(fakeCargo, `#!/bin/bash
printf 'cargo %s\\n' "$*" >> "$INVOCATIONS"
printf '%s\\n' "$LAZYSH_TEST_ANDROID_SERIAL" > "$SDK_SERIAL"
printf '%s\\0' "$@" > "$SDK_ARGUMENTS"
exit "$SDK_EXIT"
`);
  await Promise.all([fakeBun, fakeAdb, fakeCargo].map(path => chmod(path, 0o755)));
  await mkdir(join(directory, '.github/scripts'), { recursive: true });
  for (const name of ['android-await-systemui.sh', 'android-dismiss-error-dialogs.sh', 'android-app-lifecycle.sh']) await copyFile(new URL(`../.github/scripts/${name}`, import.meta.url), join(directory, `.github/scripts/${name}`));
  const child = Bun.spawn(['sh', '-c', commands[0]], {
    cwd: directory,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COLLECTOR_PID: marker, INVOCATIONS: invocations,
      MOSH_EXIT: String(mosh), INSTRUMENTATION_EXIT: String(instrumentation), QR_EXIT: String(qr), VOICE_EXIT: String(voice), FDROID_EXIT: String(fdroid), SDK_EXIT: String(sdk),
      ANDROID_SERIAL: 'emulator-5580', LAZYSH_ANDROID_RUNTIME_OWNER: owner, LAZYSH_ANDROID_UI_NATIVE_TMUX: nativeTmux ? '1' : '0', LAZYSH_ANDROID_UI_NATIVE_ZELLIJ: nativeZellij ? '1' : '0', LAZYSH_ANDROID_UI_NATIVE_HERDR: nativeHerdr ? '1' : '0', SDK_SERIAL: sdkSerial, SDK_ARGUMENTS: sdkArguments,
      RUNNER_TEMP: directory, TMPDIR: directory, QR_PID_FILE: qrPidFile, LAZYSH_DIALOG_SETTLE_SECONDS: '0', LAZYSH_SYSTEMUI_POLL_SECONDS: '0',
      LAZYSH_ANDROID_WATCHDOG_SECONDS: watchdog ? '1' : '3480', INSTRUMENTATION_DELAY: watchdog ? '3' : '',
      DIAGNOSTIC_FAILURE: diagnosticFailure ? '1' : '0',
      DIAGNOSTIC_OVERFLOW: overflow ? '1' : '0' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const expectedExit = owner==='mosh' ? mosh : owner==='guarded' ? instrumentation : owner==='auxiliary' ? fdroid || qr || voice || sdk : ['herdr-navigation','tmux','rmux','zellij','ssh-parity','appium'].includes(owner) ? instrumentation : 1;
  expect(exit).toBe(expectedExit);
  // The fake device has a settled SystemUI and no dialog to dismiss (or, with a failing adb, no readable hierarchy); the two receipts are the only output.
  expect(stdout).toBe(`android systemui gate: settled after 0 reboot(s)\nandroid error dialogs: focus unavailable\n${diagnosticFailure ? 'android error dialogs: view hierarchy unavailable' : 'android error dialogs: none present'}\n`);
  if (!overflow) expect(stderr).toBe(['mosh','guarded','auxiliary','herdr-navigation','tmux','rmux','zellij','ssh-parity','appium'].includes(owner)?'':'Unknown Android runtime owner\n');
  // The first failing case stops the run: the cases after it are not started.
  const sdkCases = ['devices::tests::android_owned_emulator_inventory_and_screenshot',
    'devices::android::tests::owned_device::owned_emulator_video_delivers_frames_while_idle_and_after_a_change',
    'devices::tests::android_owned_emulator_video_gestures_follow_the_display_size',
    'devices::tests::android_owned_emulator_accessibility_click_opens_the_listed_screen',
    'devices::tests::android_owned_emulator_lifecycle_reboots_shuts_down_and_boots'].slice(0, sdk === 0 ? 5 : 1);
  const qrExpected = owner === 'auxiliary' && fdroid === 0;
  const voiceExpected = qrExpected && qr === 0;
  const sdkExpected = voiceExpected && voice === 0;
  expect(await Bun.file(qrPidFile).exists()).toBe(qrExpected);
  if (qrExpected) expect(await readFile(qrPidFile, 'utf8')).toBe(`${directory}/lazysh-qr-emulator.pid\n`);
  const actualInvocations=await Bun.file(invocations).exists()?(await readFile(invocations,'utf8')).trim().split('\n'):[];
  expect(actualInvocations).toEqual(owner==='herdr-navigation'?[nativeHerdr?'run test:android-native-herdr-navigation':'run test:android-herdr-navigation']:owner==='rmux'?['run test:android-native-rmux']:owner==='tmux'?[nativeTmux?'run test:android-native-tmux':'run test:android-tmux']:owner==='zellij'?[nativeZellij?'run test:android-native-zellij':'run test:android-zellij']:owner==='ssh-parity'?['run test:android-ssh-parity']:owner==='appium'?['run test:mobile-e2e:ci']:owner==='mosh'?['run test:android-mosh']:owner==='guarded'?['run test:android-ssh']:owner==='auxiliary'?[
    'run test:android-fdroid',...(qrExpected?['run test:android-qr']:[]),...(voiceExpected?['run test:android-voice']:[]),
    ...(sdkExpected?sdkCases.map(name=>`cargo test --locked -p lazysh-agent --lib ${name} -- --ignored --exact --nocapture`):[]),
  ]:[]);
  expect(await Bun.file(sdkSerial).exists()).toBe(sdkExpected);
  expect(await Bun.file(sdkArguments).exists()).toBe(sdkExpected);
  if (sdkExpected) {
    expect(await readFile(sdkSerial, 'utf8')).toBe('emulator-5580\n');
    expect((await readFile(sdkArguments, 'utf8')).split('\0')).toEqual([
      'test', '--locked', '-p', 'lazysh-agent', '--lib',
      sdkCases.at(-1),
      '--', '--ignored', '--exact', '--nocapture', '',
    ]);
  }
  const pid = Number((await readFile(marker, 'utf8')).trim());
  expect(pid).toBeGreaterThan(1);
  expect(() => process.kill(pid, 0)).toThrow();
  const diagnostics = join(directory, 'apps/client/src-tauri/gen/android/app/build/outputs/androidTest-results/system-diagnostics');
  const files = await readdir(diagnostics);
  const lifecycleExpected = owner === 'guarded' && expectedExit !== 0;
  expect(files.length).toBe((expectedExit ? 15 : 4) + Number(lifecycleExpected) + (watchdog ? 9 : 0));
  const status = await readFile(join(diagnostics, 'status.txt'), 'utf8');
  for (const name of files) expect((await stat(join(diagnostics, name))).size).toBeLessThanOrEqual(1024 * 1024);
  expect(status).toContain(`test exit=${expectedExit}`);
  expect(status).toContain('collector exit=143');
  expect(status.includes('watchdog fired at')).toBe(watchdog);
  expect(files.includes('owned-app-lifecycle.txt')).toBe(lifecycleExpected);
  if (lifecycleExpected) {
    expect(status).toContain(`owned-app-lifecycle exit=${diagnosticFailure ? 79 : 0}`);
    if (!diagnosticFailure) {
      expect((await readFile(join(diagnostics, 'owned-app-lifecycle.txt'), 'utf8')).trimEnd().split('\n')).toEqual([
        ...Array.from({ length: 28 }, (_, i) => `am_proc_bound pid=${1002 + i}`),
        'am_proc_start pid=4242', 'am_proc_bound pid=4242',
        'am_proc_died pid=4242', 'am_process_start_timeout pid=4243',
      ]);
    }
  }
  if (watchdog) {
    expect(files).toEqual(expect.arrayContaining(['watchdog-current-test.txt','watchdog-logcat.txt','watchdog-threads.txt','watchdog-activity.txt','watchdog-window.txt','watchdog-processes.txt','watchdog-ui.txt','watchdog-screen.png']));
    expect(status.match(/watchdog fired at/g)!.length).toBe(1);
  }
  if (expectedExit) {
    // A failed job keeps why the adb server dropped the emulator's transport; a passing job reads nothing.
    expect(status).toContain(adbServerLog ? 'adb-server-log exit=0' : 'adb-server-log exit=1');
    const serverLog = await readFile(join(diagnostics, 'adb-server-log.txt'), 'utf8');
    if (adbServerLog) {
      expect(serverLog.endsWith(lastServerEvent)).toBe(true);
      expect(serverLog).not.toContain('OLDEST-SERVER-LINE');
    } else expect(serverLog).not.toContain('connection terminated');
  }
  if (diagnosticFailure) {
    for (const name of ['start-load', ...(expectedExit ? ['lastanr', 'lastanr-traces', 'cpu-load', 'kernel-load', 'adb-root', 'app-threads'] : [])]) {
      expect(status).toContain(`${name} exit=79`);
    }
  }
  if (overflow) {
    expect((await stat(join(diagnostics, 'lastanr-traces.txt'))).size).toBe(1024 * 1024);
    expect(status).toContain('lastanr-traces exit=153');
  }
});

test.skipIf(process.platform!=='linux')('emulator script stops before collecting or starting any native case when SystemUI never settles',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'lazysh-android-gate-'));temporary.push(directory);
  const bin=join(directory,'bin'),invocations=join(directory,'invocations.txt');
  await mkdir(bin);await mkdir(join(directory,'.github/scripts'),{recursive:true});
  await writeFile(join(bin,'adb'),"#!/bin/sh\necho \"$*\" >> \"$INVOCATIONS\"\nif [ \"$*\" = 'logcat -b events -d -s am_anr' ]; then echo '11-13 16:43:47.100 635 1494 I am_anr  : [0,971,com.android.systemui,1,failed to complete startup]'; fi\n",{mode:0o755});
  await writeFile(join(bin,'bun'),"#!/bin/sh\necho \"bun $*\" >> \"$INVOCATIONS\"\n",{mode:0o755});
  await copyFile(new URL('../.github/scripts/android-await-systemui.sh',import.meta.url),join(directory,'.github/scripts/android-await-systemui.sh'));
  const child=Bun.spawn(['sh','-c',commands[0]],{cwd:directory,stdout:'pipe',stderr:'pipe',env:{...process.env,PATH:`${bin}:${process.env.PATH}`,INVOCATIONS:invocations,
    ANDROID_SERIAL:'emulator-5580',LAZYSH_ANDROID_RUNTIME_OWNER:'guarded',RUNNER_TEMP:directory,LAZYSH_SYSTEMUI_REBOOTS:'0',LAZYSH_SYSTEMUI_POLLS:'0'}});
  const [exit,stdout]=await Promise.all([child.exited,new Response(child.stdout).text()]);
  expect(exit).toBe(1);
  expect(stdout).toContain('android systemui gate: still unsettled after 0 reboot(s); no native case was started');
  expect((await readFile(invocations,'utf8')).split('\n').filter(Boolean)).toEqual(['logcat -b events -d -s am_anr']);
  expect(await readdir(directory)).not.toContain('apps');
});
