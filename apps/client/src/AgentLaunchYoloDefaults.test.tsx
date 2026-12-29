// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it} from 'vitest';
import {YoloDefaults} from './AgentLaunchOptionsFields';
import {initialOptions,rememberYolo,yoloFlags} from './agentLaunchOptions';

afterEach(()=>{cleanup();localStorage.clear();});

it('shows the remembered choice and changes only the agent that was ticked',async()=>{
  rememberYolo('claude',true);
  const user=userEvent.setup();
  render(<YoloDefaults/>);
  const box=(name:string)=>screen.getByRole<HTMLInputElement>('checkbox',{name:`Remember for ${name}: start with YOLO ticked next time`});
  expect(screen.getAllByRole('checkbox')).toHaveLength(Object.keys(yoloFlags).length);
  expect(box('Claude Code').checked).toBe(true);
  await user.click(box('Kimi Code CLI'));
  expect([initialOptions('claude').yolo,initialOptions('kimi').yolo,initialOptions('codex').yolo]).toEqual([true,true,false]);
  await user.click(box('Claude Code'));
  expect([initialOptions('claude').yolo,initialOptions('kimi').yolo]).toEqual([false,true]);
});
