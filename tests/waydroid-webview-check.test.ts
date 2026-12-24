import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { project } from './support/gitFixture';

// The check runs against a stub waydroid whose "app launch" plays the guest: it asks the check's own server for the page and reports back.
// What a real renderer does is the runbook's job (docs/architecture/waydroid-lane.md).
const script = join(project, 'apps', 'client', 'bench', 'waydroid-webview-check.ts');
const root = await mkdtemp(join(tmpdir(), 'wwc-'));
afterAll(() => rm(root, { recursive: true, force: true }));

let runs = 0;
async function check(guest: string, options: { locked?: boolean; groups?: string[] } = {}) {
  const dir = join(root, `case-${runs++}`), lock = join(dir, 'lock');
  await mkdir(dir, { recursive: true });
  if (options.locked) await mkdir(lock);
  for (const name of options.groups ?? []) await mkdir(join(dir, 'cgroup', name), { recursive: true });
  const probe = Bun.serve({ port: 0, fetch: () => new Response() }), port = probe.port;
  probe.stop(true);
  await writeFile(join(dir, 'waydroid'), `#!/bin/sh
echo "$*" >> "${dir}/calls"
url=http://127.0.0.1:${port}
case "$1 $2" in
  'status ') [ ! -f "${dir}/running" ] || printf 'Session:\\tRUNNING\\nIP address:\\t192.168.240.112\\n' ;;
  'session start') touch "${dir}/running" ;;
  'session stop') rm "${dir}/running" ;;
  'app list') echo 'packageName: app.lazysh.webviewcheck' ;;
  'app launch') ${guest} ;;
esac
`);
  await chmod(join(dir, 'waydroid'), 0o755);
  const child = Bun.spawn([process.execPath, script, 'fixture.apk'], { stdout: 'pipe', stderr: 'pipe', env: {
    PATH: `${dir}:${process.env.PATH}`, LAZYSH_WAYDROID_LOCK: lock, LAZYSH_WAYDROID_HOST: '127.0.0.1', LAZYSH_WAYDROID_CHECK_PORT: String(port), LAZYSH_WAYDROID_BOOT_WAIT_S: '2', LAZYSH_WAYDROID_RELAUNCH_S: '0.2', LAZYSH_WAYDROID_CGROUP: join(dir, 'cgroup') } });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, stderr, result: stdout ? JSON.parse(stdout) : undefined, locked: existsSync(lock), running: existsSync(join(dir, 'running')), calls: await readFile(join(dir, 'calls'), 'utf8').catch(() => '') };
}
const reports = (query: string) => `curl -s "$url/" >/dev/null; curl -s "$url/script"; curl -s "$url/report?${query}"`;

describe('the Waydroid WebView attach check', () => {
  test('passes when a separate renderer drew the page colour, and leaves the guest as it found it', async () => {
    const run = await check(reports('copy=0&pixel=0c793f&separateRenderer=true'));
    expect({ code: run.code, drawn: run.result.drawn, fresh: run.result.freshSession, locked: run.locked, running: run.running }).toEqual({ code: 0, drawn: true, fresh: true, locked: false, running: false });
    expect(run.calls).toContain('app install fixture.apk');
  });

  test('says whether the guest could create its per-UID process groups', async () => {
    const drew = reports('copy=0&pixel=0b7a3e&separateRenderer=true');
    const [without, with_] = [await check(drew, { groups: ['init.scope'] }), await check(drew, { groups: ['uid_99000', 'uid_10127'] })];
    expect([without.result.processGroups, with_.result.processGroups]).toEqual([0, 2]);
    expect(without.stderr).toMatch(/no per-UID process groups/);
    expect(with_.stderr).not.toMatch(/process groups/);
  });

  test('launches again when a booting guest dropped the first launch', async () => {
    const run = await check(`if [ -f "$0.seen" ]; then ${reports('copy=0&pixel=0b7a3e&separateRenderer=true')}; else touch "$0.seen"; fi`);
    expect({ code: run.code, launches: run.result.launches }).toEqual({ code: 0, launches: 2 });
  });

  test.each([
    ['the renderer never attached', 'curl -s "$url/" >/dev/null', /did not attach/],
    ['the renderer ran the page but produced no frame', 'curl -s "$url/" >/dev/null; curl -s "$url/script"', /no frame was reported/],
    ['the window stayed blank', reports('copy=0&pixel=ffffff&separateRenderer=true'), /does not show a drawn page/],
    ['the renderer shares the app process', reports('copy=0&pixel=0b7a3e&separateRenderer=false'), /does not show a drawn page/],
    ['the guest never loads the page', ':', /never asked for the page/],
  ] as [string, string, RegExp][])('fails when %s', async (_name, guest, message) => {
    const run = await check(guest);
    expect({ code: run.code, drawn: run.result.drawn, locked: run.locked, running: run.running }).toEqual({ code: 1, drawn: false, locked: false, running: false });
    expect(run.stderr).toMatch(message);
  });

  test('does not touch the guest while another run holds the lane lock', async () => {
    const run = await check(':', { locked: true });
    expect({ code: run.code, calls: run.calls, locked: run.locked }).toEqual({ code: 6, calls: '', locked: true });
  });
});
