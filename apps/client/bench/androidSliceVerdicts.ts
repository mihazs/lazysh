// Applies androidCompare.ts's pre-registered rules to the committed Waydroid record (docs/architecture/benchmarks/
// android-native-waydroid-*.json). Each slice of that record was its own lane run with both engines, so each is judged alone and
// never merged into one run: every verdict stays "incomplete", and only its targets and rows mean something.
// Usage: bun bench/androidSliceVerdicts.ts <record.json>   (exit 1 when any slice has a target not met)
import { readFileSync } from 'node:fs';
import { compareRecords, renderVerdict, type Verdict } from './androidCompare';
import { ACCEPTED_RISK, fromMemoryCheckpoints, perRun, perRunSummaries, type EvidenceRecord, type Measurement, type MetricId } from './androidEvidence';

type Engine = 'xterm' | 'native';
type Slice = { runId: string; installedApks: unknown; samples?: any; runSummaries?: any; fixture?: { columns: number; rows: number; bytes: number[]; sha256: Record<string, string> } };
const adapters: Record<Engine, string> = { xterm: 'xterm-webgl', native: 'native-wgpu' };
const streams = [['plain', 'W2'], ['ansi', 'W3'], ['redraw', 'W4']] as const;
const MiB = 1048576;

type Measure = (slice: Slice, engine: Engine, of: (workload: string, variant: string | null, metric: MetricId) => Parameters<typeof perRun>[0]) => Array<Measurement | null>;
const latency = (workload: string, variant: string | null, metric: MetricId): Measure => (slice, engine, of) =>
  [perRunSummaries(of(workload, variant, metric), slice.runSummaries[engine].map((run: any) => ({ ...run, n: run.samples })))];

const SLICES: Record<string, Measure> = {
  streams: (slice, engine, of) => streams.map(([name, workload], index) => perRun(of(workload, null, 'throughputMiBs'),
    slice.samples[engine][name].map((ms: number) => slice.fixture!.bytes[index] / MiB / (ms / 1000)))),
  streamCounters: (slice, engine, of) => streams.map(([name, workload], index) => perRun(of(workload, null, 'cpuMsPerMiB'),
    slice.samples[engine][name].map((run: any) => run.cpuMs / (slice.fixture!.bytes[index] / MiB)))),
  memory: (slice, engine) => fromMemoryCheckpoints(slice.samples[engine], adapters[engine]),
  idle: (slice, engine, of) => slice.samples[engine].map((sample: any) => perRun(of('W0', sample.variant, sample.metric), sample.values)),
  shell: latency('W1', null, 'outputLatencyMs'),
  inputUnderOutput: latency('W12', 'keys-during-output', 'inputLatencyMs'),
  backgroundInputFive: latency('W9', 'sessions-5', 'inputLatencyMs'),
};

export function sliceVerdicts(record: Record<string, any>): Record<string, Verdict> {
  return Object.fromEntries(Object.entries(SLICES).map(([name, measure]) => {
    const slice: Slice = record[name];
    const stream = slice.fixture && { cols: slice.fixture.columns, rows: slice.fixture.rows, fixtures: Object.fromEntries(streams.map(([key, workload]) => [workload, slice.fixture!.sha256[key]])) };
    const records = (['xterm', 'native'] as const).map((engine): EvidenceRecord => ({
      schema: 1, kind: 'android-engine-comparison', runId: slice.runId, label: name, startedAt: record.date, finishedAt: record.date,
      source: { commit: null, dirty: null }, environment: { device: { ...record.device, serial: 'waydroid' }, installedApks: slice.installedApks },
      limits: '', acceptedRisk: ACCEPTED_RISK,
      arms: [{ adapter: adapters[engine], engine, host: 'packaged app', gpu: null, page: null, notes: '', stream }],
      // Every run in the committed record matched its expected screen; a run that did not was rejected by its driver.
      measurements: measure(slice, engine, (workload, variant, metric) => ({ adapter: adapters[engine], workload, variant, metric, correct: true }))
        .filter((found): found is Measurement => found !== null),
    }));
    return [name, compareRecords(records)];
  }));
}

if (import.meta.main) {
  const verdicts = Object.values(sliceVerdicts(JSON.parse(readFileSync(process.argv[2], 'utf8'))));
  for (const verdict of verdicts) console.log(`${renderVerdict(verdict)}\n`);
  process.exit(verdicts.some(verdict => verdict.status === 'targets not met') ? 1 : 0);
}
