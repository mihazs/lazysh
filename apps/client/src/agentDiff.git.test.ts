import {execFileSync} from 'node:child_process';
import {mkdtempSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {fileChanges} from './agentDiff';
import {describeTool} from './agentToolCall';

it('reads Git-generated pure and edited renames without duplicating changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'lazysh-git-diff-'));
  const env: NodeJS.ProcessEnv = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty-config')};
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', `core.hooksPath=${join(root, 'no-hooks')}`, '-c', 'core.quotePath=true', ...args], {encoding: 'utf8', env});
  try {
    writeFileSync(join(root, 'empty-config'), '');
    git('init', '-q');
    writeFileSync(join(root, 'old name.txt'), 'same\n');
    writeFileSync(join(root, 'before.txt'), 'a\nb\nc\nd\ne\n');
    writeFileSync(join(root, 'space name.txt'), 'old\n');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    renameSync(join(root, 'old name.txt'), join(root, 'new café.txt'));
    renameSync(join(root, 'before.txt'), join(root, 'after café.txt'));
    writeFileSync(join(root, 'after café.txt'), 'a\nb\nc\nd\nchanged\n');
    writeFileSync(join(root, 'space name.txt'), 'new\n');
    git('add', '-A');
    const patch = git('diff', '--cached', '--find-renames', '--no-ext-diff');
    const changes = fileChanges(describeTool({name: 'patch', text: JSON.stringify({diff: patch})}));
    expect(changes.map(({op, from, path, added, removed}) => ({op, from, path, added, removed}))).toEqual([
      {op: 'rename', from: 'before.txt', path: 'after café.txt', added: 1, removed: 1},
      {op: 'rename', from: 'old name.txt', path: 'new café.txt', added: 0, removed: 0},
      {op: 'edit', from: undefined, path: 'space name.txt', added: 1, removed: 1},
    ]);
  } finally {rmSync(root, {recursive: true, force: true});}
});

it('refuses incomplete and invalid rename-only metadata', () => {
  const changes = (patch: string) => fileChanges(describeTool({name: 'patch', text: JSON.stringify({diff: patch})}));
  expect(changes('diff --git a/a b/b\nsimilarity index 100%\nrename from a\n')).toEqual([]);
  expect(changes('diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to "bad\\777"\n')).toEqual([]);
  expect(changes('diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename from c\nrename to b\n')).toEqual([]);
  expect(changes('diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to "\\357\\273\\277x"\n')[0].path).toBe('\uFEFFx');
});
