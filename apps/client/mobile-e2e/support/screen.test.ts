import {expect, test} from 'bun:test';

test('phone setup marks the gesture tour seen after relaunch', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test';
    const events = [];
    mock.module('./app', () => ({
      relaunchApp: async () => events.push('relaunch'),
      markGestureTourSeen: async () => events.push('tour-seen'),
    }));
    mock.module('./device', () => ({
      adbFor: () => ({}),
      setWindowSize: async () => {},
      setDensity: async () => {},
    }));
    const {usePhoneScreen} = await import('./screen');
    await usePhoneScreen();
    console.log(JSON.stringify(events));
  `], {cwd: import.meta.dir});
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual(['relaunch', 'tour-seen']);
});
