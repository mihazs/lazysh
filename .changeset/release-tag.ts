import { createHash } from 'node:crypto';
import { appendFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { androidVersionCode, verifyRelease } from './bun-lock';

export type ReleasePolicy = {
  enabled: boolean;
  fossPushAccepted: boolean;
  officialSubmissionPrerequisitesAccepted: boolean;
  recipeSha256: string;
  initialPublication: { version: string; ancestor: string };
};
export type Candidate = { sha: string; version: string; versionCode: number; tag: string };
function requireGate(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Release gate: ${message}`);
}
export function releaseEnabled(policy: ReleasePolicy) {
  return policy.enabled === true;
}
export function candidate(input: {
  sha: string; ref: string; event: string; version: string; parentVersion: string; pending: string[];
}): Candidate {
  requireGate(input.ref === 'refs/heads/main' && ['push', 'workflow_dispatch'].includes(input.event), 'main event required');
  requireGate(/^[a-f0-9]{40}$/.test(input.sha), 'exact commit required');
  const versionCode = androidVersionCode(input.version);
  const previousCode = androidVersionCode(input.parentVersion);
  requireGate(Bun.semver.order(input.version, input.parentVersion) > 0 && versionCode > previousCode,
    'stable version transition from first parent required');
  requireGate(input.pending.every(fragment => fragment === '---\n---\n'), 'pending Changesets');
  return { sha: input.sha, version: input.version, versionCode, tag: `v${input.version}` };
}

// Initial publication is explicit, prospective and source-bound; it never consumes Changesets.
export function initialCandidate(input: Parameters<typeof candidate>[0], policy: ReleasePolicy,
  expectedSha: string, ancestors: string[]): Candidate {
  requireGate(input.ref === 'refs/heads/main' && input.event === 'workflow_dispatch', 'initial main dispatch required');
  requireGate(/^[a-f0-9]{40}$/.exec(input.sha)?.[0] === input.sha && expectedSha === input.sha, 'initial exact source acknowledgement required');
  requireGate(policy.initialPublication?.version === input.version, 'initial version not allowlisted');
  const anchor = policy.initialPublication?.ancestor;
  requireGate(typeof anchor === 'string' && /^[a-f0-9]{40}$/.exec(anchor)?.[0] === anchor
    && input.sha !== anchor && ancestors[0] === input.sha && ancestors.slice(1).includes(anchor),
    'initial source must follow allowlisted first-parent ancestor');
  return { sha: input.sha, version: input.version, versionCode: androidVersionCode(input.version), tag: `v${input.version}` };
}

function reviewedRecipe(template: string, policy: ReleasePolicy) {
  requireGate(createHash('sha256').update(template).digest('hex') === policy.recipeSha256, 'unreviewed recipe template');
  const before = Bun.YAML.parse(template) as any;
  requireGate(before.Builds?.length === 1 && before.AutoUpdateMode === 'None'
    && before.UpdateCheckMode === 'None', 'manual single-build recipe required');
  return before;
}
export function candidateRecipe(template: string, policy: ReleasePolicy, next: Candidate) {
  const before = reviewedRecipe(template, policy);
  const substitute = (text: string, pattern: RegExp, value: string) => {
    requireGate([...text.matchAll(pattern)].length === 1, 'ambiguous recipe selector');
    return text.replace(pattern, value);
  };
  let result = substitute(template, /^    commit: [a-f0-9]{40}$/gm, `    commit: ${next.sha}`);
  for (const [field, value] of [['versionName', next.version], ['versionCode', String(next.versionCode)]]) {
    result = substitute(result, new RegExp(`^  - ${field}: .+$|^    ${field}: .+$`, 'gm'),
      `${field === 'versionName' ? '  - ' : '    '}${field}: ${value}`);
  }
  result = substitute(result, /^CurrentVersion: .+$/gm, `CurrentVersion: ${next.version}`);
  result = substitute(result, /^CurrentVersionCode: .+$/gm, `CurrentVersionCode: ${next.versionCode}`);
  const after = Bun.YAML.parse(result) as any;
  requireGate(after.Builds[0].commit === next.sha && after.Builds[0].versionName === next.version
    && after.Builds[0].versionCode === next.versionCode, 'candidate source selectors mismatch');
  const selectorsRemoved = (data: any) => {
    const copy = structuredClone(data);
    delete copy.CurrentVersion;
    delete copy.CurrentVersionCode;
    for (const key of ['commit', 'versionName', 'versionCode']) delete copy.Builds[0][key];
    return JSON.stringify(copy);
  };
  requireGate(selectorsRemoved(before) === selectorsRemoved(after), 'build recipe changed');
  return result;
}

export function requireCleanSourceScan(data: any, versionCode: string) {
  requireGate(/^[1-9]\d*$/.test(versionCode), 'invalid scan version');
  const receipt = data?.['app.lazysh.client']?.[versionCode];
  requireGate(receipt && Array.isArray(receipt.errors) && receipt.errors.length === 0,
    'missing or failed candidate source scan');
}

// GitHub reports a refused write as a bare 403; keep only its message and request id, bounded and
// free of tokens and control characters (a newline could otherwise forge a workflow command).
export async function describeFailure(response: Response) {
  const message = String(await response.clone().json().then((data: any) => data?.message, () => '') ?? '')
    .replace(/(?:gh[a-z]_|github_pat_)\w+/g, '[redacted]').replace(/[^\x20-\x7e]/g, ' ').slice(0, 200);
  const request = (response.headers.get('x-github-request-id') ?? '').replace(/[^\w:-]/g, '').slice(0, 64);
  return `HTTP ${response.status}${message ? `: ${message}` : ''}${request ? `; request ${request}` : ''}${
    response.status === 403 ? '; see docs/release-tag-gate.md, Ref writes and workflow files' : ''}`;
}

// The reservation branch lets this token write refs once main's workflow files have moved on
// (docs/release-tag-gate.md, Ref writes and workflow files).
export const reservationRef = (next: Candidate) => `heads/release-candidate/${next.sha}`;

// Never update/delete refs: concurrent creation can only converge on this exact commit.
async function createExactRef(next: Candidate, name: string, label: string,
  request: (path: string, body?: unknown) => Promise<Response>, admitMain: (sha: string) => Promise<void>) {
  requireGate(/^[a-f0-9]{40}$/.test(next.sha) && next.tag === `v${next.version}`
    && next.versionCode === androidVersionCode(next.version), 'invalid tag candidate');
  const main = await request('git/ref/heads/main');
  requireGate(main.ok, 'main unavailable');
  const current = (await main.json() as any).object?.sha;
  requireGate(typeof current === 'string' && /^[a-f0-9]{40}$/.exec(current)?.[0] === current, 'invalid main identity');
  await admitMain(current);
  const path = `git/ref/${name}`;
  const sameCommit = async (response: Response) => {
    requireGate(response.ok, `cannot read ${label}`);
    const data = await response.json() as any;
    requireGate(data.ref === `refs/${name}` && data.object?.type === 'commit'
      && data.object.sha === next.sha, `${label} collision`);
    return 'existing';
  };
  const existing = await request(path);
  if (existing.ok) return sameCommit(existing);
  requireGate(existing.status === 404, `cannot inspect ${label} (${await describeFailure(existing)})`);
  const created = await request('git/refs', { ref: `refs/${name}`, sha: next.sha });
  if (created.status === 422) return sameCommit(await request(path));
  requireGate(created.status === 201, `${label} creation failed (${await describeFailure(created)})`);
  await sameCommit(created);
  return 'created';
}
const mainAdmission = (next: Candidate) => async (sha: string) => {
  requireGate(sha === next.sha, 'main advanced or unavailable');
};
export async function createStableTag(next: Candidate, policy: ReleasePolicy, buildResult: string,
  request: (path: string, body?: unknown) => Promise<Response>, admitMain = mainAdmission(next)) {
  requireGate(releaseEnabled(policy), 'automatic tags disabled');
  requireGate(buildResult === 'success', 'successful source build and scans required');
  return createExactRef(next, `tags/${next.tag}`, 'tag', request, admitMain);
}
export async function reserveCandidate(next: Candidate, policy: ReleasePolicy,
  request: (path: string, body?: unknown) => Promise<Response>, admitMain = mainAdmission(next)) {
  requireGate(releaseEnabled(policy), 'automatic tags disabled');
  return createExactRef(next, reservationRef(next), 'reservation', request, admitMain);
}

// Main may advance to later versions while this exact verified candidate builds.
// Admit only bounded first-parent ancestry; never execute newer checkout code.
export async function requireCurrentRelease(root: string, next: Candidate, main: string) {
  requireGate(/^[a-f0-9]{40}$/.exec(main)?.[0] === main, 'invalid main identity');
  const git = (args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    requireGate(result.exitCode === 0, 'cannot inspect current main');
    return result.stdout.toString().trim();
  };
  git(['fetch', '--no-tags', 'origin', main]);
  const ancestors = git(['rev-list', '--first-parent', '--max-count=4097', main]).split('\n');
  requireGate(ancestors.includes(next.sha), 'candidate is not a bounded first-parent ancestor of main');
}

export async function currentCandidate(root: string, skipUnchanged = false) {
  const git = (args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    requireGate(result.exitCode === 0, 'cannot resolve candidate history');
    return result.stdout.toString().trim();
  };
  requireGate(git(['rev-parse', 'HEAD']) === process.env.GITHUB_SHA, 'checkout differs from event');
  await verifyRelease(root);
  const version = (await Bun.file(join(root, 'package.json')).json()).version;
  const parentVersion = JSON.parse(git(['show', 'HEAD^:package.json'])).version;
  const initial = process.env.LAZYSH_RELEASE_INITIAL ?? '';
  requireGate(['', 'false', 'true'].includes(initial), 'invalid initial publication selection');
  const expectedSha = process.env.LAZYSH_RELEASE_EXPECTED_SHA ?? '';
  requireGate(initial === 'true' || expectedSha === '', 'source acknowledgement requires initial publication');
  const input = { sha: process.env.GITHUB_SHA!, ref: process.env.GITHUB_REF!, event: process.env.GITHUB_EVENT_NAME!,
    version, parentVersion, pending: [] as string[] };
  if (initial === 'true') {
    const policy: ReleasePolicy = await Bun.file(join(root, '.changeset/release-policy.json')).json();
    return initialCandidate(input, policy, expectedSha, git(['rev-list', '--first-parent', '--max-count=4097', 'HEAD']).split('\n'));
  }
  if (skipUnchanged && version === parentVersion) return null;
  const directory = join(root, '.changeset');
  const fragments = (await readdir(directory)).filter(name => name.endsWith('.md') && name !== 'README.md');
  const pending = await Promise.all(fragments.map(name => Bun.file(join(directory, name)).text()));
  return candidate({ ...input, pending });
}

if (import.meta.main) {
  const root = process.cwd();
  const policy: ReleasePolicy = await Bun.file(join(root, '.changeset/release-policy.json')).json();
  const output = async (key: string, value: string) => {
    requireGate(process.env.GITHUB_OUTPUT, 'GitHub output required');
    await appendFile(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  };
  const early = ['prepare', 'reserve'].includes(process.argv[2]);
  if (!releaseEnabled(policy)) {
    requireGate(early, 'automatic tags disabled');
    if (process.argv[2] === 'prepare') await output('enabled', 'false');
    console.log('GitHub release publication disabled by policy.');
  } else if (process.argv[2] === 'scan') {
    requireCleanSourceScan(await Bun.file(process.argv[3]).json(), process.argv[4]);
  } else if (process.argv[2] === 'provision') {
    const data = reviewedRecipe(await Bun.file(join(root, 'fdroid/metadata/app.lazysh.client.yml')).text(), policy);
    requireGate(Array.isArray(data.Builds[0].sudo) && data.Builds[0].sudo.every((value: unknown) => typeof value === 'string'),
      'missing reviewed provisioning');
    console.log(data.Builds[0].sudo.join('\n'));
  } else {
    const next = await currentCandidate(root, early);
    if (!next) {
      if (process.argv[2] === 'prepare') await output('enabled', 'false');
      console.log('No version transition; no release build required.');
      process.exit(0);
    }
    if (process.argv[2] === 'prepare') {
      const directory = process.env.LAZYSH_RELEASE_DIRECTORY;
      requireGate(directory, 'private output directory required');
      await mkdir(join(directory, 'metadata'), { recursive: true });
      const recipe = candidateRecipe(await Bun.file(join(root, 'fdroid/metadata/app.lazysh.client.yml')).text(), policy, next);
      await Bun.write(join(directory, 'metadata/app.lazysh.client.yml'), recipe);
      await output('enabled', 'true');
      await output('versionCode', String(next.versionCode));
    } else {
      requireGate(['tag', 'reserve'].includes(process.argv[2]) && process.env.GH_TOKEN, 'tag command requires authentication');
      requireGate(process.env.GITHUB_REPOSITORY === 'mihazs/lazysh', 'unexpected repository');
      const request = (path: string, body?: unknown) => fetch(`https://api.github.com/repos/mihazs/lazysh/${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const admit = (sha: string) => requireCurrentRelease(root, next, sha);
      console.log(process.argv[2] === 'reserve' ? await reserveCandidate(next, policy, request, admit)
        : await createStableTag(next, policy, process.env.LAZYSH_RELEASE_BUILD_RESULT ?? '', request, admit));
    }
  }
}
