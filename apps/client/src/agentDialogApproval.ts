import type {LiftedDialog} from './agentDialogLift';
import type {bindProtectedInvoke} from './access';

const agents: Readonly<Record<string, 'claude' | 'codex' | 'opencode'>> = {'Claude Code': 'claude', Codex: 'codex', OpenCode: 'opencode'};
/** Claude's plan approval and Codex's edit approval have no dialog id. */
const approvalTitle = /^(?:Claude has written up a plan|Would you like to make the following edits)\b/;

export type ApprovalAnswer = Readonly<{agent: 'claude' | 'codex' | 'opencode'; decision: 'allow' | 'deny'; prompt: string}>;

/** What an answered dialog allowed or denied: `option` is the chosen row, none for a cancelled dialog. Nothing for a dialog
 * that is not an approval (a model picker, a question) or a row that decides nothing yet (one that opens a text box). */
export function approvalAnswer(agent: string, dialog: LiftedDialog, option?: string): ApprovalAnswer | undefined {
  if (dialog.id !== 'approval' && dialog.id !== 'permission' && !approvalTitle.test(dialog.title)) return undefined;
  const decision = option === undefined || /^(?:No|Reject)\b/.test(option) ? 'deny' : /^(?:Yes|Allow)\b/.test(option) ? 'allow' : undefined;
  return agents[agent] && decision ? {agent: agents[agent], decision, prompt: dialog.signature} : undefined;
}

/** Reports the answer to the host of the terminal for `approval-history`. The agent already has the answer, so a failure
 * (an older companion has no such command) is not shown. */
export const approvalRecorder = (invoke: ReturnType<typeof bindProtectedInvoke>, sessionId: string, agentSessionId: string, paneId?: string | null) => (answered: ApprovalAnswer) => {
  invoke('record_dialog_approval', {sessionId, agentSessionId, paneId: paneId ?? null, ...answered})?.catch(() => {});
};
