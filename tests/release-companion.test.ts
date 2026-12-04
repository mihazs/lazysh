import { expect, spyOn, test } from 'bun:test';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidateCompanion, checkCompanionCopy, companionFormat, companionNotices } from '../.changeset/release-companion';
import { artifactName, companionMaximumBytes, companionTargets, digestFile, releaseTargets, validateReceipt,
  type CompanionTarget } from '../.changeset/release-artifacts';
import * as platform from '../.changeset/release-platform';
import { commandLine, moonTask, plannedTargets } from './support/moon';

const identity = { sha: 'a'.repeat(40), version: '0.23.0' };
async function owned(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'lazysh-companion-test-'));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}
function header(target: CompanionTarget) {
  const result = Buffer.alloc(128), spec = companionTargets[target];
  if (spec.os === 'linux') {
    Buffer.from([127, 69, 76, 70, 2, 1, 1]).copy(result); result.writeUInt16LE(3, 16);
    result.writeUInt16LE(spec.arch === 'x64' ? 62 : 183, 18);
  } else if (spec.os === 'darwin') {
    result.writeUInt32LE(0xfeedfacf); result.writeUInt32LE(spec.arch === 'x64' ? 0x01000007 : 0x0100000c, 4);
    result.writeUInt32LE(2, 12);
  } else {
    result.writeUInt16LE(0x5a4d); result.writeUInt32LE(64, 60); result.writeUInt32LE(0x4550, 64);
    result.writeUInt16LE(0x8664, 68); result.writeUInt16LE(2, 86); result.writeUInt16LE(0x20b, 88);
  }
  return result;
}
test('all five executable formats reject truncation, target substitution and invalid headers', () => {
  for (const target of Object.keys(companionTargets) as CompanionTarget[]) {
    const valid = header(target); companionFormat(target, valid);
    for (const bad of [Buffer.alloc(128), valid.subarray(0, 63)]) expect(() => companionFormat(target, bad)).toThrow();
    for (const other of Object.keys(companionTargets) as CompanionTarget[])
      if (other !== target) expect(() => companionFormat(other, valid)).toThrow();
    expect(releaseTargets).toContain(target);
    const file = { name: artifactName(identity, target, target.startsWith('windows-') ? 'exe' : 'bin'), bytes: 100, sha256: 'b'.repeat(64) };
    const receipt = { ...identity, schema: 1, target, signing: target.startsWith('macos-') ? 'ad-hoc' : 'unsigned', files: [file] };
    validateReceipt(receipt, identity);
    expect(() => validateReceipt({ ...receipt, files: [{ ...file, bytes: companionMaximumBytes + 1 }] }, identity)).toThrow();
  }
  const outOfRange = header('windows-agent-x64'); outOfRange.writeUInt32LE(0xfffffff0, 60);
  expect(() => companionFormat('windows-agent-x64', outOfRange)).toThrow('PE architecture');
});
test('native matrix is complete and candidates cannot upload publication receipts', async () => {
  const workflow = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/companion-artifacts.yml', import.meta.url)).text()) as any;
  const rows = workflow.jobs.binary.strategy.matrix.include;
  expect(rows.map((row: any) => row.target).sort()).toEqual(Object.keys(companionTargets).sort());
  const runners = ['ubuntu-24.04', 'ubuntu-24.04-arm', 'macos-15-intel', 'macos-15', 'windows-2025'];
  for (const [index, target] of (Object.keys(companionTargets) as CompanionTarget[]).entries())
    expect(rows[index]).toMatchObject({ target, triple: companionTargets[target].triple, os: runners[index] });
  const steps = workflow.jobs.binary.steps;
  expect(steps.find((step: any) => step.uses === 'actions/upload-artifact@v4').if).toBe('inputs.stage');
  expect(workflow.on.workflow_call.inputs.stage.default).toBe(false);
  const harness = steps.find((step: any) => step.name?.startsWith('Native host harness'));
  expect(harness.run).toContain('--test installation');
  expect(harness.env.LAZYSH_TEST_COMPANION_BINARY).toBe('${{ steps.prepare.outputs.binary }}');
  const timer = steps.find((step: any) => step.name === 'Lint the managed auto-update launchd plist on macOS');
  expect(timer.if).toBe("runner.os == 'macOS'");
  expect(timer.env.LAZYSH_TEST_COMPANION_BINARY).toBe('${{ steps.prepare.outputs.binary }}');
  expect(timer.run).toContain("grep -Fx 'managed_auto_update_writes_a_timer_with_an_isolated_manager: test'");
  expect(timer.run).toContain('managed_auto_update_writes_a_timer_with_an_isolated_manager -- --ignored --exact --nocapture');
  expect(timer['continue-on-error']).toBeUndefined();
  const windowsOwner = steps.find((step: any) => step.id === 'windows_storage_owner');
  const windowsTimer = steps.find((step: any) => step.name === "Verify the prepared Windows companion's scheduled task");
  expect(windowsTimer.if).toBe("runner.os == 'Windows'");
  expect(windowsTimer.env.LAZYSH_TEST_COMPANION_BINARY).toBe('${{ steps.prepare.outputs.binary }}');
  expect(windowsTimer.env.LAZYSH_TEST_WINDOWS_TIMER).toBe('1');
  expect(windowsTimer.run).toContain('--test windows_auto_update_timer');
  // Non-blocking until #3635 fixes scheduled-task creation on the hosted Windows runner; make it blocking again then.
  expect(windowsTimer['continue-on-error']).toBe(true);
  expect(windowsOwner?.if).toBe("runner.os == 'Windows'");
  expect(windowsOwner?.run).toContain('--test cli --test settings --test storage_wal --test installation');
  expect(windowsOwner?.run).toContain('if [ "$original" -ne 0 ]; then exit "$original"; fi');
  const profile = steps.find((step: any) => step.name === 'Measure Windows storage writer phases');
  expect(profile?.if).toBe("${{ !cancelled() && runner.os == 'Windows' && (steps.windows_storage_owner.outcome == 'success' || steps.windows_storage_owner.outcome == 'failure') }}");
  expect(profile?.run).toBe('cargo test --locked --package lazysh-agent --lib storage_diagnostics::profile_storage_commit_phases -- --ignored --exact --nocapture');
  for (const step of [windowsOwner, profile]) expect(step?.['continue-on-error']).toBeUndefined();
  expect(steps.indexOf(profile)).toBe(steps.indexOf(windowsOwner) + 1);
  const verify = steps.find((step: any) => step.name?.startsWith('Revalidate exact'));
  expect(verify.env.EXPECTED_COMPANION_SHA).toBe('${{ steps.prepare.outputs.sha256 }}');
  expect(verify.env.EXPECTED_COMPANION_BYTES).toBe('${{ steps.prepare.outputs.bytes }}');
  const checks = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/checks.yml', import.meta.url)).text()) as any;
  // PR candidates call the reusable build without staging inputs or secrets, so they can never
  // upload publication receipts; documentation-only PRs may skip them through `changes`.
  const candidates = checks.jobs['companion-candidates'];
  expect(candidates.uses).toBe('./.github/workflows/companion-artifacts.yml');
  expect(candidates.with).toBeUndefined();
  expect(candidates.secrets).toBeUndefined();
  expect(Object.keys(candidates).sort()).toEqual(['if', 'needs', 'uses']);
  const release = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/release-artifacts.yml', import.meta.url)).text()) as any;
  expect(release.jobs.companion.with.stage).toBe(true);
  expect(release.jobs.aggregate.needs).toContain('companion');
});
test('quota consumer graphs and native desktop CI select the existing Rust ownership suite', async () => {
  // Both quota consumers reach the owner's Rust suite: the companion tag for the agent, the native aggregate for the client.
  for (const target of ['#companion:test-rust', 'client-native:verify-native']) {
    expect(await plannedTargets(target)).toContain('account-usage:test-rust');
  }
  expect(await plannedTargets('#companion:test-rust')).toContain('agent:test-rust');
  const workflow = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/checks.yml', import.meta.url)).text()) as any;
  const desktop = workflow.jobs['native-desktop'];
  expect(desktop.strategy.matrix.os).toContain('windows-latest');
  const quota = desktop.steps.find((step: any) => step.run?.startsWith('bunx moon run account-usage:test-rust'));
  const targets = quota.run.trim().split(/\s+/).slice(3);
  expect(targets).toContain('account-usage:test-rust');
  expect(await plannedTargets(...targets)).toContain('account-usage:test-rust');
  // The workflow runs exactly the owner's task: moon resolves it to the Cargo test with every feature.
  const task = await moonTask('account-usage:test-rust');
  expect(commandLine(task)).toBe('cargo test --locked --all-features');
  const linux = workflow.jobs['native-linux'].steps.find((step: any) => step.name?.startsWith('Exercise owned companion transfer'));
  expect(linux.env.LAZYSH_TEST_AGENT_BIN).toBe('${{ github.workspace }}/target/release/lazysh-agent');
  const cases = linux.run.match(/cases=\(([^)]*)\)/)[1].trim().split(/\s+/);
  expect(cases).toContain('ssh::tests::openssh_account_usage_channel_cancellation_reaps_workers');
  expect(cases).toContain('ssh::tests::openssh_recorded_images_preserve_bytes_and_default_off');
  expect(linux.run).toContain('--list --ignored --exact');
}, 30_000);
test('candidate CLI refuses a publication directory and non-main staging fails before touching output', () => owned(async root => {
  for (const [mode, message] of [['check', 'candidate checks do not accept'], ['stage', 'trusted main build required']]) {
    const output = join(root, mode);
    const child = Bun.spawn([process.execPath, '.changeset/release-companion.ts', mode, 'linux-agent-x64', output], {
      cwd: new URL('../', import.meta.url).pathname,
      env: { ...process.env, GITHUB_REF: 'refs/pull/1/merge', GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: identity.sha },
      stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
    });
    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(status).not.toBe(0); expect(stderr).toContain(message);
    await expect(lstat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }
}));

test.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('source or staged mutation during native acceptance cannot preserve a passing digest', () => owned(async root => {
  for (const mutate of ['source', 'staged']) {
    const source = join(root, mutate); await writeFile(source, header('linux-agent-x64')); await chmod(source, 0o700);
    let revision = 0, events = 0;
    const mocked = spyOn(platform, 'native').mockImplementation(async (binary, args, env) => {
      if (args[0] === '--version') return `lazysh-agent ${identity.version}`;
      if (args[0] === 'licenses') return JSON.stringify(await companionNotices());
      if (args[0] === 'account-usage') return JSON.stringify({ schemaVersion: 1, state: 'ready', source: 'builtin', report: { entries: [] } });
      if (args[0] === 'settings') {
        if (args[1] === 'update') { if (Number(args[3]) !== revision) throw new Error('Owned stale revision'); revision++; }
        return JSON.stringify({ revision, transcriptDiscoveryEnabled: false, recordedUsageEnabled: false, deviceToolsEnabled: false });
      }
      if (args[0] === 'ingest') {
        events++; await mkdir(env!.LAZYSH_STATE_DIR!, { mode: 0o700, recursive: true });
        await writeFile(join(env!.LAZYSH_STATE_DIR!, 'events.sqlite3'), 'owned mock storage', { mode: 0o600 });
      }
      if (args[0] === 'snapshot') {
        await writeFile(mutate === 'source' ? source : binary, Buffer.concat([await readFile(source), Buffer.from('changed')]));
        return JSON.stringify({ schemaVersion: 1, sessions: [{ sessionId: 'release-owned', agent: 'Release fixture',
          state: events === 1 ? 'working' : 'done', summary: 'Owned companion acceptance', paneId: '%1', eventCount: events }] });
      }
      return '';
    });
    try { await expect(checkCompanionCopy('linux-agent-x64', source, identity.version)).rejects.toThrow('changed'); }
    finally { mocked.mockRestore(); }
  }
}));
test.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('packaged companion rejects altered legal bodies and missing built-in quota workers', () => owned(async root => {
  const source = join(root, 'source'); await writeFile(source, header('linux-agent-x64')); await chmod(source, 0o700);
  for (const failure of ['notice', 'worker']) {
    const mocked = spyOn(platform, 'native').mockImplementation(async (_binary, args) => {
      if (args[0] === '--version') return `lazysh-agent ${identity.version}`;
      if (args[0] === 'settings') return JSON.stringify({ revision: 0 });
      if (args[0] === 'licenses') {
        const legal = await companionNotices();
        if (failure === 'notice') legal.notices[0].text = legal.notices[0].text.slice(1);
        return JSON.stringify(legal);
      }
      if (args[0] === 'account-usage') return JSON.stringify({ schemaVersion: 1, state: 'unavailable', source: 'builtin', report: null });
      return '';
    });
    try { await expect(checkCompanionCopy('linux-agent-x64', source, identity.version)).rejects
      .toThrow(failure === 'notice' ? 'embedded third-party notices differ' : 'packaged built-in account usage failed'); }
    finally { mocked.mockRestore(); }
  }
}));
test('native tool stdin failure remains bounded and redacts input', async () => {
  await expect(platform.native(process.execPath, ['-e', 'process.exit(70)'], process.env, 1000, 'private-fixture-input'))
    .rejects.toThrow('Release validation failed:');
});
test('Windows candidate runs the owned app-update lifecycle cases as a gate', async () => {
  const workflow = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/companion-artifacts.yml', import.meta.url)).text()) as any;
  const step = workflow.jobs.binary.steps.find((item: any) => item.name === 'Exercise app-driven companion updates on Windows');
  expect(step.if).toBe("${{ !cancelled() && runner.os == 'Windows' }}");
  expect(step['continue-on-error']).toBeUndefined();
  expect(step.run).toContain('cargo test --release --locked');
  expect(step.run).toContain('--features update-test-endpoint --test app_update');
  for (const name of ['a_newer_app_updates_the_companion_once_however_many_connect_at_once','the_reply_comes_back_before_the_update_ends','off_and_notify_never_update_and_install_is_the_default','a_corrupted_download_is_refused_and_not_tried_again_for_the_same_app','an_update_that_does_not_come_up_is_rolled_back']) expect(step.run).toContain(name);
  expect(step.run).toContain('grep -Fx "$case_name: test"');
});
test.skipIf(!process.env.LAZYSH_TEST_COMPANION_BINARY)('actual final companion copy executes without a publication receipt or operator profile', async () => {
  const target = process.env.LAZYSH_TEST_COMPANION_TARGET as CompanionTarget;
  const binary = process.env.LAZYSH_TEST_COMPANION_BINARY!;
  const version = (await Bun.file(new URL('../package.json', import.meta.url)).json()).version;
  const before = await digestFile(binary);
  const verified = await checkCompanionCopy(target, binary, version);
  expect(verified).toEqual(before);
  expect(Object.keys(verified).sort()).toEqual(['bytes', 'sha256']);
  expect(await digestFile(binary)).toEqual(before);
  await owned(async root => {
    const prepared = await candidateCompanion(target, binary, version, root);
    expect(await readdir(root)).toEqual([process.platform === 'win32' ? 'lazysh-agent.exe' : 'lazysh-agent']);
    expect(await digestFile(prepared.binary)).toEqual(before);
    const rejected = Bun.spawn([process.execPath, '.changeset/release-companion.ts', 'verify', target, prepared.binary,
      'b'.repeat(64), String(before.bytes)], {
      cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
    });
    const [status, stderr] = await Promise.all([rejected.exited, new Response(rejected.stderr).text()]);
    expect(status).not.toBe(0); expect(stderr).toContain('staged bytes changed across native owner tests');
  });
});
