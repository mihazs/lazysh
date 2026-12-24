import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const workflow = Bun.YAML.parse(await Bun.file(join(root, '.github/workflows/checks.yml')).text()) as {
  jobs: Record<string, { steps: { id?: string; name?: string; if?: string; run?: string; with?: { path?: string } }[] }>;
};
const steps = workflow.jobs['native-ios-simulator'].steps;
const capture = steps.find(step => step.name === 'Capture failed workspace filesystem metadata')!;
const productCapture = steps.find(step => step.name === 'Retain compiled iOS app version receipt')!;
const uuid = 'EB74BECE-E495-447F-94D4-1A3AF75F6ADF';
const temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function silentSuccess(child: { exited: Promise<number>; stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array> }) {
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(exit).toBe(0); expect(stdout).toBe(''); expect(stderr).toBe('');
}

function project(settings: Record<string, unknown> = {}) {
  return { rootObject: 'project', objects: {
    project: { isa: 'PBXProject', targets: ['workspace', 'other'], buildConfigurationList: 'list' },
    workspace: { isa: 'PBXNativeTarget', name: 'LazyshWorkspaceUITests', productType: 'com.apple.product-type.bundle.ui-testing', buildConfigurationList: 'list' },
    other: { isa: 'PBXNativeTarget', name: 'PRIVATE-TARGET', buildConfigurationList: 'secret-list' },
    list: { isa: 'XCConfigurationList', buildConfigurations: ['config'] },
    config: { isa: 'XCBuildConfiguration', name: 'debug', buildSettings: {
      SDKROOT: 'iphoneos', IPHONEOS_DEPLOYMENT_TARGET: '16.2', ARCHS: ['arm64'], TEST_HOST: '',
      CODE_SIGN_IDENTITY: 'PRIVATE-SIGNING', CUSTOM_TOKEN: 'PRIVATE-TOKEN', ...settings,
    } },
  } };
}

async function productFixture(data?: unknown, link = false, conversionFailure = false) {
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-ios-product-'));
  temporary.push(directory);
  const bin = join(directory, 'bin'), runnerTemp = join(directory, 'runner');
  const app = join(directory, 'apps/client/src-tauri/gen/apple/build/arm64-sim/lazysh.app');
  await Promise.all([mkdir(bin), mkdir(runnerTemp), mkdir(app, { recursive: true })]);
  const source = typeof data === 'string' ? data : JSON.stringify(data);
  if (source !== undefined) {
    const destination = link ? join(directory, 'private-source') : join(app, 'Info.plist');
    await writeFile(destination, source);
    if (link) await symlink(destination, join(app, 'Info.plist'));
  }
  // Execute the workflow's exact capture body. Only the Apple plist converter
  // is replaced; filtering, snapshotting, hashing and bounds remain real.
  const converter = join(bin, 'plutil');
  await writeFile(converter, '#!/bin/bash\n' +
    'test "$#" = 9 && test "$1" = -extract && test "$3" = raw && test "$4" = -expect && test "$5" = string && test "$6" = -n && test "$7" = -o || exit 8\n' +
    'test "$CONVERSION_FAILURE" != 1 || exit 9\n' +
    'jq -erj --arg key "$2" \'.[$key] | select(type == "string")\' "$9" > "$8"\n');
  await chmod(converter, 0o755);
  const child = Bun.spawn(['bash', '-e', '-c', productCapture.run!], { cwd: directory,
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, RUNNER_TEMP: runnerTemp,
      CONVERSION_FAILURE: conversionFailure ? '1' : '0' }, stdout: 'pipe', stderr: 'pipe' });
  await silentSuccess(child);
  expect((await readdir(runnerTemp)).some(name => name.includes('private'))).toBe(false);
  const receipt = await readFile(join(runnerTemp, 'lazysh-ios-signing/compiled-app-version.json'), 'utf8');
  expect(new TextEncoder().encode(receipt).length).toBeLessThanOrEqual(2048);
  return { receipt: JSON.parse(receipt), source };
}

