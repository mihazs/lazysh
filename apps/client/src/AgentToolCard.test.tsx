// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import AgentToolCard from './AgentToolCard';

afterEach(() => {cleanup(); vi.restoreAllMocks();});
const bash = (command: string) => ({name: 'Bash', text: JSON.stringify({command})});
const output = Array.from({length: 30}, (_, index) => `line ${index + 1}`).join('\n');

describe('AgentToolCard', () => {
  it('shows a failing command with its summary, exit code and output tail, and Show all reveals the rest', () => {
    render(<AgentToolCard use={bash('cargo test')} result={{text: `Exit code 101\n${output}`, isError: true}} live={false} />);
    const card = screen.getByText('Bash').closest('details')!;
    expect(card.getAttribute('data-status')).toBe('error');
    expect(card.textContent).toContain('cargo test');
    expect(within(card).getByText(/Failed/).textContent).toContain('exit code 101');
    const tail = within(card).getByLabelText('Output');
    expect(tail.textContent?.split('\n')).toHaveLength(20);
    expect(tail.textContent).toContain('line 30');
    expect(tail.textContent).not.toContain('line 1\n');
    fireEvent.click(within(card).getByRole('button', {name: 'Show 10 earlier lines'}));
    expect(within(card).getByLabelText('Output').textContent).toContain('line 1\n');
    expect(within(card).queryByRole('button', {name: /earlier lines/})).toBeNull();
  });
  it('copies the full output, not only the tail', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText}});
    render(<AgentToolCard use={bash('seq 30')} result={{text: output}} live={false} />);
    fireEvent.click(screen.getByRole('button', {name: 'Copy output'}));
    await screen.findByText('Copied');
    expect(writeText).toHaveBeenCalledWith(output);
  });
  it('is running only while the agent works, shows nothing for a call that will never return, and marks a refusal as declined', () => {
    const {rerender} = render(<AgentToolCard use={bash('sleep 9')} live />);
    expect(screen.getByText(/Running/)).toBeTruthy();
    rerender(<AgentToolCard use={bash('sleep 9')} live={false} />);
    expect(screen.queryByText(/Running/)).toBeNull();
    rerender(<AgentToolCard use={bash('rm -rf x')} result={{text: "The user doesn't want to proceed with this tool use.", isError: true}} live={false} />);
    expect(screen.getByText('Declined')).toBeTruthy();
  });
  it('draws a recorded failed call as failed with its exit code, though its result carries no isError', () => {
    render(<AgentToolCard use={{...bash('rm missing.txt'), status: 'failed'}} result={{text: 'Exit code 1\nrm: missing.txt: No such file'}} live={false} />);
    expect(screen.getByText('Bash').closest('details')!.getAttribute('data-status')).toBe('error');
    expect(screen.getByText(/Failed · exit code 1/)).toBeTruthy();
  });
  it('shows what a running command has printed so far, without calling it done', () => {
    render(<AgentToolCard use={{...bash('make test'), output: 'building\n'}} live />);
    const card = screen.getByText('Bash').closest('details')!;
    expect(card.getAttribute('data-status')).toBe('running');
    expect(within(card).getByLabelText('Output').textContent).toContain('building');
  });
  it('lists the files a successful shell command changed, resolved against the working folder, and offers Files only for files that remain', () => {
    const files = vi.fn(), diffs = vi.fn();
    window.addEventListener('lazysh-open-host-file', files);
    window.addEventListener('lazysh-open-host-diff', diffs);
    render(<AgentToolCard use={bash('echo hi > out.txt && rm old.txt')} result={{text: ''}} live={false} folder="/srv/app" />);
    const card = screen.getByRole('region', {name: 'Files this command appears to have changed'});
    expect(within(card).getAllByRole('listitem').map(item => item.querySelector('code')?.textContent)).toEqual(['out.txt', 'old.txt']);
    fireEvent.click(within(card).getByRole('button', {name: 'Open /srv/app/out.txt in Files'}));
    fireEvent.click(within(card).getByRole('button', {name: 'Open /srv/app/old.txt in Diff'}));
    expect(within(card).queryByRole('button', {name: 'Open /srv/app/old.txt in Files'})).toBeNull();
    expect((files.mock.calls[0][0] as CustomEvent).detail).toBe('/srv/app/out.txt');
    expect((diffs.mock.calls[0][0] as CustomEvent).detail).toBe('/srv/app/old.txt');
    window.removeEventListener('lazysh-open-host-file', files);
    window.removeEventListener('lazysh-open-host-diff', diffs);
  });
  it('lists no changed files for a failed, declined or running command or one that only reads', () => {
    const {rerender} = render(<AgentToolCard use={bash('echo hi > out.txt')} result={{text: 'Exit code 1\nnope', isError: true}} live={false} />);
    expect(screen.queryByRole('region', {name: /appears to have changed/})).toBeNull();
    rerender(<AgentToolCard use={bash('echo hi > out.txt')} live />);
    expect(screen.queryByRole('region', {name: /appears to have changed/})).toBeNull();
    rerender(<AgentToolCard use={bash('cat out.txt | grep hi')} result={{text: 'hi'}} live={false} />);
    expect(screen.queryByRole('region', {name: /appears to have changed/})).toBeNull();
  });
  it('titles a single-file delete and rename card with its operation and paths', () => {
    const patch = '*** Begin Patch\n*** Delete File: old.rs\n*** Update File: a.rs\n*** Move to: b.rs\n@@\n-x\n+y\n*** End Patch';
    render(<AgentToolCard use={{name: 'apply_patch', text: patch}} result={{text: 'Done'}} live={false} />);
    const card = screen.getByText('apply_patch').closest('details')!;
    expect(within(card).getByText(/Deleted old\.rs/)).toBeTruthy();
    expect(within(card).getByText(/Renamed a\.rs → b\.rs/)).toBeTruthy();
  });
  it('renders completed text-editor create and insert records as file cards', () => {
    const editor = (input: object) => ({name: 'str_replace_based_edit_tool', text: JSON.stringify(input)});
    const {rerender} = render(<AgentToolCard use={editor({command: 'create', path: 'new.py', file_text: 'hello'})} result={{text: 'done'}} live={false} />);
    expect(screen.getByText(/Created new\.py/)).toBeTruthy();
    expect(document.querySelector('.agent-diff-lines')?.textContent).toBe('+hello\n');
    rerender(<AgentToolCard use={editor({command: 'insert', path: 'old.py', insert_line: 1, insert_text: 'world'})} result={{text: 'done'}} live={false} />);
    expect(screen.getByLabelText('1 lines added, 0 removed')).toBeTruthy();
    expect(document.querySelector('.agent-diff-lines')?.textContent).toBe('+world\n');
  });
  it('draws an edit as a diff card with counts, wraps and copies the diff', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText}});
    render(<AgentToolCard use={{name: 'Edit', text: JSON.stringify({file_path: 'src/a.ts', old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 1;\nconst b = 3;\nconst c = 4;'})}} result={{text: 'The file has been updated.'}} live={false} />);
    const card = screen.getByText('Edit').closest('details')!;
    expect(card.getAttribute('data-kind')).toBe('diff');
    expect(within(card).getByLabelText('2 lines added, 1 removed')).toBeTruthy();
    expect(card.querySelector('.agent-diff-lines')!.textContent).toBe(' const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n');
    expect(card.querySelector('.agent-diff-lines')!.getAttribute('data-wrap')).toBe('true');
    fireEvent.click(within(card).getByRole('button', {name: 'Wrap lines'}));
    expect(card.querySelector('.agent-diff-lines')!.getAttribute('data-wrap')).toBe('false');
    fireEvent.click(within(card).getByRole('button', {name: 'Copy diff'}));
    await screen.findByText('Copied');
    expect(writeText).toHaveBeenCalledWith('src/a.ts\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;');
  });
  it('offers to open a changed file in Files only when it has an absolute path and still exists', () => {
    const opened = vi.fn();
    window.addEventListener('lazysh-open-host-file', opened);
    const edit = (file_path: string) => ({name: 'Edit', text: JSON.stringify({file_path, old_string: 'a', new_string: 'b'})});
    const {unmount} = render(<AgentToolCard use={edit('/srv/app/src/a.ts')} result={{text: 'ok'}} live={false} />);
    fireEvent.click(screen.getByRole('button', {name: 'Open /srv/app/src/a.ts in Files'}));
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe('/srv/app/src/a.ts');
    unmount();
    render(<AgentToolCard use={edit('src/relative.ts')} result={{text: 'ok'}} live={false} />);
    expect(screen.queryByRole('button', {name: /in Files/})).toBeNull();
    expect(screen.queryByRole('button', {name: /in Diff/})).toBeNull();
    cleanup();
    render(<AgentToolCard use={{name: 'apply_patch', text: '*** Begin Patch\n*** Delete File: /srv/gone.rs\n*** End Patch'}} result={{text: 'Done'}} live={false} />);
    expect(screen.queryByRole('button', {name: /in Files/})).toBeNull();
    // A deleted file has nothing to open, but its removal is still a change to review.
    expect(screen.getByRole('button', {name: 'Open /srv/gone.rs in Diff'})).toBeTruthy();
    window.removeEventListener('lazysh-open-host-file', opened);
  });
  it('resolves a relative path against the working folder before offering Files and Diff', () => {
    const files = vi.fn(), diffs = vi.fn();
    window.addEventListener('lazysh-open-host-file', files);
    window.addEventListener('lazysh-open-host-diff', diffs);
    const edit = (file_path: string) => ({name: 'Edit', text: JSON.stringify({file_path, old_string: 'a', new_string: 'b'})});
    const {unmount} = render(<AgentToolCard use={edit('./src/../lib/a.ts')} result={{text: 'ok'}} live={false} folder="/srv/app/" />);
    fireEvent.click(screen.getByRole('button', {name: 'Open /srv/app/lib/a.ts in Files'}));
    fireEvent.click(screen.getByRole('button', {name: 'Open /srv/app/lib/a.ts in Diff'}));
    expect((files.mock.calls[0][0] as CustomEvent).detail).toBe('/srv/app/lib/a.ts');
    expect((diffs.mock.calls[0][0] as CustomEvent).detail).toBe('/srv/app/lib/a.ts');
    unmount();
    // A path that climbs out of the root, or a folder that is not absolute, stays unopened.
    render(<><AgentToolCard use={edit('../../../x.ts')} result={{text: 'ok'}} live={false} folder="/srv/app" />
      <AgentToolCard use={edit('src/b.ts')} result={{text: 'ok'}} live={false} folder="C:\\work" /></>);
    expect(screen.queryByRole('button', {name: /in (Files|Diff)/})).toBeNull();
    window.removeEventListener('lazysh-open-host-file', files);
    window.removeEventListener('lazysh-open-host-diff', diffs);
  });
  it('offers to open the change of a file with an absolute path in the Diff view', () => {
    const opened = vi.fn();
    window.addEventListener('lazysh-open-host-diff', opened);
    render(<AgentToolCard use={{name: 'Edit', text: JSON.stringify({file_path: '/srv/app/src/a.ts', old_string: 'a', new_string: 'b'})}} result={{text: 'ok'}} live={false} />);
    fireEvent.click(screen.getByRole('button', {name: 'Open /srv/app/src/a.ts in Diff'}));
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe('/srv/app/src/a.ts');
    window.removeEventListener('lazysh-open-host-diff', opened);
  });
  it('shows a Read with its range and an unknown tool with its raw input', () => {
    render(<><AgentToolCard use={{name: 'Read', text: JSON.stringify({file_path: '/r/a.ts', offset: 5, limit: 10})}} result={{text: 'x'}} live={false} />
      <AgentToolCard use={{name: 'mcp__x__y', text: JSON.stringify({id: 7})}} live={false} /></>);
    expect(screen.getByText('/r/a.ts:5-14')).toBeTruthy();
    expect(screen.getByText('mcp__x__y')).toBeTruthy();
  });
});


it.each(['Tool failed; inspect the host agent terminal','Tool failed; error details unavailable.'])('shows a native failed tool note for the recorded unavailable error',text=>{
  render(<AgentToolCard use={bash('owned command')} result={{text,isError:true}} live={false}/>);
  expect(screen.getByText('Failed')).toBeTruthy();
  expect(screen.getByRole('note').textContent).toBe('This content is not available in the recorded conversation.');
  expect(screen.queryByRole('button',{name:'Copy output'})).toBeNull();
});

it('shows a native unavailable-content note for the companion’s recorded terminal-output placeholder',()=>{
  render(<AgentToolCard use={bash('owned command')} result={{text:'Terminal output: view in the host agent terminal'}} live={false}/>);
  expect(screen.getByRole('note').textContent).toBe('This content is not available in the recorded conversation.');
  expect(screen.queryByText(/view in the host agent terminal/)).toBeNull();
  expect(screen.queryByRole('button',{name:'Copy output'})).toBeNull();
});
