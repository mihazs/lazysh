// Does a sandboxed WebView renderer attach and draw in the Waydroid guest (#2552)? Needs no adb authorisation and no root: it installs the
// throwaway host app (bench/android-webview) with "waydroid app install", launches it, and waits for the page it serves to report back.
//
// Usage: bun waydroid-webview-check.ts <apk> [package]   (a Wayland session and the active waydroid-container service; runbook: docs/architecture/waydroid-lane.md)
// Exit: 0 drawn, 1 not drawn in time, 2 usage, 6 the lane lock is held, 7 the session did not start.
import { mkdirSync, readdirSync, rmdirSync } from 'node:fs';

const DEFAULT_PACKAGE = 'app.lazysh.webviewcheck';
const COLOUR = '0b7a3e';
export const PAGE = `<!doctype html><meta name="viewport" content="width=device-width"><body style="background:#${COLOUR};height:100vh;margin:0">
<script>fetch('/script'); requestAnimationFrame(() => requestAnimationFrame(() => { document.title = 'drawn'; }));</script>`;

const env = (name: string, fallback: string) => process.env[name] ?? fallback;
const say = (text: string) => console.error(`waydroid-webview-check: ${text}`);
/** The output of one waydroid command; async, because the page server has to answer while the guest is being driven. */
// The timeout: a waydroid command has been seen to hang on a loaded host.
const waydroid = async (...args: string[]) => new Response(Bun.spawn(['waydroid', ...args], { stderr: 'ignore', timeout: 60_000 }).stdout).text();
const running = async () => /^Session:\s*RUNNING[\s\S]*^IP address:\s*\d/m.test(await waydroid('status'));

/** What the app reported holds up: a separate renderer process, and the pixel read back from its window is the page's colour (up to colour management). */
export const drawn = (report: Record<string, string>) => report.copy === '0' && report.separateRenderer === 'true'
  && [0, 2, 4].every(i => Math.abs(parseInt((report.pixel ?? '').slice(i, i + 2), 16) - parseInt(COLOUR.slice(i, i + 2), 16)) <= 8);

/** Android's per-UID process groups, seen from the host: none while the guest's cgroup mount is read-only. Null when there is nothing to read. */
function processGroups() {
  try { return readdirSync(env('LAZYSH_WAYDROID_CGROUP', '/sys/fs/cgroup/lxc.payload.waydroid')).filter(name => name.startsWith('uid_')).length; } catch { return null; }
}

async function until(seconds: number, ready: () => boolean | Promise<boolean>) {
  for (const end = Date.now() + seconds * 1000; !await ready(); await Bun.sleep(500)) if (Date.now() > end) return false;
  return true;
}

async function check(apk: string, id: string) {
  const wait = Number(env('LAZYSH_WAYDROID_BOOT_WAIT_S', '120'));
  const relaunch = Number(env('LAZYSH_WAYDROID_RELAUNCH_S', '10'));
  const lock = env('LAZYSH_WAYDROID_LOCK', '/tmp/lazysh-waydroid-lane.lock');
  try { mkdirSync(lock); } catch { say(`the Waydroid lane lock ${lock} is held by another run`); return 6; }
  let started = false, server: ReturnType<typeof Bun.serve> | undefined;
  const release = () => {
    if (started) Bun.spawnSync(['waydroid', 'session', 'stop']);
    rmdirSync(lock);
  };
  const interrupted = () => { release(); process.exit(130); };
  process.once('SIGINT', interrupted).once('SIGTERM', interrupted);
  try {
    if (!await running()) {
      started = true;
      Bun.spawn(['waydroid', 'session', 'start'], { stdout: 'ignore', stderr: 'inherit' }).unref();
      if (!await until(wait, running)) { say(`the Waydroid session did not start within ${wait}s`); return 7; }
    }
    let requested = false, scriptRan = false, report: Record<string, string> | undefined;
    server = Bun.serve({ // the bridge address exists only once the session runs
      hostname: env('LAZYSH_WAYDROID_HOST', '192.168.240.1'), port: Number(env('LAZYSH_WAYDROID_CHECK_PORT', '8765')),
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/script') scriptRan = true;
        if (url.pathname === '/report') report = Object.fromEntries(url.searchParams);
        if (url.pathname !== '/') return new Response(null, { status: 204 });
        requested = true;
        return new Response(PAGE, { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } });
      },
    });
    // Every build signs with its own key, so an earlier copy is removed first; a guest may refuse that (the package argument is the way
    // around). Installing is retried while Android is still booting.
    await waydroid('app', 'remove', id);
    const installed = await until(wait, async () => {
      await waydroid('app', 'install', apk);
      return (await waydroid('app', 'list')).split('\n').includes(`packageName: ${id}`);
    });
    if (!installed) { say(`${apk} did not install within ${wait}s`); return 1; }
    // A guest that is still booting drops the launch without saying so: it is repeated until the page is asked for.
    const from = Date.now();
    let launches = 0, launched = 0;
    await until(wait, async () => {
      if (!requested && Date.now() - launched > relaunch * 1000) { await waydroid('app', 'launch', id); launched = Date.now(); launches++; }
      return report !== undefined;
    });
    const passed = report !== undefined && drawn(report), groups = processGroups();
    if (groups === 0) say('the guest created no per-UID process groups (a read-only /sys/fs/cgroup in the guest does that): see the runbook');
    console.log(JSON.stringify({ drawn: passed, freshSession: started, pageRequested: requested, scriptRan, launches, processGroups: groups, seconds: (Date.now() - from) / 1000, report: report ?? null }));
    if (!passed) say(!requested ? `the guest never asked for the page: no launch reached the app, or an older copy of ${id} under another key is still installed (pass another package)` : !scriptRan ? 'the page was requested but its script never ran: the renderer did not attach (waydroid logcat, as root)' : !report ? 'the renderer ran the page but no frame was reported' : 'the report does not show a drawn page');
    return passed ? 0 : 1;
  } finally {
    server?.stop(true);
    await waydroid('app', 'remove', id);
    release();
  }
}

if (import.meta.main) {
  const [apk, id = DEFAULT_PACKAGE] = process.argv.slice(2);
  if (!apk) { say('usage: waydroid-webview-check.ts <apk> [package]'); process.exit(2); }
  process.exit(await check(apk, id));
}
