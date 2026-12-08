import {vi} from 'vitest';
import {render} from '@testing-library/react';
import AgentPickerDock from '../AgentPickerDock';
import {fakeTerminal} from './agentDialogScreens';

/** The picker dock of session `s` over a fake terminal that shows `rows`, answerable, with a guard that passes. */
export function mountPicker(rows: string[], props: Partial<Parameters<typeof AgentPickerDock>[0]> = {}) {
  const screenOf = fakeTerminal(rows);
  const onShowTerminal = vi.fn(), guard = vi.fn(async () => true);
  render(<AgentPickerDock sessionId="s" shown terminal={screenOf.terminal} answerable guard={guard} onShowTerminal={onShowTerminal} {...props}/>);
  return {onShowTerminal, guard, screenOf};
}