test('compiled app version capture only adds finite observations to the existing early artifact', async () => {
  expect(productCapture.if).toBe("${{ !cancelled() && steps.ios-app-build.outcome == 'success' }}");
  expect(steps.indexOf(productCapture)).toBeLessThan(steps.findIndex(step => step.name === 'Retain simulator signing evidence before runtime checks'));
  const fields = { CFBundleIdentifier: 'app.lazysh.client', CFBundleShortVersionString: '1.2.3', CFBundleVersion: '1002003' };
  const result = await productFixture({ ...fields, PRIVATE_SIGNING: 'must not escape', CFBundleURLTypes: [{ secret: 'not retained' }] });
  expect(result.receipt).toEqual({ status: 'retained', ...fields, plistSha256: createHash('sha256').update(result.source!).digest('hex') });
  expect(JSON.stringify(result.receipt)).not.toContain('secret');
  expect(JSON.stringify(result.receipt)).not.toContain('must not escape');
});

test('missing, unsafe or failed compiled metadata stays explicitly unavailable without changing verdicts', async () => {
  const fields = { CFBundleIdentifier: 'app.lazysh.client', CFBundleShortVersionString: '1.2.3', CFBundleVersion: '1002003' };
  for (const [data, link, failure, stage] of [
    [undefined, false, false, 'input'], [fields, true, false, 'input'], [fields, false, true, 'identifier'],
    ['not a plist', false, false, 'identifier'], ['x'.repeat(65537), false, false, 'input'],
    [{ ...fields, CFBundleVersion: 123 }, false, false, 'build-version'],
    [{ ...fields, CFBundleVersion: '' }, false, false, 'validation'],
    [{ ...fields, CFBundleVersion: 'x'.repeat(129) }, false, false, 'validation'],
    [{ ...fields, CFBundleVersion: '1\n2' }, false, false, 'validation'],
    [{ ...fields, CFBundleVersion: '1\n' }, false, false, 'validation'],
    [{ ...fields, CFBundleVersion: '1\u00002' }, false, false, 'validation'],
    [{ CFBundleIdentifier: 'app.lazysh.client' }, false, false, 'short-version'],
  ] as const) expect((await productFixture(data, link, failure)).receipt).toEqual({ status: 'unavailable', stage });
});

test('scalar capture preserves literal quotes and UTF8 without interpreting or trimming values', async () => {
  const fields = { CFBundleIdentifier: 'app.lazysh."é"', CFBundleShortVersionString: '版本 1.2', CFBundleVersion: '1002003 ' };
  const result = await productFixture({ ...fields, PRIVATE_TOKEN: 'not retained' });
  expect(result.receipt).toEqual({ status: 'retained', ...fields, plistSha256: createHash('sha256').update(result.source!).digest('hex') });
});

async function fixture(data: unknown, outcome = 'failure', conversionFailure = false) {
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-ios-metadata-'));
  temporary.push(directory);
  const bin = join(directory, 'bin');
  const runnerTemp = join(directory, 'runner');
  const projectDir = join(directory, 'apps/client/src-tauri/gen/apple/lazysh.xcodeproj');
  await Promise.all([mkdir(bin), mkdir(runnerTemp), mkdir(projectDir, { recursive: true }), mkdir(join(directory, '.github'))]);
  await writeFile(join(projectDir, 'project.pbxproj'), JSON.stringify(data));
  await writeFile(join(directory, '.github/ios-workspace-metadata.jq'), await Bun.file(join(root, '.github/ios-workspace-metadata.jq')).text());
  const invocationFile = join(directory, 'calls');
  for (const command of ['plutil', 'xcodebuild', 'xcrun', 'simctl']) {
    const path = join(bin, command);
    await writeFile(path, `#!/bin/bash\nprintf '%s\\n' '${command}' >> "$CALLS"\n${command === 'plutil' ? 'test "$CONVERSION_FAILURE" != 1 || exit 9\ncp "$5" "$4"' : 'exit 97'}\n`);
    await chmod(path, 0o755);
  }
  const child = Bun.spawn(['bash', '-e', '-c', capture.run!], { cwd: directory,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: runnerTemp,
      APPLE_STATUS_SIMULATOR_ID: uuid, WORKSPACE_OUTCOME: outcome, CALLS: invocationFile,
      CONVERSION_FAILURE: conversionFailure ? '1' : '0' }, stdout: 'pipe', stderr: 'pipe' });
  await silentSuccess(child);
  const calls = await Bun.file(invocationFile).exists() ? await readFile(invocationFile, 'utf8') : '';
  expect(calls.split('\n').filter(Boolean).every(call => call === 'plutil')).toBe(true);
  expect((await readdir(runnerTemp)).filter(name => name.includes('private'))).toEqual([]);
  return { directory, output: join(runnerTemp, 'lazysh-ios-workspace-metadata'), calls };
}

