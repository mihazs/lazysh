import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Gradle 9.6.1 is the version the Android build pins; callers skip where this machine has no cached distribution or JDK.
const gradleRoot = join(homedir(), '.gradle/wrapper/dists/gradle-9.6.1-bin');
const gradle = existsSync(gradleRoot) ? (await readdir(gradleRoot)).map(d => join(gradleRoot, d, 'gradle-9.6.1/bin/gradle')).find(existsSync) : undefined;
const javaHome = process.env.JAVA_HOME;
export const gradleRunnable = Boolean(gradle && javaHome && existsSync(join(javaHome, 'bin/java')));

/** A Maven repository serving one POM and JAR; `answer(count)` may replace the nth response (1-based) with an error. */
export function repository(answer: (count: number) => Response | undefined = () => undefined) {
  const state = { requests: 0 };
  const server = Bun.serve({ port: 0, fetch(req) {
    const { pathname } = new URL(req.url);
    // Only t:a:1 requests count: other software on a shared machine probes local ports.
    if (!pathname.startsWith('/t/a/1/')) return new Response('', { status: 404 });
    state.requests++;
    const failure = answer(state.requests);
    if (failure) return failure;
    if (pathname.endsWith('.pom')) return new Response('<project><modelVersion>4.0.0</modelVersion><groupId>t</groupId><artifactId>a</artifactId><version>1</version></project>');
    if (pathname.endsWith('.jar')) return new Response(new Uint8Array([0x50, 0x4b, 5, 6, ...new Array(18).fill(0)]));
    return new Response('', { status: 404 });
  } });
  return { state, url: `http://127.0.0.1:${server.port}/`, stop: () => server.stop(true) };
}

/** Resolves t:a:1 with Gradle from the given `repositories` block; `home` holds extra files under GRADLE_USER_HOME. */
export async function resolveProbe(options: { repositories: string; properties?: string; home?: Record<string, string>; env?: Record<string, string> }) {
  const dir = await mkdtemp(join(tmpdir(), 'lazysh-gradle-probe-'));
  try {
    await mkdir(join(dir, 'home'));
    await writeFile(join(dir, 'settings.gradle'), 'rootProject.name="probe"\n');
    await writeFile(join(dir, 'build.gradle'), `repositories{${options.repositories}}
configurations{probe}
dependencies{probe 't:a:1'}
tasks.register('resolveProbe'){def files=configurations.probe;doLast{println 'RESOLVED '+files.files.size()}}\n`);
    if (options.properties) await writeFile(join(dir, 'gradle.properties'), options.properties);
    for (const [name, content] of Object.entries(options.home ?? {})) {
      await mkdir(join(dir, 'home', name, '..'), { recursive: true });
      await writeFile(join(dir, 'home', name), content);
    }
    const proc = Bun.spawn([gradle!, '--no-daemon', '--console=plain', '--project-dir', dir, '-g', join(dir, 'home'), 'resolveProbe'], { env: { ...process.env, JAVA_HOME: javaHome!, ...options.env }, stdout: 'pipe', stderr: 'pipe' });
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, out: out + err };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
