import {t, useUi} from './i18n/core';

/** The agent's suggested next prompt as one tappable chip, for a touch keyboard that has no Tab or Right Arrow. It only puts the text in the field. */
export default function AgentComposerSuggestion({text, onUse}: {text: string; onUse: () => void}) {
  useUi();
  // A finger picks without taking focus from the text field, so the keyboard stays up.
  return <button type="button" className="agent-composer-suggestion" aria-label={t('agentComposerUseSuggestionOf', {text})} title={t('agentComposerUseSuggestionOf', {text})}
    onPointerDown={event => event.preventDefault()} onClick={onUse}>{t('agentComposerUseSuggestion')}</button>;
}
