import {describe, expect, it} from 'vitest';
import {pageBlock, questionPage, readScreen, reviewAnswers} from './agentQuestionPage';
import {dialogScreen, fakeTerminal} from './test/agentDialogScreens';

const colorSize = [{question: 'Pick a color.'}, {question: 'Pick a size.'}];

describe('questionPage on recorded question dialogs', () => {
  it.each([['page1', 0], ['page2', 1], ['review', 'review']])('reads page %s of Claude Code 2.1.326\'s two-question dialog', (name, page) => {
    expect(questionPage('claude', dialogScreen(`claude-2.1.326-question-2-${name}`), colorSize)).toBe(page);
  });
  it('recognizes the exact header and question of a recorded single-page dialog', () => {
    const rows=dialogScreen('ask-single'), question={header:'Color',question:'Which color do you want to pick?'};
    expect(questionPage('claude',rows,[question])).toBe(0);
    expect(pageBlock(rows,question)?.at(-1)).toBe('Enter to select · ↑/↓ to navigate · Esc to cancel');
    const narrow=rows.flatMap(row=>row.includes('↑/↓ to navigate')?['Enter to select · ↑/↓ to navigate · Esc to','cancel']:row);
    expect(questionPage('claude',narrow,[question])).toBe(0);
    expect(pageBlock(narrow,question)?.slice(-2)).toEqual(['Enter to select · ↑/↓ to navigate · Esc to','cancel']);
    for(const wrong of [{...question,header:'Size'},{...question,question:'Other?'}])expect(pageBlock(rows,wrong)).toBeUndefined();
    expect(pageBlock([...rows,'Other dialog'],question)).toBeUndefined();
  });
  it.each([['page1',0],['page2',1],['page3',2],['review','review']])('reads the real three-question %s capture',(name,page)=>{
    expect(questionPage('claude',dialogScreen(`claude-2.1.326-question-3-${name}`),[...colorSize,{question:'Pick a finish.'}])).toBe(page);
  });
  it('reads a multi-select page by its question text, whatever the answers so far', () => {
    expect(questionPage('claude', dialogScreen('claude-2.1.326-question-multi-page1'), [{question: 'Pick toppings.'}, {question: 'Pick a size.'}])).toBe(0);
  });
  it('knows no page when the question is not the card\'s, or the screen is no multi-page dialog', () => {
    expect(questionPage('claude', dialogScreen('claude-2.1.326-question-2-page1'), [{question: 'Other?'}, {question: 'Pick a size.'}])).toBeUndefined();
    expect(questionPage('claude', dialogScreen('ask-single'), [{question: 'Which color do you want to pick?'}])).toBeUndefined();
  });
  const codexColorSize = [{question: 'Which color?'}, {question: 'Which size?'}];
  it.each([['codex-question-multi', 0], ['codex-question-last', 1]])('reads the `Question n/m` title of Codex over its question (%s)', (name, page) => {
    expect(questionPage('codex', dialogScreen(name), codexColorSize)).toBe(page);
    expect(questionPage('codex', dialogScreen(name), colorSize)).toBeUndefined();
  });
  it('reads a Codex question that wraps in a narrow pane', () => {
    expect(questionPage('codex', dialogScreen('codex-question-narrow'), [{question: 'Which database should the long running migration use for the staging cluster tonight?'}])).toBe(0);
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

describe('pageBlock and reviewAnswers', () => {
  it('takes the rows from the tab row to the last row of the page, and none from a screen without the tabbed dialog', () => {
    expect(pageBlock(dialogScreen('claude-2.1.326-question-2-page1'))).toEqual(dialogScreen('claude-2.1.326-question-2-page1').slice(1, 6).map(row => row.trimEnd()));
    expect(pageBlock(dialogScreen('ask-single'))).toBeUndefined();
  });
  it('ends the block at the footer, so a status row below does not change it', () => {
    const rows = [...dialogScreen('claude-2.1.326-question-multi-page1'), '', ' ? for shortcuts'];
    expect(pageBlock(rows)?.at(-1)).toBe('Enter to select · Tab/Arrow keys to navigate · Esc to cancel');
  });
  it('lists each question with the answer the review page shows, a wrapped question included', () => {
    expect(reviewAnswers(dialogScreen('claude-2.1.326-question-3-review'))).toEqual(['Pick a color. → Red','Pick a size. → Large','Pick a finish. → Matte']);
    expect(reviewAnswers(dialogScreen('claude-2.1.326-question-2-review'))).toEqual(['Pick a color. → Red', 'Pick a size. → Large']);
    expect(reviewAnswers(['Review your answers', ' ● Pick a color', '   that wraps.', '   → Red', ' ● Pick a size.', '   → Small, Large', 'Ready to submit your answers?'])).toEqual(['Pick a color that wraps. → Red', 'Pick a size. → Small, Large']);
    expect(reviewAnswers(dialogScreen('claude-2.1.326-question-2-page1'))).toEqual([]);
  });
});
