// @vitest-environment jsdom
import {cleanup, render} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import AgentToolCard from './AgentToolCard';
// What the companion projects from sessions each agent CLI itself recorded (`apps/agent/tests/file_edit_records.rs`).
import projected from '../../agent/tests/fixtures/file-edits/projected.json';

afterEach(cleanup);

type Block = {type: string; id?: string; name?: string; text: string; isError?: boolean; status?: 'completed'};

/** The file changes the cards of one recording show, one line each, in the order of its calls. */
function shown(blocks: Block[]): string[] {
  return blocks.filter(block => block.type === 'tool_use').flatMap(use => {
    const result = blocks.find(block => block.type === 'tool_result' && block.id === use.id);
    const {container} = render(<AgentToolCard use={use} result={result} live={false} folder="/tmp/proj" />);
    const card = container.querySelector('details')!;
    const failed = card.getAttribute('data-status') === 'error' ? 'failed ' : '';
    const lines = [
      ...Array.from(card.querySelectorAll('.agent-diff-file'), file => {
        const heading = file.querySelector('h5');
        // One edited file has no heading of its own: the card's summary names it.
        const what = heading ? `${heading.getAttribute('data-op')} ${heading.textContent!.replace(heading.querySelector('span')!.textContent!, '').trim()}` : `edit ${card.querySelector('.agent-tool-summary')!.textContent}`;
        const diff = Array.from(file.querySelectorAll('.agent-diff-lines [data-kind]:not([data-kind=" "])'), line => line.textContent!.trim());
        return `${failed}${what} ${diff.join(' ')}`.trim();
      }),
      ...Array.from(card.querySelectorAll('.agent-shell-changed li'), item =>
        `${item.querySelectorAll('button').length === 1 ? 'gone' : 'changed'} ${item.querySelector('code')!.textContent}`),
    ];
    cleanup();
    return lines;
  });
}

const edited = 'edit /tmp/proj/edit.txt -beta +delta';
const removed = ['gone delete.txt', 'gone rename.txt', 'changed renamed.txt'];

describe('file cards of recorded agent sessions', () => {
  it.each([
    ['claude-code', [edited, 'create Created /tmp/proj/create.txt +new file', ...removed]],
    ['opencode', [edited, 'create Created /tmp/proj/create.txt +new file', ...removed]],
    ['gemini', [edited, 'create Created /tmp/proj/create.txt +new file', ...removed]],
    // Kimi Code's `Write` result does not say whether the file existed, so its new file reads as an edit.
    ['kimi-code', ['failed edit /tmp/proj/edit.txt -missing +x', edited, 'edit /tmp/proj/create.txt +new file', ...removed]],
    ['codex', ['create Created /tmp/proj/create.txt +new file', 'delete Deleted /tmp/proj/delete.txt -obsolete', 'edit Edited /tmp/proj/edit.txt -beta +delta', 'rename Renamed /tmp/proj/rename.txt → /tmp/proj/renamed.txt']],
    ['codex-shell', ['changed edit.txt', 'changed create.txt', ...removed]],
    ['pi', [edited, 'edit /tmp/proj/create.txt +new file', ...removed]],
    ['copilot-cli', [edited, 'create Created /tmp/proj/create.txt +new file', ...removed]],
    // Kimi CLI's `WriteFile` says "overwritten" even for a new file, so that one reads as an edit too.
    ['kimi-cli', [edited, 'edit /tmp/proj/create.txt +new file', ...removed]],
    ['grok-build', [edited, 'create Created /tmp/proj/create.txt +new file', ...removed]],
  ] as const)('shows the edit, create, delete and rename %s recorded', (agent, expected) => {
    expect(shown(projected[agent] as Block[])).toEqual(expected);
  });
});
