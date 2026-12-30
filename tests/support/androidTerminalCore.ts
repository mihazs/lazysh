import {mkdir,open,readdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {OwnedProcess,SshFixture,androidSshCleanup,nativeReportCases,ownedDeviceCleanup,ownedEmulator,ownedSoftwareKeyboard,retainInstrumentationReport} from './androidSsh';
import {validateInstrumentationRun} from './androidForceStopRestore';
import {companionFixtureBudget} from './sshFixture';

const nativeClass='app.lazysh.client.NativeTerminalCoreTest';
const compositionClass='app.lazysh.client.NativeTerminalCompositionTest';
/** Where the cases leave what they measured (`Evidence.kt`); it outlives the uninstall Gradle does at the end of a run. */
const evidenceDirectory='/data/local/tmp/lazysh-evidence';

/** Moves the evidence files of the run (measurements and pictures) from the device to `destination` (the results directory the job uploads) and prints each measurement, so the job's log has what the device answered. */
export async function keepDeviceEvidence(device:(args:string[])=>Promise<string>,destination:string) {
  const names=(await device(['shell','ls',evidenceDirectory]).catch(()=>'')).split('\n').map(name=>name.trim()).filter(name=>/^[a-z0-9-]{1,40}[.](json|png)$/.test(name));
  await mkdir(destination,{recursive:true});
  for(const name of names) {
    // A picture is copied as it is; a measurement is JSON, parsed so that a truncated write is refused and printed for the log.
    if(name.endsWith('.png')) {await device(['pull',`${evidenceDirectory}/${name}`,join(destination,name)]);continue;}
    const text=await device(['shell','cat',`${evidenceDirectory}/${name}`]);
    JSON.parse(text);
    await writeFile(join(destination,name),text);
    console.log(`Device evidence ${name}: ${text.replace(/\s+/g,' ')}`);
  }
  return names;
}

/** The Gradle property that names what AndroidJUnitRunner runs: whole classes, or `Class#method` selectors. */
export const classArgument=(classes:readonly string[])=>`-Pandroid.testInstrumentationRunnerArguments.class=${classes.join(',')}`;

type Cases=readonly (readonly [string,string])[];

export const prepareTerminalReport=(results:string)=>retainInstrumentationReport(join(results,'terminal-core-ui'),join(results,'retained'));

/** Requires every case to have run exactly once and passed, so a filtered, skipped or failed run cannot count. */
function validateCases(text:string,expected:Cases) {
  const {cases,failed}=nativeReportCases(text);
  if(failed || cases.length!==expected.length || !expected.every(([className,name])=>cases.filter(found=>found.className===className && found.name===name).length===1))
    throw new Error('The terminal core native cases did not pass exactly once');
}

/** What one owned-device run of native-terminal instrumentation classes needs: the classes, the cases that must each pass once, and where the results go. */
export type TerminalCaseRun={title:string;classes:readonly string[];cases:Cases;evidenceName:string;evidence:readonly string[];arguments?:readonly string[];keyboard?:Parameters<typeof ownedSoftwareKeyboard>[3];moshBinary?:string;shellSeconds?:number;observePtySize?:true;
  /** Each case runs in its own instrumentation process, in order, so the app's process is gone between two of them. */
  processPerCase?:true};

/** Observe only calls to stty size in the owned interactive shell. Its output and status still go to the caller. */
export async function watchOwnedPtySize(fixture:SshFixture) {
  const receipt=join(fixture.directory,'no-profile.pty-size-events');
  await writeFile(receipt,'',{mode:0o600,flag:'wx'});
  await writeFile(join(fixture.directory,'no-profile'),String.raw`
printf 'shell\n' >> "$ENV.pty-size-events"
stty() {
  if [ "$#" -ne 1 ] || [ "$1" != size ]; then
    command stty "$@"
    return
  fi
  printf 'query\n' >> "$ENV.pty-size-events"
  if command stty size; then
    printf 'reply\n' >> "$ENV.pty-size-events"
    return 0
  else
    status=$?
    printf 'error\n' >> "$ENV.pty-size-events"
    return "$status"
  fi
}
`,{mode:0o600,flag:'wx'});
  return async () => {
    const file=await open(receipt,'r');
    try {
      // The native session opens over a dozen owned shells before its size queries, so the bound holds a few hundred events.
      const bytes=Buffer.alloc(4096);
      const {bytesRead}=await file.read(bytes);
      const text=bytes.toString('utf8',0,bytesRead);
      return bytesRead<bytes.length && /^(?:(?:shell|query|reply|error)\n)*$/.test(text)
        ? {events:text.split('\n').filter(Boolean)}
        : {invalid:true};
    } finally {await file.close();}
  };
}

/**
 * The real terminal core inside the packaged app (#2145): an owned OpenSSH on this host is the local process whose shell output the app's
 * core parses, reached from the device over `adb reverse`; the instrumentation cases drive the renderer's own IPC (and, for the session
 * cases, the real page) against it. Needs the x86_64 debug APK built with `--features native-terminal` and one explicitly selected device:
 * an owned emulator or the Waydroid guest.
 */
export async function runTerminalCases(run:TerminalCaseRun,root=resolve(import.meta.dir,'../..')) {
  const {device,adb,serial}=ownedEmulator(run.title,!run.moshBinary);
  const fixture=await SshFixture.start(undefined,run.moshBinary
    ? {privateTtyGroup:true,moshBinary:run.moshBinary,observeMoshBootstraps:true} : {shellSeconds:run.shellSeconds});
  const reverses:number[]=[];
  let remote:string|undefined,primary=false;
  let keyboard:Awaited<ReturnType<typeof ownedSoftwareKeyboard>>|undefined;
  try {
    const observePtySize=run.observePtySize?await watchOwnedPtySize(fixture):undefined;
    if(run.keyboard)keyboard=await ownedSoftwareKeyboard(adb,serial,5000,run.keyboard);
    if(!run.moshBinary) {
      await device(['reverse','--no-rebind',`tcp:${fixture.port}`,`tcp:${fixture.port}`]);reverses.push(fixture.port);
    }
    remote=`/data/local/tmp/lazysh-ui-ssh-${fixture.nonce}`;
    await device(['shell','mkdir','-m','700',remote]);
    const data=join(fixture.directory,'android-terminal-core-fixture.json');
    const {nonce,port,username,privateKey,fingerprint,prompt,challenge,expected}=fixture;
    await writeFile(data,JSON.stringify({nonce,port,username,privateKey,fingerprint,prompt,challenge,expected,...(run.moshBinary?{mosh:true}:{})}),{mode:0o600});
    await device(['push',data,`${remote}/fixture.json`]);
    await device(['shell','chmod','600',`${remote}/fixture.json`]);
    const android=join(root,'apps/client/src-tauri/gen/android');
    const results=join(android,'app/build/outputs/androidTest-results');
    // build.gradle.kts keeps this property's results in one directory, whichever classes ran.
    const report=join(results,'terminal-core-ui');
    await prepareTerminalReport(results);
    await device(['shell','rm','-rf','--',evidenceDirectory]);
    // A failed case leaves the most useful evidence (the pictures and measurements up to the failure), so it is kept before the failure is raised.
    const evidenceTo=join(results,run.evidenceName);
    if(run.processPerCase) {
      await instrumentOneByOne(run,{android,root,adb,serial,device},`${remote}/fixture.json`,evidenceTo);
      return;
    }
    const gradle=new OwnedProcess(join(android,'gradlew'),['-p',android,':app:connectedUniversalDebugAndroidTest','--no-daemon',
      '-PabiList=x86_64','-ParchList=x86_64','-PtargetList=x86_64','-x',':app:rustBuildX86_64Debug','-PlazyshTerminalCoreAcceptance=true',
      classArgument(run.classes),
      `-Pandroid.testInstrumentationRunnerArguments.lazyshSshFixture=${remote}/fixture.json`,
      ...(run.arguments??[]).map(argument=>`-Pandroid.testInstrumentationRunnerArguments.${argument}`)],root);
    try { await gradle.finish(`actual Android ${run.title} instrumentation`,900_000); }
    catch(failure) {
      // Gradle's own words (a compile error of the test APK, a refused install) are the only explanation of a run that never reached a case.
      console.error(`Gradle output, last 6000 characters:\n${(gradle.stdout+gradle.stderr).slice(-6000)}`);
      await keepDeviceEvidence(device,evidenceTo).catch(()=>[]);
      throw failure;
    } finally {
      if(observePtySize) {
        try {
          await mkdir(evidenceTo,{recursive:true});
          await writeFile(join(evidenceTo,'host-pty-size.json'),JSON.stringify(await observePtySize()));
        } catch {console.warn('Owned PTY size evidence unavailable');}
      }
    }
    const reports=(await readdir(report,{recursive:true})).filter(name=>name.endsWith('.xml'));
    if(reports.length!==1)throw new Error(`Expected one ${run.title} report`);
    validateCases(await readFile(join(report,reports[0]),'utf8'),run.cases);
    const kept=await keepDeviceEvidence(device,evidenceTo);
    for(const name of run.evidence)if(!kept.includes(name))throw new Error(`The ${run.title} left no ${name}`);
    if(run.moshBinary && (await readFile(join(fixture.directory,'mosh-bootstraps'),'utf8')).trim()!=='bootstrap')
      throw new Error('The Android Mosh case must start exactly one owned Mosh server');
  } catch(error){primary=true;throw error;}
  finally {await androidSshCleanup(primary,[...ownedDeviceCleanup(device,{reverses,remote,keyboard}),['SSH',()=>fixture.stop()]]);}
}

async function instrumentOneByOne(run:TerminalCaseRun,
  {android,root,adb,serial,device}:{android:string;root:string;adb:string;serial:string;device(args:string[]):Promise<string>},fixture:string,evidenceTo:string) {
  await new OwnedProcess(join(android,'gradlew'),['-p',android,':app:installUniversalDebug',':app:installUniversalDebugAndroidTest','--no-daemon',
    '-PabiList=x86_64','-ParchList=x86_64','-PtargetList=x86_64','-x',':app:rustBuildX86_64Debug','-PlazyshTerminalCoreAcceptance=true'],root)
    .finish(`Android ${run.title} install`,900_000);
  try {
    const extras=['waitForActivitiesToComplete=false',`lazyshSshFixture=${fixture}`,...(run.arguments??[])].flatMap(argument=>['-e',...argument.split('=')]);
    for(const [className,name] of run.cases) {
      const output=await new OwnedProcess(adb,['-s',serial,'shell','am','instrument','-w','-r','-e','class',`${className}#${name}`,...extras,
        'app.lazysh.client.test/androidx.test.runner.AndroidJUnitRunner']).finish(`Android ${run.title} ${name}`,420_000);
      validateInstrumentationRun(output,name,className);
    }
  } finally {
    const kept=await keepDeviceEvidence(device,evidenceTo);
    await device(['uninstall','app.lazysh.client.test']);
    await device(['uninstall','app.lazysh.client']);
    console.log(`Android ${run.title} evidence: ${kept.join(', ')}`);
  }
}

const coreCases=[[nativeClass,'theCoreInsideTheAppParsesTheOutputOfARealShellAndReadsItBack'],[nativeClass,'theProbeRefusesASoftwareRasterizerUnlessTheDebugSwitchAllowsOne'],
  [nativeClass,'aWindowTakenBackUnderTheRendererLeavesItToDrawTheNextSurface'],
  [compositionClass,'thePageShowsTheSurfaceThroughItsNativePaneWithItsOverlayAboveAndTheWebViewIsOpaqueAgainWhenItEnds'],
  [compositionClass,'aPlacedSurfaceChangesNothingOnAPageThatIsNotANativePane'],
  [compositionClass,'aRecreatedActivityStartsOpaqueAndShowsTheSurfaceAgainOnceItsPagePlacesIt']] as const;

/** The report of `native-android-terminal-core`: the core and probe cases and the composition cases, each passing once. */
export const validateTerminalCoreReport=(text:string)=>validateCases(text,coreCases);

/** The job `native-android-terminal-core` (and the Waydroid lane's core run). */
export const androidTerminalCoreAcceptance=(root?:string)=>runTerminalCases({title:'terminal core',classes:[nativeClass,compositionClass],cases:coreCases,
  evidenceName:'terminal-core-evidence',evidence:['native-probe.json']},root);

/** The first native session through the real UI (`native-android-terminal-session`): its own cases, so its verdict is its own. */
const sessionClass='app.lazysh.client.NativeTerminalSessionTest';
export const sessionCases=[[sessionClass,'aNativeSessionDrawsTheShellTakesTypingAndIsDrawnAgainAfterStopAndStart']] as const;
const acceptanceCases=[...sessionCases,['app.lazysh.client.NativeHardwareShortcutTest','controlShiftNavigationTogglesFromTheTerminal'],
  ['app.lazysh.client.NativeHardwareShortcutTest','unshiftedSessionShortcutsActFromOutsideTheTerminal'],
  ['app.lazysh.client.NativeTerminalFailureTest','aNativeSessionThatFailsToStartRunsXtermJsAndANativeStartThatWorksClearsTheRecord']] as const;
/** Selected by method: the class also holds cases a hosted run skips (`ownedSwiftKeyHistorySuggestion`), and a skipped row fails `validateCases`. */
export const sessionSelection=sessionCases.map(([className,name])=>`${className}#${name}`);
export const validateNativeSessionReport=(text:string)=>validateCases(text,sessionCases);
/** The CI emulator has no GPU the shipping policy accepts, so its run asks for the debug software switch; Waydroid's does not need it. */
export const androidNativeSessionAcceptance=(root?:string,softwareGpu=true)=>runTerminalCases({title:'native session',classes:acceptanceCases.map(([className,name])=>`${className}#${name}`),cases:acceptanceCases,
  evidenceName:'native-session-evidence',evidence:['native-session.json'],keyboard:softwareGpu?'aosp-latin':undefined,arguments:softwareGpu?['lazyshSoftwareGpu=true']:[],
  // This case keeps its original shell through keyboard, clipboard, rotation and renderer checks.
  shellSeconds:companionFixtureBudget/1000,observePtySize:true},root);

const restartClass='app.lazysh.client.NativeProcessRestartTest';
/** The process-restart journey (#1327): a native session is open when the process ends, and the next process opens one from what the app kept. */
export const restartCases=[[restartClass,'aNativeSessionIsOpenWhenTheProcessEnds'],[restartClass,'theSavedChoiceAndHostOpenANativeSessionAgain']] as const;
export const androidNativeProcessRestart=(root?:string,softwareGpu=true)=>runTerminalCases({title:'native process restart',classes:[],cases:restartCases,
  evidenceName:'native-process-restart-evidence',evidence:[],arguments:softwareGpu?['lazyshSoftwareGpu=true']:[],processPerCase:true},root);

export const androidNativeMoshResize=(moshBinary:string)=>runTerminalCases({title:'native Mosh resize',classes:sessionSelection,cases:sessionCases,
  evidenceName:'native-mosh-resize-evidence',evidence:['native-mosh-resize.json'],arguments:['lazyshSoftwareGpu=true'],moshBinary});
