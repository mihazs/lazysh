// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import AgentStartFolder from './AgentStartFolder';

const staged=vi.fn(),shown=vi.fn(),invoke=vi.fn();
beforeEach(()=>{localStorage.clear();staged.mockReset();shown.mockReset();window.addEventListener('lazysh-prompt-draft',staged);});
afterEach(()=>{window.removeEventListener('lazysh-prompt-draft',staged);cleanup();});
const open=()=>{
  render(<AgentStartFolder sessionId="ssh" invoke={invoke} recent={[]} disabled={false} onStaged={shown}/>);
  fireEvent.click(screen.getByRole('button',{name:'Start in a folder'}));
  return screen.getByRole('dialog',{name:'Start in a folder'});
};
const fill=(dialog:HTMLElement,folder:string,args='')=>{
  fireEvent.change(within(dialog).getByLabelText('Herdr project directory'),{target:{value:folder}});
  fireEvent.change(within(dialog).getByLabelText('Arguments (optional)'),{target:{value:args}});
};
const review=(dialog:HTMLElement)=>fireEvent.click(within(dialog).getByRole('button',{name:'Review command'}));

it('starts with YOLO off and shows the exact command with the arguments as quoted words',()=>{
  const dialog=open();
  expect((within(dialog).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  fill(dialog,'/work/app','--model opus "two words" "$(touch x);"');
  review(dialog);
  expect(within(dialog).getByText(`cd '/work/app' && claude --model opus 'two words' '$(touch x);'`)).toBeTruthy();
  expect(within(dialog).queryByRole('note')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button',{name:'Stage in the terminal'}));
  expect((staged.mock.calls[0][0] as CustomEvent).detail).toEqual({sessionId:'ssh',text:`cd '/work/app' && claude --model opus 'two words' '$(touch x);'`});
  expect(shown).toHaveBeenCalledTimes(1);
});

it('adds the chosen agent\'s verified flag when YOLO is ticked, says what it turns off, and resets it when the agent changes',()=>{
  const dialog=open();
  fill(dialog,'/work/app','--continue');
  fireEvent.click(within(dialog).getByRole('checkbox',{name:/YOLO: skip approval prompts \(--dangerously-skip-permissions\)/}));
  expect(within(dialog).getByRole('note').textContent).toMatch(/turns off Claude Code's approval prompts/);
  review(dialog);
  expect(within(dialog).getByText(`cd '/work/app' && claude --dangerously-skip-permissions --continue`)).toBeTruthy();
  expect(within(dialog).getByRole('note').textContent).toMatch(/runs commands and changes files without asking/);
  fireEvent.click(within(dialog).getByRole('button',{name:'Back'}));
  fireEvent.click(within(dialog).getByRole('radio',{name:'Codex'}));
  const yolo=within(dialog).getByRole('checkbox',{name:/--dangerously-bypass-approvals-and-sandbox/}) as HTMLInputElement;
  expect(yolo.checked).toBe(false);
  fireEvent.click(yolo);review(dialog);
  expect(within(dialog).getByText(`cd '/work/app' && codex --dangerously-bypass-approvals-and-sandbox --continue`)).toBeTruthy();
});

it('does not review a command until the arguments are valid',()=>{
  const dialog=open();
  fill(dialog,'/work/app','--append "open');
  review(dialog);
  expect(within(dialog).getByRole('alert').textContent).toMatch(/Close every quote/);
  expect(within(dialog).queryByRole('button',{name:'Stage in the terminal'})).toBeNull();
  fill(dialog,'/work/app',Array(33).fill('x').join(' '));
  review(dialog);
  expect(within(dialog).getByRole('alert').textContent).toMatch(/at most 32 arguments of 512 bytes/);
  expect(staged).not.toHaveBeenCalled();
  fill(dialog,'/work/app','--ok');
  review(dialog);
  expect(within(dialog).getByText(`cd '/work/app' && claude --ok`)).toBeTruthy();
});

it('forgets the choices when the dialog closes, so YOLO never carries over to the next start',()=>{
  const dialog=open();
  fireEvent.click(within(dialog).getByRole('checkbox'));
  fireEvent.click(within(dialog).getByRole('button',{name:'Cancel'}));
  fireEvent.click(screen.getByRole('button',{name:'Start in a folder'}));
  expect((within(screen.getByRole('dialog')).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
});

it('stages the reviewed Antigravity command with quoted arguments',()=>{
  const dialog=open();
  fireEvent.click(within(dialog).getByRole('radio',{name:'Antigravity'}));
  expect(within(dialog).queryByRole('checkbox')).toBeNull();
  fill(dialog,'/work/my project', '--model "two words" "$(touch x);"');
  review(dialog);
  const command = `cd '/work/my project' && agy --model 'two words' '$(touch x);'`;
  expect(within(dialog).getByText(command)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button',{name:'Stage in the terminal'}));
  expect((staged.mock.calls[0][0] as CustomEvent).detail).toEqual({sessionId:'ssh',text:command});
  expect(invoke).not.toHaveBeenCalled();
});

describe('remembering YOLO per agent',()=>{
  const yolo=(dialog:HTMLElement)=>within(dialog).getByRole('checkbox',{name:/^YOLO: skip approval prompts/}) as HTMLInputElement;
  const remember=(dialog:HTMLElement)=>within(dialog).getByRole('checkbox',{name:/^Remember for/}) as HTMLInputElement;
  const reopen=()=>{
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Cancel'}));
    fireEvent.click(screen.getByRole('button',{name:'Start in a folder'}));
    return screen.getByRole('dialog');
  };

  it('stores nothing and starts off unless the option is ticked, and offers it only while YOLO is ticked',()=>{
    const dialog=open();
    expect(within(dialog).queryByRole('checkbox',{name:/^Remember for/})).toBeNull();
    fireEvent.click(yolo(dialog));
    expect(remember(dialog).checked).toBe(false);
    expect(yolo(reopen()).checked).toBe(false);
    expect(localStorage.getItem('lazysh.agentYolo')).toBeNull();
  });

  it('pre-ticks the next dialog for that agent only, and unticking the option or YOLO clears it',()=>{
    let dialog=open();
    fireEvent.click(yolo(dialog));
    fireEvent.click(remember(dialog));
    dialog=reopen();
    expect(yolo(dialog).checked).toBe(true);
    expect(remember(dialog).checked).toBe(true);
    // Another agent is unaffected, and coming back to the first one pre-ticks it again.
    fireEvent.click(within(dialog).getByRole('radio',{name:'Codex'}));
    expect(yolo(dialog).checked).toBe(false);
    fireEvent.click(within(dialog).getByRole('radio',{name:'Claude Code'}));
    expect(yolo(dialog).checked).toBe(true);
    fireEvent.click(remember(dialog));
    expect(yolo(dialog).checked).toBe(true);
    expect(localStorage.getItem('lazysh.agentYolo')).toBeNull();
    expect(yolo(reopen()).checked).toBe(false);
    fireEvent.click(yolo(screen.getByRole('dialog')));
    fireEvent.click(remember(screen.getByRole('dialog')));
    fireEvent.click(yolo(screen.getByRole('dialog')));
    expect(yolo(reopen()).checked).toBe(false);
  });

  it('keeps each agent\'s choice separate and starts off when the stored value is unreadable',()=>{
    let dialog=open();
    fireEvent.click(yolo(dialog));fireEvent.click(remember(dialog));
    fireEvent.click(within(dialog).getByRole('radio',{name:'Codex'}));
    fireEvent.click(yolo(dialog));fireEvent.click(remember(dialog));
    fireEvent.click(yolo(dialog));
    expect(JSON.parse(localStorage.getItem('lazysh.agentYolo') as string)).toEqual(['claude']);
    localStorage.setItem('lazysh.agentYolo','{not json');
    dialog=reopen();
    expect(yolo(dialog).checked).toBe(false);
  });
});
