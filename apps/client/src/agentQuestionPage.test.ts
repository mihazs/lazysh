import {describe, expect, it} from 'vitest';
import {questionPage, readScreen} from './agentQuestionPage';
import {dialogScreen, fakeTerminal} from './test/agentDialogScreens';

const colorSize = [{question: 'Pick a color.'}, {question: 'Pick a size.'}];

describe('questionPage on recorded question dialogs', () => {
  it.each([['page1', 0], ['page2', 1], ['review', 'review']])('reads page %s of Claude Code 2.1.326\'s two-question dialog', (name, page) => {
    expect(questionPage('claude', dialogScreen(`claude-2.1.326-question-2-${name}`), colorSize)).toBe(page);
  });
  it('reads a multi-select page by its question text, whatever the answers so far', () => {
    expect(questionPage('claude', dialogScreen('claude-2.1.326-question-multi-page1'), [{question: 'Pick toppings.'}, {question: 'Pick a size.'}])).toBe(0);
  });
  it('knows no page when the question is not the card\'s, or the screen is no multi-page dialog', () => {
    expect(questionPage('claude', dialogScreen('claude-2.1.326-question-2-page1'), [{question: 'Other?'}, {question: 'Pick a size.'}])).toBeUndefined();
    expect(questionPage('claude', dialogScreen('ask-single'), [{question: 'Which color do you want to pick?'}])).toBeUndefined();
  });
  it.each([['codex-question-multi', 0], ['codex-question-last', 1]])('reads the `Question n/m` title of Codex (%s)', (name, page) => {
    expect(questionPage('codex', dialogScreen(name), colorSize)).toBe(page);
  });
  it('ignores a Codex dialog whose page count is not the card\'s', () => {
    expect(questionPage('codex', dialogScreen('codex-question-multi'), [{question: 'Pick a color.'}])).toBeUndefined();
  });
});

describe('readScreen', () => {
  it('returns the rows of the live screen', async () => {
    const {terminal} = fakeTerminal(['a', 'b']);
    expect((await readScreen(terminal)).slice(0, 2)).toEqual(['a', 'b']);
  });
});
