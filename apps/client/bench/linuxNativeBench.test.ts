import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Measurement } from './androidEvidence';
import { expectedCursor, fold } from './linuxNativeBench';
import { fullScreenRedraw, plainText } from './workloads';

const linux = process.platform === 'linux' && spawnSync('python3', ['--version']).status === 0;

// Plays the terminal on the other side of a real PTY: reads what the agent writes and answers its cursor reports.
const TERMINAL = `
import json, os, pty, select, sys, time
agent, directory, payload = sys.argv[1:4]
pid, master = pty.fork()
if pid == 0:
    os.execvp("python3", ["python3", "-I", agent, directory])
seen = bytearray()
def pump(until):
    deadline = time.monotonic() + 20
    answered = seen.count(b"\\x1b[6n")
    while not until():
        assert time.monotonic() < deadline, "no answer from the agent"
        if select.select([master], [], [], 0.01)[0]:
            seen.extend(os.read(master, 65536))
            while answered < seen.count(b"\\x1b[6n"):
                os.write(master, b"\\x1b[7;3R")
                answered += 1
fifo = os.path.join(directory, "cmd.%d" % pid)
pump(lambda: os.path.exists(os.path.join(directory, "agents")))
out = os.path.join(directory, "answer")
with open(fifo, "w") as commands:
    commands.write(json.dumps({"cmd": "stream", "file": payload, "out": out}) + "\\n")
pump(lambda: os.path.exists(out))
os.kill(pid, 9)
print(json.dumps({"answer": json.load(open(out)), "delivered": bytes(open(payload, "rb").read()) in bytes(seen)}))
`;

it.skipIf(!linux)('streams the file unchanged through a PTY and reports the cursor the terminal answered after it', () => {
  const directory = mkdtempSync(join(tmpdir(), 'linux-native-pty-'));
  try {
    const payload = join(directory, 'payload');
    writeFileSync(payload, 'alpha bravo\n'.repeat(5000));
    const run = spawnSync('python3', ['-I', '-c', TERMINAL, join(import.meta.dirname, 'linuxNativePty.py'), directory, payload], { encoding: 'utf8', timeout: 30_000 });
    expect(run.status, run.stderr).toBe(0);
    const { answer, delivered } = JSON.parse(run.stdout);
    expect(delivered).toBe(true);
    expect(answer).toMatchObject({ bytes: 60_000, cursor: [7, 3] });
    expect(answer.ms).toBeGreaterThan(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

it('expects the cursor after the last row a workload leaves on screen', () => {
  const grid = { cols: 40, rows: 6 };
  expect(expectedCursor(plainText({ bytes: 2048, ...grid, seed: 20 }), grid)).toEqual([6, 1]);
  const redraw = fullScreenRedraw({ frames: 2, ...grid, seed: 40 });
  expect(expectedCursor(redraw, grid)).toEqual([6, redraw.screen[5].length + 1]);
});

it('folds repetitions into one measurement and keeps a wrong repetition visible', () => {
  const run = (value: number, correct: boolean): Measurement => ({ adapter: 'xterm', workload: 'W2', variant: null, metric: 'throughputMiBs', unit: 'MiB/s', correct, runs: 1, samples: 1, p50: value, p95: value, min: value, max: value, values: [value] });
  expect(fold([run(3, true), run(1, false), run(2, true)])).toEqual([expect.objectContaining({ runs: 3, p50: 2, min: 1, max: 3, correct: false })]);
});
