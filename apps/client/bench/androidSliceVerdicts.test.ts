import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceVerdicts } from './androidSliceVerdicts';

const committed = () => JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../docs/architecture/benchmarks/android-native-waydroid-20261126.json'), 'utf8'));
const outcomes = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(sliceVerdicts(record))
  .map(([slice, verdict]) => [slice, verdict.targets.filter(target => target.outcome !== 'not measured').map(target => `${target.gate} ${target.id} ${target.outcome}`)]));

describe('Waydroid slice verdicts', () => {
  it('judges each committed slice on its own run and leaves it incomplete', () => {
    const verdicts = sliceVerdicts(committed());
    expect(Object.values(verdicts).map(verdict => verdict.status)).toEqual(Array(7).fill('incomplete'));
    expect(outcomes(committed()).memory).toContain('G15 memory-not-worse met');
    expect(outcomes(committed()).idle).toContain('G16 idle-near-zero met');
  });
  it('reports a native loss in the slice that has it', () => {
    const record = committed();
    record.memory.samples.native[2].pssKiB *= 3;
    expect(outcomes(record).memory).toContain('G15 memory-not-worse not met');
    expect(outcomes(record).idle).toContain('G16 idle-near-zero met');
  });
});
