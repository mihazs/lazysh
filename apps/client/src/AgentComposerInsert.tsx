import {ArrowDown, ArrowUp, History} from 'lucide-react';
import type {ReactNode} from 'react';
import {t, useUi} from './i18n/core';

/** What the strip offers for earlier prompts: the list, and one step older or newer in place. */
export type PromptHistoryChips = Readonly<{open: boolean; canOlder: boolean; canNewer: boolean; onList: () => void; onOlder: () => void; onNewer: () => void}>;

/** Quick inserts for a touch keyboard, where `/` and `@` sit on a second page and there are no arrow keys: the slash commands, the file
 * mentions and the earlier prompts. They only put text in the field; the palette that opens is the one a typed character opens. */
export default function AgentComposerInsert({commands, files, history, onCommand, onFile}: {commands: boolean; files: boolean; history?: PromptHistoryChips; onCommand: () => void; onFile: () => void}) {
  useUi();
  if (!commands && !files && !history) return null;
  // A finger picks without taking focus from the text field, so the keyboard stays up.
  const chip = (key: string, onClick: () => void, body: ReactNode, extra: {disabled?: boolean; label?: string; expanded?: boolean} = {}) =>
    <button key={key} type="button" className={extra.label ? 'agent-composer-insert-step' : undefined} disabled={extra.disabled} aria-label={extra.label} title={extra.label} aria-expanded={extra.expanded}
      onPointerDown={event => event.preventDefault()} onClick={onClick}>{body}</button>;
  return <div className="agent-composer-insert" role="group" aria-label={t('agentComposerInsert')}>
    {commands && chip('commands', onCommand, <><span aria-hidden="true">/</span>{t('agentComposerChipCommands')}</>)}
    {files && chip('files', onFile, <><span aria-hidden="true">@</span>{t('agentComposerChipFiles')}</>)}
    {history && chip('history', history.onList, <><span aria-hidden="true"><History size={14}/></span>{t('agentComposerChipHistory')}</>, {expanded: history.open})}
    {history && chip('older', history.onOlder, <ArrowUp size={16} aria-hidden="true"/>, {label: t('agentComposerHistoryOlder'), disabled: !history.canOlder})}
    {history && chip('newer', history.onNewer, <ArrowDown size={16} aria-hidden="true"/>, {label: t('agentComposerHistoryNewer'), disabled: !history.canNewer})}
  </div>;
}
