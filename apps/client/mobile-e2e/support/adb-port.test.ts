import {expect, test} from 'bun:test';
import {join} from 'node:path';

const client = join(import.meta.dir, '..', '..');

/** Import the real worker configuration without starting Appium or connecting a device. */
async function load(port?: string, socket?: string) {
  const env: NodeJS.ProcessEnv = {...process.env, ANDROID_SERIAL: 'owned-test:5555', ANDROID_HOME: '/owned-test-sdk'};
  for (const key of Object.keys(env)) if (key.startsWith('HERDR_') || key === 'TMUX' || key === 'TMUX_PANE') delete env[key];
  delete env.ANDROID_ADB_SERVER_PORT;
  delete env.ADB_SERVER_SOCKET;
  delete env.LAZYSH_E2E_APK;
  if (port !== undefined) env.ANDROID_ADB_SERVER_PORT = port;
  if (socket !== undefined) env.ADB_SERVER_SOCKET = socket;
  const run = Bun.spawn(['bun', '-e', `import('./mobile-e2e/wdio.android.conf.ts').then(({config}) => console.log(JSON.stringify(config.capabilities[0]['appium:adbPort'] ?? null)))`], {
    cwd: client, env, stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return {out: out.trim(), err, code};
}

test('Appium uses the configured private ADB port and rejects invalid values before launch', async () => {
  const standard = await load();
  expect({code: standard.code, out: standard.out}).toEqual({code: 0, out: 'null'});
  for (const port of ['1', '5508', '65535']) {
    const owned = await load(port);
    expect({code: owned.code, out: owned.out}).toEqual({code: 0, out: port});
  }
  for (const port of ['', '0', '65536', '3.5', ' 5508', '+5508', '05508']) {
    const result = await load(port);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('ANDROID_ADB_SERVER_PORT');
  }
  for (const port of [undefined, '5508']) {
    const socket = await load(port, 'tcp:127.0.0.1:5509');
    expect(socket.code).not.toBe(0);
    expect(socket.err).toContain('ADB_SERVER_SOCKET');
  }
}, 30_000);
