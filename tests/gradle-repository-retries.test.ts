import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gradleRunnable, repository, resolveProbe } from './support/gradleProbe';

const propsFile = join(import.meta.dir, '../apps/client/src-tauri/gen/android/gradle.properties');
const throttled = 3;

/** Serves one POM and JAR, answering 429 to the first `throttled` requests; returns Gradle's outcome and the request count. */
async function resolve(withRepoProperties: boolean) {
  const repo = repository(count => count <= throttled ? new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '1' } }) : undefined);
  try {
    const lines = (await readFile(propsFile, 'utf8')).split('\n').filter(l => l.startsWith('systemProp.org.gradle.internal.repository.'));
    const result = await resolveProbe({ repositories: `maven{url='${repo.url}';allowInsecureProtocol=true}`, properties: withRepoProperties ? lines.join('\n') + '\n' : undefined });
    return { ...result, requests: repo.state.requests };
  } finally { repo.stop(); }
}

test.skipIf(!gradleRunnable)('Gradle with the checked-in repository properties rides out a short 429 burst, and defaults do not', async () => {
  const control = await resolve(false);
  expect(control.code).not.toBe(0);
  expect(control.out).toContain('429');
  expect(control.requests).toBe(throttled);

  const configured = await resolve(true);
  expect(configured.out).toContain('RESOLVED 1');
  expect(configured.code).toBe(0);
  expect(configured.requests).toBeGreaterThan(throttled);
}, 180_000);