test('failure-only capture leaves the original workspace step and outcome intact', async () => {
  expect(capture.if).toBe("${{ !cancelled() && steps.ios-workspace.outcome == 'failure' }}");
  const original = steps.find(step => step.id === 'ios-workspace')!;
  expect(original.run).toBe('bun run test:ios-workspace');
  expect(original).not.toHaveProperty('continue-on-error');
  for (const outcome of ['success', 'skipped', 'cancelled']) {
    const result = await fixture(project(), outcome);
    expect(await Bun.file(join(result.output, 'status.txt')).exists()).toBe(false);
    expect(result.calls).toBe('');
  }
  expect(steps.find(step => step.name === 'Upload iOS app acceptance results')!.with!.path)
    .toContain('${{ runner.temp }}/lazysh-ios-workspace-metadata');
});

test('retains only bounded project/configuration fields and a path-free SHA', async () => {
  const result = await fixture(project({ TEST_HOST: 'x'.repeat(500) }));
  const output = await readFile(join(result.output, 'project.json'), 'utf8');
  expect(output).not.toContain('PRIVATE');
  const decoded = JSON.parse(output);
  expect(decoded.workspaceTarget.configurations.values[0].settings.TEST_HOST).toBe('x'.repeat(125) + '...');
  expect(decoded.project.values[0].settings.IPHONEOS_DEPLOYMENT_TARGET).toBe('16.2');
  expect(await readFile(join(result.output, 'project.sha256'), 'utf8')).toMatch(/^[a-f0-9]{64}\n$/);
  for (const file of await readdir(result.output)) expect((await stat(join(result.output, file))).size).toBeLessThanOrEqual(32768);
});

test.each([
  { data: { unexpected: 'PRIVATE-DATA' }, conversionFailure: false },
  { data: project(), conversionFailure: true },
  { data: { oversized: 'x'.repeat(2097152) }, conversionFailure: false },
])('unknown, failed or oversized conversion remains unavailable', async ({ data, conversionFailure }) => {
  const result = await fixture(data, 'failure', conversionFailure);
  expect(await readFile(join(result.output, 'status.txt'), 'utf8')).toContain('project=unavailable');
  expect(await Bun.file(join(result.output, 'project.json')).exists()).toBe(false);
});

