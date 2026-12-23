// Battery, thermal and energy readings of the Android device under test, read over adb. What the device does not expose is
// recorded as unavailable with the reason, never as zero.
import type { Adb } from './androidProbe';

export type Unavailable = { unavailable: string };
export type Battery = { levelPercent: number; temperatureC: number | null; voltageMv: number | null; chargeCounterUah: number | null; poweredBy: string[] };
export type Thermal = { status: number; temperatures: Array<{ name: string; type: number; celsius: number }> };
export type PowerSample = { elapsedMs: number; battery: Battery | Unavailable; thermal: Thermal | Unavailable };
type Drain = { durationMs: number; chargeMah: number; energyMwh: number | null; levelPercent: number };

export const NO_DEVICE_POWER: Unavailable = { unavailable: 'desktop host: no Android battery or thermal service was read' };

const field = (dump: string, name: string) => {
  const found = new RegExp(`^\\s*${name}: (-?\\d+)\\s*$`, 'm').exec(dump);
  return found ? Number(found[1]) : null;
};

/** `dumpsys battery`. Temperature is in tenths of a degree, voltage in mV, the charge counter in µAh. */
export function parseBattery(dump: string): Battery | Unavailable {
  const level = field(dump, 'level');
  if (level === null || /^\s*present: false/m.test(dump)) return { unavailable: 'the device reports no battery' };
  const temperature = field(dump, 'temperature'), counter = field(dump, 'Charge counter');
  return {
    levelPercent: level, temperatureC: temperature === null ? null : temperature / 10,
    voltageMv: field(dump, 'voltage') || null, chargeCounterUah: counter !== null && counter > 0 ? counter : null,
    poweredBy: [...dump.matchAll(/^\s*(\w+) powered: true/gm)].map(([, source]) => source),
  };
}

/** `dumpsys thermalservice`: the throttling status (0 none to 6 shutdown) and the HAL's current temperatures. */
export function parseThermal(dump: string): Thermal | Unavailable {
  const status = /^Thermal Status: (\d+)/m.exec(dump);
  if (!status) return { unavailable: 'the device reports no thermal status' };
  // The cached list above it can be stale; only the current one counts.
  const current = /^Current temperatures from HAL:\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(dump)?.[1] ?? '';
  const temperatures = [...current.matchAll(/Temperature\{mValue=(-?[\d.]+), mType=(-?\d+), mName=([^,}]*)/g)]
    .map(([, celsius, type, name]) => ({ name, type: Number(type), celsius: Number(celsius) }));
  return { status: Number(status[1]), temperatures };
}

/** What the battery gave up between the first and last sample: the whole device's drain (screen and radios too), not the app's share. */
export function batteryDrain(samples: PowerSample[]): Drain | Unavailable {
  const batteries: Battery[] = [];
  for (const { battery } of samples) {
    if ('unavailable' in battery) return battery;
    if (battery.poweredBy.length) return { unavailable: `externally powered (${battery.poweredBy.join(', ')}) during the run, so the battery does not measure its energy` };
    batteries.push(battery);
  }
  const first = batteries[0], last = batteries.at(-1);
  if (!first || !last || batteries.length < 2) return { unavailable: 'fewer than two battery readings' };
  if (first.chargeCounterUah === null || last.chargeCounterUah === null) return { unavailable: 'the device reports no charge counter' };
  const chargeMah = (first.chargeCounterUah - last.chargeCounterUah) / 1000;
  if (chargeMah <= 0) return { unavailable: 'the charge counter did not fall during the run (too short for its resolution)' };
  const voltages = batteries.flatMap(battery => battery.voltageMv ?? []);
  return {
    durationMs: samples.at(-1)!.elapsedMs - samples[0].elapsedMs, chargeMah,
    energyMwh: voltages.length ? chargeMah * voltages.reduce((sum, mv) => sum + mv, 0) / voltages.length / 1000 : null,
    levelPercent: first.levelPercent - last.levelPercent,
  };
}

/** The fixed conditions of the environment block that the guest or phone itself reports; null where it does not. */
function deviceConditions(adb: Adb) {
  const get = (command: string) => {
    try { const value = adb('shell', command).trim(); return value && value !== 'null' ? value : null; } catch { return null; }
  };
  const kib = Number(/MemTotal:\s+(\d+)/.exec(get('cat /proc/meminfo') ?? '')?.[1]);
  return {
    soc: get('getprop ro.soc.model'), ramGiB: kib ? Math.round(kib / 2 ** 20 * 10) / 10 : null,
    screenBrightness: get('settings get system screen_brightness'), brightnessMode: get('settings get system screen_brightness_mode'),
    airplaneMode: get('settings get global airplane_mode_on'), wifiOn: get('settings get global wifi_on'),
  };
}

/**
 * Reads the device now, on every `sample()` and once more at `finish()`, which returns the record for a result file.
 * Without a device (`adb` null, a desktop run) the record says it is unavailable.
 */
export function powerTrace(adb: Adb | null, clock: () => number = () => performance.now()) {
  if (!adb) return { sample() {}, finish: () => NO_DEVICE_POWER };
  const conditions = deviceConditions(adb), started = clock(), samples: PowerSample[] = [];
  function read<T>(service: string, parse: (dump: string) => T): T | Unavailable {
    try { return parse(adb!('shell', `dumpsys ${service}`)); } catch (error) { return { unavailable: `dumpsys ${service} failed: ${(error as Error).message}` }; }
  }
  const sample = () => { samples.push({ elapsedMs: clock() - started, battery: read('battery', parseBattery), thermal: read('thermalservice', parseThermal) }); };
  sample();
  return { sample, finish() { sample(); return { conditions, samples, drain: batteryDrain(samples) }; } };
}
