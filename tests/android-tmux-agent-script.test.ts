import {expect,test} from 'bun:test';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';

// The Appium (wdio) config runs under Node, which has no `import.meta.dir`; loading this module there used to throw
// "The \"path\" argument must be of type string. Received undefined", so every Appium spec failed before it started.
test('the stand-in agent script path resolves when the module is loaded by Node',async()=>{
  const module=resolve(import.meta.dir,'support/androidTmuxAgent.ts');
  const run=Bun.spawn(['node','-e',`import(${JSON.stringify(module)}).then(m=>console.log(m.reportingAgentScript))`],{stdout:'pipe',stderr:'pipe'});
  const [out,err,code]=await Promise.all([new Response(run.stdout).text(),new Response(run.stderr).text(),run.exited]);
  expect({code,failure:err.includes('ERR_INVALID_ARG_TYPE')}).toEqual({code:0,failure:false});
  const script=out.trim();
  expect(script).toBe(resolve(import.meta.dir,'../apps/client/src-tauri/src/tmux_agent_session_agent.sh'));
  expect(existsSync(script)).toBe(true);
});
