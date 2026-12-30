import {expect, test, type Page} from '@playwright/test';

const efforts = (ids: string[]) => ids.map(id => ({id}));
const catalog = {schemaVersion: 1, agent: 'claude', capability: {version: 1, canModel: true, canEffort: true, midTurn: 'refuse', mechanism: 'tmuxModelDialog'}, models: [
  {id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'For complex work and everyday tasks', section: 'main', defaultEffort: 'medium', efforts: efforts(['low', 'medium', 'high', 'xhigh', 'max'])},
  {id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', description: 'Most efficient for simpler tasks', section: 'main', defaultEffort: 'medium', efforts: efforts(['low', 'medium', 'high', 'xhigh', 'max'])},
  {id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5', section: 'more', efforts: []},
]};

async function open(page: Page, answers: Record<string, unknown>, agent = 'claude') {
  await page.goto('/');
  await page.evaluate(async ([answers, agent]) => {
    const sent: unknown[] = [];
    (window as unknown as {sent: unknown[]}).sent = sent;
    const {mountAgentModelHarness} = await import('/e2e/fixtures/AgentModelHarness.tsx');
    mountAgentModelHarness((async (command: string, args: unknown) => { sent.push([command, args]); return (answers as Record<string, unknown>)[command]; }) as never, agent as 'claude' | 'opencode' | 'cline' | 'gemini' | 'grok' | 'antigravity');
  }, [answers, agent] as const);
}
const sent = (page: Page) => page.evaluate(() => (window as unknown as {sent: [string, Record<string, unknown>][]}).sent);

test('the badge opens the host list and applies one change, on a phone and a desktop', async ({page, isMobile}) => {
  await open(page, {agent_models_list: catalog, agent_models_set: {schemaVersion: 1, result: 'applied', observed: {model: 'claude-opus-5-5', effort: 'medium'}}});
  const chip = page.getByRole('button', {name: 'Model Sonnet 5.5, effort high. Change'});
  await chip.click();
  const dialog = page.getByRole('dialog', {name: 'Model and effort'});
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox(), viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  if (isMobile) expect(box!.y + box!.height).toBeGreaterThan(viewport.height * .5); // a bottom sheet
  await expect(dialog.getByRole('option')).toHaveCount(2);
  await expect(dialog.getByRole('option', {name: /Sonnet 5.5/})).toHaveAttribute('aria-selected', 'true');
  for (const target of [...await dialog.getByRole('option').all(), ...await dialog.getByRole('radio').all()]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(dialog.getByRole('radio')).toHaveText(['low', 'medium', 'high', 'extra high', 'max']);
  await dialog.getByRole('option', {name: /Opus 5.5/}).click();
  await expect(dialog).toBeHidden();
  const [, set] = (await sent(page)).find(([command]) => command === 'agent_models_set')!;
  expect(set).toMatchObject({paneId: '%7', model: 'claude-opus-5-5'});
  await expect(page.getByRole('button', {name: 'Model Opus 5.5, effort medium. Change'})).toBeFocused();
});

test('an Antigravity badge names the model and effort its hook reports and applies another effort', async ({page}) => {
  const agy = {...catalog, agent: 'antigravity', capability: {...catalog.capability, mechanism: 'agyModelCommand'}, models: [{id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: efforts(['low', 'medium', 'high'])}]};
  await open(page, {agent_models_list: agy, agent_models_set: {schemaVersion: 1, result: 'applied', observed: {model: 'gemini-3.8-flash', effort: 'high'}}}, 'antigravity');
  await page.getByRole('button', {name: 'Model Gemini 3.8 Flash, effort medium. Change'}).click();
  const dialog = page.getByRole('dialog', {name: 'Model and effort'});
  await expect(dialog).toContainText('Antigravity also saves this choice as its default for new sessions.');
  await dialog.getByRole('radio', {name: 'high'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', {name: 'Model Gemini 3.8 Flash, effort high. Change'})).toBeVisible();
});

test('Escape closes the picker and returns focus to the badge', async ({page}) => {
  await open(page, {agent_models_list: catalog});
  const chip = page.getByRole('button', {name: 'Model Sonnet 5.5, effort high. Change'});
  await chip.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(chip).toBeFocused();
});

test('an agent that cannot switch shows its reason, not a list', async ({page}) => {
  await open(page, {agent_models_list: {...catalog, models: [], capability: {...catalog.capability, canModel: false, canEffort: false, readOnly: 'agent_cannot_switch'}}});
  await page.getByRole('button', {name: /^Model Sonnet 5.5, effort high\. Claude Code can't change model from here\.$/}).click();
  await expect(page.locator('.agent-status-bar').getByRole('status')).toHaveText("Claude Code can't change model from here.");
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('OpenCode models are grouped by provider and a change is sent by session id with no pane', async ({page}) => {
  const variant = (id: string) => ({id});
  await open(page, {
    agent_models_list: {schemaVersion: 1, agent: 'opencode', capability: {version: 1, canModel: true, canEffort: true, midTurn: 'queue', mechanism: 'openCodeService'}, current: {model: 'openai/gpt-5', effort: 'low'}, models: [
      {id: 'openai/gpt-5', name: 'GPT-5', section: 'main', group: 'openai', reportedAs: 'gpt-5', efforts: ['low', 'high'].map(variant)},
      {id: 'github-copilot/gpt-5', name: 'GPT-5 (Copilot)', section: 'main', group: 'github-copilot', reportedAs: 'gpt-5', efforts: []}]},
    agent_models_set: {schemaVersion: 1, result: 'applied', observed: {model: 'openai/gpt-5', effort: 'high'}},
  }, 'opencode');
  await page.getByRole('button', {name: 'Model GPT-5, effort low. Change'}).click();
  const dialog = page.getByRole('dialog', {name: 'Model and effort'});
  await expect(dialog.getByRole('group')).toHaveCount(2);
  await expect(dialog.getByRole('option', {name: 'GPT-5', exact: true})).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('radio', {name: 'high'}).click();
  await expect(dialog).toBeHidden();
  const [, set] = (await sent(page)).find(([command]) => command === 'agent_models_set')!;
  expect(set).toMatchObject({agentSessionId: 'ses_1', model: 'openai/gpt-5', effort: 'high'});
  expect(set.paneId).toBeUndefined();
  await expect(page.getByRole('button', {name: 'Model GPT-5, effort high. Change'})).toBeFocused();
});

test('a state-only agent shows the model its settings name as configured, with its reason, on a phone and a desktop', async ({page}) => {
  const cline = {schemaVersion: 1, agent: 'cline', current: {model: 'anthropic/claude-sonnet-4.5', effort: 'high'}, models: [], capability: {version: 1, canModel: false, canEffort: false, midTurn: 'refuse', mechanism: 'providerSettings', readOnly: 'agent_cannot_switch'}};
  await open(page, {agent_models_list: cline}, 'cline');
  const chip = page.getByRole('button', {name: "Model anthropic/claude-sonnet-4.5, effort high. Cline can't change model from here."});
  await expect(chip).toHaveAttribute('title', "Set in Cline's settings; the running session may use another.");
  await chip.click();
  await expect(page.locator('.agent-status-bar').getByRole('status')).toContainText("Cline can't change model from here.");
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Gemini CLI: its models are read when the badge opens, with no effort and the reason', async ({page}) => {
  const models = [{id: 'auto', name: 'Auto', description: 'Let Gemini CLI decide', section: 'main', efforts: []}, {id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', section: 'main', efforts: []},
    {id: 'gemini-3-flash-preview', name: 'gemini-3-flash-preview', section: 'main', efforts: []}];
  await open(page, {agent_models_list: {schemaVersion: 1, agent: 'gemini', models, capability: {...catalog.capability, canEffort: false}},
    agent_models_set: {schemaVersion: 1, result: 'applied', observed: {model: 'gemini-3-flash-preview'}}}, 'gemini');
  const chip = page.getByRole('button', {name: 'Model gemini-2.5-pro. Change'});
  await expect(chip).toBeVisible();
  expect(await sent(page)).toEqual([]);
  await chip.click();
  const dialog = page.getByRole('dialog', {name: 'Model and effort'});
  await expect(dialog.getByRole('option')).toHaveCount(3);
  await expect(dialog.getByRole('radiogroup')).toHaveCount(0);
  await expect(dialog.getByText('Gemini CLI has no reasoning-effort setting.')).toBeVisible();
  await dialog.getByRole('option', {name: 'gemini-3-flash-preview'}).click();
  await expect(dialog).toBeHidden();
  const [, set] = (await sent(page)).find(([command]) => command === 'agent_models_set')!;
  expect(set).toMatchObject({agent: 'gemini', model: 'gemini-3-flash-preview'});
});

test('Grok Build switches from the badge and the picker says the choice becomes its default, on a phone and a desktop', async ({page}) => {
  const models = [{id: 'grok-4.6', name: 'Grok 4.6', efforts: efforts(['low', 'high'])}, {id: 'grok-4.5', name: 'Grok 4.5', efforts: []}];
  await open(page, {agent_models_list: {schemaVersion: 1, agent: 'grok', models, capability: {...catalog.capability, mechanism: 'grokModelCommand'}},
    agent_models_set: {schemaVersion: 1, result: 'applied', observed: {model: 'grok-4.5'}}}, 'grok');
  await page.getByRole('button', {name: 'Model Grok 4.6, effort high. Change'}).click();
  const dialog = page.getByRole('dialog', {name: 'Model and effort'});
  await expect(dialog.getByText('Grok Build also saves this choice as its default for new sessions.')).toBeInViewport();
  await dialog.getByRole('option', {name: 'Grok 4.5'}).click();
  await expect(dialog).toBeHidden();
  const [, set] = (await sent(page)).find(([command]) => command === 'agent_models_set')!;
  expect(set).toMatchObject({paneId: '%7', agentSessionId: 's-1', model: 'grok-4.5'});
  await expect(page.getByRole('button', {name: 'Model Grok 4.5. Change'})).toBeVisible();
});
