import { basename, join, resolve } from 'node:path';
import { splitFragment, summaryProblems } from './changelog-model.mjs';

type Problem = { line: number; message: string };
const bumps = ['major', 'minor', 'patch'];

/** The line-numbered problems of one Changesets fragment; an empty fragment (no packages) needs no summary. */
export function fragmentProblems(content: string): Problem[] {
  const parts = splitFragment(content);
  if (!parts) return [{ line: 1, message: 'the fragment must start with a "---" frontmatter block naming the packages and their bumps' }];
  const problems: Problem[] = [];
  parts.header.forEach((line, index) => {
    const entry = /^"([^"]+)": (\w+)$/.exec(line.trim());
    if (!entry || !bumps.includes(entry[2])) {
      problems.push({ line: index + 2, message: `expected "package-name": ${bumps.join('|')}, found "${line}"` });
    }
  });
  if (parts.header.length === 0 || problems.length) return problems;
  if (!parts.summary.trim()) return [{ line: content.split('\n').length, message: 'the fragment has no summary' }];
  return summaryProblems(parts.summary).map(problem => ({ line: problem.line + parts.lineOffset, message: problem.message }));
}

/** The `name` of every workspace package, from the root package.json `workspaces` globs: the set `changeset status` accepts. */
export async function workspacePackageNames(root = resolve(import.meta.dir, '..')): Promise<string[]> {
  const { workspaces = [] } = await Bun.file(join(root, 'package.json')).json();
  const names: string[] = [];
  for (const pattern of workspaces) {
    for await (const manifest of new Bun.Glob(`${pattern}/package.json`).scan({ cwd: root })) names.push((await Bun.file(join(root, manifest)).json()).name);
  }
  return names.filter(Boolean).sort();
}

const slug = (name: string) => name.replace(/^@/, '').replace('/', '-');
const unscoped = (name: string) => name.split('/').pop();

/** Problems for every package a fragment names that is not a workspace package; `changeset status` rejects those only after the merge. */
export function unknownPackageProblems(content: string, names: string[]): Problem[] {
  return (splitFragment(content)?.header ?? []).flatMap((line, index) => {
    const name = /^"([^"]+)":/.exec(line.trim())?.[1];
    if (!name || names.includes(name)) return [];
    const guess = names.find(known => slug(known) === slug(name) || unscoped(known) === unscoped(name));
    return [{ line: index + 2, message: `"${name}" is not a workspace package${guess ? `; did you mean "${guess}"?` : ''} Valid names: ${names.join(', ')}` }];
  });
}

/** `path:line: message` for each problem in the fragments; `format: false` checks only the package names, which legacy fragments on main still satisfy. */
export async function lintFragments(paths: string[], names: string[], { format = true } = {}): Promise<string[]> {
  const lines: string[] = [];
  for (const path of paths.filter(path => basename(path) !== 'README.md')) {
    const content = await Bun.file(path).text();
    const problems = [...(format ? fragmentProblems(content) : []), ...unknownPackageProblems(content, names)];
    lines.push(...problems.map(problem => `${path}:${problem.line}: ${problem.message}`));
  }
  return lines;
}

if (import.meta.main) {
  const lines = await lintFragments(process.argv.slice(2), await workspacePackageNames());
  if (lines.length) {
    console.error(lines.join('\n'));
    console.error('A changeset summary starts with "type(scope): one-sentence headline", then an optional blank line and details. See CONTRIBUTING.md, "Changelog entries".');
    process.exit(1);
  }
}
