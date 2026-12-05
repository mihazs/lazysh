import {expect,it} from 'vitest';
import {COMMAND_LIMIT,commandProblem,quickTerminalRequest,tabName} from './quickTerminal';

it('refuses what the host refuses, before anything runs',()=>{
  expect(['','   ','a\nb','a\rb','a\0b','a\tb','-rf x','x'.repeat(COMMAND_LIMIT+1),'é'.repeat(COMMAND_LIMIT/2+1)].map(commandProblem))
    .toEqual(['empty','empty','control','control','control','control','dash','long','long']);
  expect(commandProblem('x'.repeat(COMMAND_LIMIT))).toBeUndefined();
  expect(commandProblem('cd "a b" && make test; echo $?')).toBeUndefined();
});
it('names the tab after the first word, else the folder',()=>{
  expect(tabName('  npm run build ','/srv/app')).toBe('npm');
  expect(tabName('x'.repeat(100),'/srv/app')).toHaveLength(40);
  expect(tabName('\\\\','/srv/my app/')).toBe('my app');
  expect(tabName('\\','/')).toBe('terminal');
});
it('builds the request the host takes, with the workspace only when there is one',()=>{
  expect(quickTerminalRequest('make test','/srv/app')).toEqual({name:'make',directory:'/srv/app',command:'make test'});
  expect(quickTerminalRequest('ls','/srv/app','w1')).toEqual({name:'ls',directory:'/srv/app',command:'ls',workspace:'w1'});
});
