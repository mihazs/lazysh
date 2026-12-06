import {expect,it} from 'vitest';
import {localHostKey,localHostLabel} from './localHost';

it('keeps native shells together and separates WSL distributions',()=>{
  expect(localHostKey()).toBe('local:default');
  expect(localHostKey('pwsh')).toBe('local:default');
  expect(localHostKey('wsl:Ubuntu')).toBe('local:wsl:Ubuntu');
  expect(localHostKey('wsl:Debian')).toBe('local:wsl:Debian');
  expect(localHostLabel('wsl:Ubuntu')).toBe('This device · Ubuntu (WSL)');
});
