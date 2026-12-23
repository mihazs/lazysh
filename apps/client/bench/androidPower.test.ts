import { describe, expect, it } from 'vitest';
import { batteryDrain, NO_DEVICE_POWER, parseBattery, parseThermal, powerTrace } from './androidPower';
import type { Adb } from './androidProbe';

// Printed by an Android 16 x86_64 emulator, trimmed; the charge counter and `AC powered` are what `dumpsys battery unplug|set` changes.
const battery = (counter: number, ac = false, level = 100) => `Current Battery Service state:
  AC powered: ${ac}
  USB powered: false
  Wireless powered: false
  Dock powered: false
  Max charging current: 5000000
 Time when the latest updated value of the Max charging current was sent via battery changed broadcast: +9s225ms
  Max charging voltage: 5000000
  Charge counter: ${counter}
  status: 2
  present: true
  level: ${level}
  scale: 100
  voltage: 4000
 The last voltage value sent via the battery changed broadcast: 5000
  temperature: 250
  technology: Li-ion
`;
const thermal = `IsStatusOverride: false
Thermal Status: 1
Cached temperatures:
\tTemperature{mValue=99.0, mType=3, mName=stale, mStatus=0}
HAL Ready: true
Current temperatures from HAL:
\tTemperature{mValue=30.1, mType=3, mName=skin, mStatus=0}
\tTemperature{mValue=30.2, mType=2, mName=battery, mStatus=0}
Current cooling devices from HAL:
`;
const reading = (counter: number | null, ac = false, level = 100) => ({ elapsedMs: 0, thermal: { unavailable: '-' }, battery: counter === null ? { unavailable: 'gone' } : parseBattery(battery(counter, ac, level)) });

describe('device power parsers', () => {
  it('reads the battery in degrees, mV and µAh, and names what powers the device', () => {
    expect(parseBattery(battery(3_000_000, true, 80))).toEqual({ levelPercent: 80, temperatureC: 25, voltageMv: 4000, chargeCounterUah: 3_000_000, poweredBy: ['AC'] });
    expect(parseBattery(battery(0))).toMatchObject({ chargeCounterUah: null, poweredBy: [] });
  });

  it('reads the throttling status and the current temperatures, not the cached ones', () => {
    expect(parseThermal(thermal)).toEqual({ status: 1, temperatures: [{ name: 'skin', type: 3, celsius: 30.1 }, { name: 'battery', type: 2, celsius: 30.2 }] });
  });

  it('marks what a guest does not expose as unavailable', () => {
    expect(parseBattery('Current Battery Service state:\n  present: false\n  level: 0\n')).toEqual({ unavailable: 'the device reports no battery' });
    expect(parseThermal("Can't find service: thermalservice\n")).toEqual({ unavailable: 'the device reports no thermal status' });
  });
});

describe('battery drain of a run', () => {
  it('turns the fall of the charge counter into mAh and mWh', () => {
    expect(batteryDrain([reading(3_000_000), { ...reading(2_900_000, false, 97), elapsedMs: 60_000 }]))
      .toEqual({ durationMs: 60_000, chargeMah: 100, energyMwh: 400, levelPercent: 3 });
  });

  it.each([
    ['externally powered (AC)', [reading(3_000_000), reading(2_900_000, true)]],
    ['did not fall', [reading(3_000_000), reading(3_000_000)]],
    ['no charge counter', [reading(0), reading(0)]],
    ['gone', [reading(3_000_000), reading(null)]],
  ])('records energy as unavailable, never zero: %s', (reason, samples) => {
    expect(batteryDrain(samples)).toEqual({ unavailable: expect.stringContaining(reason) });
  });
});

describe('power trace', () => {
  it('samples at the start, on request and at the end, and records a failing service as unavailable', () => {
    let counter = 3_000_000, now = 0;
    const adb: Adb = (...args) => {
      const command = args.join(' ');
      if (command === 'shell dumpsys battery') return battery(counter -= 50_000);
      if (command === 'shell dumpsys thermalservice') throw new Error('device offline');
      if (command === 'shell cat /proc/meminfo') return 'MemTotal:        8388608 kB\n';
      return command === 'shell getprop ro.soc.model' ? 'SM8550\n' : 'null\n';
    };
    const trace = powerTrace(adb, () => now);
    now = 30_000; trace.sample();
    now = 45_000;
    const record = trace.finish() as Exclude<ReturnType<typeof trace.finish>, typeof NO_DEVICE_POWER>;
    expect(record).toMatchObject({ conditions: { soc: 'SM8550', ramGiB: 8, screenBrightness: null }, drain: { durationMs: 45_000, chargeMah: 100, energyMwh: 400 } });
    expect(record.samples.map(sample => sample.elapsedMs)).toEqual([0, 30_000, 45_000]);
    expect(record.samples[0].thermal).toEqual({ unavailable: 'dumpsys thermalservice failed: device offline' });
  });

  it('says a desktop run has none', () => {
    expect(powerTrace(null).finish()).toEqual(NO_DEVICE_POWER);
  });
});
