import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", ".github", "scripts", "local-case-inventory.sh");

// The script's own lists, as the compiled test binary would print them for one platform.
function lists(os: string) {
  const text = readFileSync(script, "utf8");
  const [, shared, windows, other, skipped] = text.match(/\ncases=\(\n([\s\S]*?)\)\n[\s\S]*?cases\+=\(\n([\s\S]*?)\)\nelse\n[\s\S]*?cases\+=\(\n([\s\S]*?)\)\n  skipped=\(\n([\s\S]*?)\)\nfi/)!;
  const names = (block: string) => block.trim().split(/\s+/);
  return { cases: names(`${shared} ${os === "Windows" ? windows : other}`), skipped: os === "Windows" ? [] : names(skipped!) };
}

function run(os: string, listed: string[], ignored: string[] = []) {
  const directory = mkdtempSync(join(tmpdir(), "local-cases-"));
  const lines = (names: string[]) => names.map(name => `echo '${name}: test'\n`).join("");
  writeFileSync(join(directory, "cargo"), `#!/bin/sh\ncase " $* " in\n*" --ignored "*)\n:\n${lines(ignored)};;\n*)\n:\n${lines(listed)};;\nesac\n`);
  chmodSync(join(directory, "cargo"), 0o755);
  const result = Bun.spawnSync(["bash", script], { env: { ...process.env, RUNNER_OS: os, PATH: `${directory}:${process.env.PATH}` } });
  rmSync(directory, { recursive: true });
  return { code: result.exitCode, output: result.stdout.toString() };
}

for (const os of ["Linux", "Windows"]) {
  test(`${os} accepts its full inventory and names a renamed or newly ignored case`, () => {
    const { cases, skipped } = lists(os);
    expect(run(os, cases, skipped).code).toBe(0);
    const renamed = run(os, [...cases.slice(1), "host::tests::local::renamed"], skipped);
    expect(renamed.code).not.toBe(0);
    expect(renamed.output).toContain(`-${cases[0]}`);
    const ignored = run(os, cases, [...skipped, cases[0]!]);
    expect(ignored.code).not.toBe(0);
    expect(ignored.output).toContain(`+${cases[0]}`);
  });
}