test('device filter retains persisted identity/state only and rejects mismatched or unknown schemas', async () => {
  for (const valid of [true, false]) {
    const child = Bun.spawn(['jq', '--arg', 'kind', 'device', '--arg', 'device', uuid, '-f', join(root, '.github/ios-workspace-metadata.jq')],
      { stdin: new TextEncoder().encode(JSON.stringify({ UDID: valid ? uuid : 'other', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
        deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro', state: 3, name: 'PRIVATE-NAME', account: 'PRIVATE-ACCOUNT' })), stdout: 'pipe', stderr: 'pipe' });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    expect(exit === 0).toBe(valid);
    if (valid) {
      expect(Object.keys(JSON.parse(output)).sort()).toEqual(['UDID', 'availability', 'deviceType', 'persistedState', 'runtime']);
      expect(output).toContain('unknown (filesystem metadata only)');
      expect(output).not.toContain('PRIVATE');
    }
  }
});

test('configuration lists and architecture arrays retain explicit truncation markers', async () => {
  const data = project({ ARCHS: Array.from({ length: 12 }, (_, index) => `arch${index}`) });
  data.objects.list.buildConfigurations = Array(40).fill('config');
  const result = await fixture(data);
  const decoded = JSON.parse(await readFile(join(result.output, 'project.json'), 'utf8'));
  expect(decoded.project.truncated).toBe(true);
  expect(decoded.project.values).toHaveLength(32);
  expect(decoded.project.values[0].settings.ARCHS).toEqual(['arch0', 'arch1', 'arch2', 'arch3', 'arch4', 'arch5', 'arch6', '[truncated]']);
});

test('the native iOS app runs the Metal probe on the same simulator after installation', async () => {
  const terminal = workflow.jobs['terminal-ios'].steps;
  const setupBun = terminal.findIndex(step => step.uses === './.github/actions/setup-bun');
  const runtime = terminal.findIndex(step => step.name === 'Run every test of the runtime inside the iOS simulator');
  expect(setupBun).toBeGreaterThanOrEqual(0);
  expect(setupBun).toBeLessThan(runtime);
  const install = terminal.findIndex(step => step.id === 'ios-terminal-install');
  const probe = terminal.findIndex(step => step.run?.includes('-only-testing:LazyshMoshAppTests/'));
  expect(install).toBeGreaterThanOrEqual(0);
  expect(probe).toBeGreaterThan(install);
  expect(terminal[install].run).toContain('simctl install "$LAZYSH_IOS_SIMULATOR_ID"');
  expect(terminal[probe].if).toContain("steps.ios-terminal-install.outcome == 'success'");
  expect(terminal[probe].run).toContain('id=$LAZYSH_IOS_SIMULATOR_ID');
  const testCase = 'LazyshMoshAppTests/MoshAppIntegrationTests/testNativeTerminalBuildAdmitsTheMetalRenderer';
  expect(terminal[probe].run).toContain('-only-testing:' + testCase);
  expect(steps.find(step => step.id === 'ios-mosh-app')?.run).toContain('-skip-testing:' + testCase);
  const fixture = await Bun.file(join(root, 'apps/client/src-tauri/apple/MoshTests/MoshAppIntegrationTests.swift')).text();
  expect(fixture).toContain('func testNativeTerminalBuildAdmitsTheMetalRenderer()');
  const fixtureBuild = terminal.findIndex(step => step.id === 'ios-terminal-fixture');
  const acceptance = terminal.findIndex(step => step.name === 'Exercise the installed iOS terminal with owned SSH');
  expect(fixtureBuild).toBeGreaterThan(install);
  expect(terminal[fixtureBuild].run).toContain('--manifest-path tests/support/terminal-ssh-fixture/Cargo.toml');
  expect(terminal[acceptance].run).toContain('/terminal-fixture-target/debug/lazysh-terminal-ssh-fixture');
  expect(acceptance).toBeGreaterThan(fixtureBuild);
  expect(terminal[acceptance].if).toContain("steps.ios-terminal-fixture.outcome == 'success'");
  const sshCase = 'LazyshMoshAppTests/MoshAppIntegrationTests/testNativeTerminalAttachesAndHandsBackAnOwnedSshSession';
  expect(terminal[acceptance].run).toContain('-only-testing:' + sshCase);
  for (const engine of ['native', 'xterm']) {
    expect(terminal[acceptance].run).toContain(`grep -cFx 'terminal fixture received exact ${engine} input'`);
    expect(terminal[acceptance].run).toContain(`test "$${engine}" = 1`);
  }
  expect(terminal[acceptance].run).toContain('test "$rejected" = 0');
  expect(steps.find(step => step.id === 'ios-mosh-app')?.run).toContain('-skip-testing:' + sshCase);
  expect(fixture).toContain('func testNativeTerminalAttachesAndHandsBackAnOwnedSshSession()');
  const report = terminal.findIndex(step => step.name === 'Upload failed native iOS terminal SSH result');
  expect(report).toBeGreaterThan(acceptance);
  expect(report).toBeLessThan(terminal.findIndex(step => step.name === 'Delete the simulator'));
  expect(terminal[report].if).toContain("steps.ios-terminal-ssh.outcome == 'failure'");
  expect(terminal[report].with?.path).toContain('native-terminal-session-ios.xcresult');
});

test('iOS handback observation forwards both transports and probes only the captured session',async()=>{
  const source=await Bun.file(new URL('../apps/client/src-tauri/apple/MoshTests/MoshAppIntegrationTests.swift',import.meta.url)).text();
  const scenario=source.indexOf('  func testNativeTerminalAttachesAndHandsBackAnOwnedSshSession()');
  const script=source.indexOf('view.callAsyncJavaScript("""',scenario)+'view.callAsyncJavaScript("""'.length;
  const scriptEnd=source.indexOf('      """, arguments:',script);
  expect(scenario).toBeGreaterThan(-1);expect(scriptEnd).toBeGreaterThan(script);
  expect(()=>new Function('port','password','fingerprint',`return (async()=>{${source.slice(script,scriptEnd)}})()`)).not.toThrow();
  const start=source.indexOf('      const originalFetch = window.fetch;');
  const end=source.indexOf('      const handbackState = () => {',start);
  expect(start).toBeGreaterThan(-1);expect(end).toBeGreaterThan(start);
  const build=new Function('window','ipc','access',`${source.slice(start,end)}\nreturn {observeRelease,observePost,coreProbe,callbackState};`);
  const forwarded:string[]=[];
  const postMessage=(data:string)=>{forwarded.push(data);return 'sent';};
  const response=new Response('{}',{headers:{'Tauri-Response':'ok'}});
  const browser={fetch:()=>Promise.resolve(response),webkit:{messageHandlers:{ipc:{postMessage}}}};
  const callbacks=new Map([[41,()=>{}],[42,()=>{}]]);
  const calls:unknown[]=[];
  const ipc={callbacks,convertFileSrc:(command:string)=>`ipc:${command}`,invoke:async(...args:unknown[])=>{calls.push(args);return 'private terminal text';}};
  const observe=build(browser,ipc,{nonce:'owned'});
  expect(await observe.coreProbe()).toBe('no-session');
  const message=JSON.stringify({cmd:'terminal_core_release',callback:41,error:42,payload:{sessionId:'owned-session',private:'never logged'}});
  expect(observe.observePost(message)).toBe('sent');
  expect(forwarded).toEqual([message]);
  expect(observe.observePost('not-json')).toBe('sent');
  expect(forwarded.at(-1)).toBe('not-json');
  expect(observe.callbackState('postRelease')).toBe('pending');
  callbacks.clear();expect(observe.callbackState('postRelease')).toBe('settled');
  expect(await observe.coreProbe()).toBe('available');
  expect(calls).toEqual([['terminal_core_text',{sessionId:'owned-session'},{headers:{'X-Lazysh-Access':'owned'}}]]);
  const fetch=observe.observeRelease('ipc:terminal_core_input',{body:JSON.stringify({sessionId:'new-session'}),headers:new Headers()});
  expect(await fetch).toBe(response);
  expect(await observe.coreProbe()).toBe('available');
  expect((calls.at(-1) as unknown[])[1]).toEqual({sessionId:'new-session'});
  ipc.invoke=async()=>{throw new Error('private host detail');};
  expect(await observe.coreProbe()).toBe('refused-or-unavailable');
});

test('a stalled iOS handback reports what the app main thread was doing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-ios-samples-'));
  temporary.push(directory);
  const bin = join(directory, 'bin'), samples = join(directory, 'samples');
  await mkdir(bin);
  // Only the two macOS process tools are replaced; the fake writes the layout of a sample(1) report.
  await writeFile(join(bin, 'pgrep'), '#!/bin/sh\necho 4242\n');
  await writeFile(join(bin, 'sample'), '#!/bin/sh\ntest "$1" = 4242 || exit 1\nwhile [ "$1" != -file ]; do shift; done\n' +
    'printf "%s\\n" "Date/Time: noon" "Call graph:" "  200 Thread_1   DispatchQueue_1: com.apple.main-thread" "    200 stalled_on_main" ' +
    '"  200 Thread_2: worker" "    200 other_work" "Total number in stack:" > "$2.part"\nmv "$2.part" "$2"\n');
  await Promise.all(['pgrep', 'sample'].map(name => chmod(join(bin, name), 0o755)));
  const script = join(root, '.github/scripts/ios-main-thread-samples.sh');
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  const report = async () => new Response(Bun.spawn(['sh', script, 'report', samples], { env }).stdout).text();
  expect(await report()).toBe('No main-thread sample was taken.\n');
  const watcher = Bun.spawn(['sh', script, 'watch', samples, 'app'], { env });
  try {
    for (let attempt = 0; attempt < 200 && !await Bun.file(join(samples, '1.txt')).exists(); attempt++) await Bun.sleep(25);
  } finally {
    watcher.kill();
    await watcher.exited;
  }
  const printed = await report();
  expect(printed).toContain('sample 1: Date/Time: noon');
  expect(printed).toContain('stalled_on_main');
  expect(printed).not.toContain('other_work');
});
