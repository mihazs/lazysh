import { expect, test } from 'bun:test';
import { document, evaluate } from './support/workflowGraph';

const osc52 = 'Exercise tmux, Zellij and Herdr copies reaching the device clipboard through OSC 52 consent';

test('native Linux installs the pinned rmux before the GUI suite needs it', async () => {
  const { steps } = (await document('.github/workflows/checks.yml')).jobs['native-linux'];
  const install = steps.findIndex((step: any) => String(step.run).includes('LAZYSH_TEST_RMUX='));
  const gui = steps.findIndex((step: any) => step.id === 'native-gui');
  expect(install).toBeGreaterThanOrEqual(0);
  expect(gui).toBeGreaterThan(install);
});

test('stock Herdr Chat GUI runs after the verified same-run executable is available', async () => {
  const { steps } = (await document('.github/workflows/checks.yml')).jobs['native-linux'];
  const verified = steps.findIndex((step: any) => step.name === 'Verify same-run stock Herdr');
  const gui = steps.findIndex((step: any) => step.name === 'Exercise confirmed Chat input in the native GUI against stock Herdr');
  expect(verified).toBeGreaterThanOrEqual(0);
  expect(gui).toBeGreaterThan(verified);
  expect(steps[gui].env.LAZYSH_TEST_HERDR_STOCK).toContain('lazysh-stock-herdr/herdr');
  expect(steps[gui].run).toContain('test -x "$LAZYSH_TEST_HERDR_STOCK"');
});

/** Which steps run: a condition without a status function carries an implicit success(), so an earlier failure skips it. */
function ran(steps: any[], earlierFailure: boolean) {
  const outcomes: Record<string, { outcome: string }> = {};
  return steps.filter(step => {
    const condition = String(step.if ?? '');
    const runs = (!earlierFailure || /\b(always|cancelled|failure)\(\)/.test(condition))
      && (step.if === undefined || Boolean(evaluate(step.if, { steps: outcomes })));
    if (step.id) outcomes[step.id] = { outcome: runs ? 'success' : 'skipped' };
    return runs;
  });
}

test('the OSC 52 clipboard step of native-linux-runtimes runs exactly when its Playwright browser was installed', async () => {
  const { steps } = (await document('.github/workflows/checks.yml')).jobs['native-linux-runtimes'];
  const installs = (earlierFailure: boolean) => ran(steps, earlierFailure).filter(step => String(step.run).includes('playwright install')).length;
  const exercised = (earlierFailure: boolean) => ran(steps, earlierFailure).some(step => step.name === osc52);
  expect([installs(false), exercised(false)]).toEqual([1, true]);
  expect([installs(true), exercised(true)]).toEqual([0, false]);
  // The steps that need no browser still report after an earlier failure.
  expect(ran(steps, true).length).toBeGreaterThan(10);
});

test('native-android-terminal-core uploads the x86_64 APKs for the Waydroid lane after a failed or passed emulator run, not after a cancel', async () => {
  const { steps } = (await document('.github/workflows/checks.yml')).jobs['native-android-terminal-core'];
  const uploads = (status: { success?: boolean; cancelled?: boolean }) => steps
    .filter(step => step.uses?.startsWith('actions/upload-artifact@') && (status.cancelled ? false : step.if === undefined ? status.success : evaluate(step.if, {})))
    .map(step => step.with.name);
  expect(uploads({ success: true })).toContain('lazysh-android-debug-x86_64');
  expect(uploads({ success: false })).toContain('lazysh-android-debug-x86_64');
  expect(uploads({ cancelled: true })).toEqual([]);
  const upload = steps.find(step => step.with?.name === 'lazysh-android-debug-x86_64');
  expect(upload.with['if-no-files-found']).toBe('error');
  expect(upload.with['retention-days']).toBe(7);
});

/** The release an rmux install step resolves to, and the releases its pin table accepts. */
function rmuxInstall(job: any) {
  const step = job.steps.find((candidate: any) => String(candidate.run).includes('LAZYSH_TEST_RMUX='));
  const release = step.env?.LAZYSH_RMUX_FIXTURE_RELEASE ?? job.env?.LAZYSH_RMUX_FIXTURE_RELEASE ?? String(step.run).match(/LAZYSH_RMUX_FIXTURE_RELEASE:-([0-9.]+)/)![1];
  return { release, pinned: [...String(step.run).matchAll(/^\s+([0-9]+\.[0-9]+\.[0-9]+)\)$/gm)].map(match => match[1]) };
}

test('the Android rmux job installs rmux 0.11.0 for Jump To while the tmux job keeps 0.10.0, and each release is pinned', async () => {
  const { jobs } = await document('.github/workflows/checks.yml');
  const rmux = rmuxInstall(jobs['native-android-terminal-rmux']);
  const tmux = rmuxInstall(jobs['native-android-tmux']);
  expect([rmux.release, tmux.release]).toEqual(['0.11.0', '0.10.0']);
  expect(rmux.pinned).toContain(rmux.release);
  expect(tmux.pinned).toContain(tmux.release);
});
