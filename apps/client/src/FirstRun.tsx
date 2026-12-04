import {t, useUi} from './i18n/core';

type Props = {
  hasHost: boolean;
  connected: boolean;
  companionReady: boolean;
  monitoring: boolean;
  native: boolean;
  addHost: () => void;
  connectHost: () => void;
  openCompanion: () => void;
  openInbox: () => void;
};

export default function FirstRun({hasHost, connected, companionReady, monitoring, native, addHost, connectHost, openCompanion, openInbox}: Props) {
  useUi();
  if (hasHost && companionReady && monitoring) return null;
  return <section className="first-run" aria-label={t('firstRunTitle')}>
    <h2>{t('firstRunTitle')}</h2>
    <ol>
      <li><span>{t(hasHost ? 'firstRunDone' : 'firstRunTodo')}</span><button type="button" disabled={!native} onClick={hasHost ? connectHost : addHost}>{t(hasHost ? 'firstRunConnect' : 'firstRunAddHost')}</button></li>
      <li><span>{t(companionReady ? 'firstRunDone' : 'firstRunTodo')}</span><button type="button" disabled={!connected} onClick={openCompanion}>{t('firstRunCompanion')}</button></li>
      <li><span>{t(monitoring ? 'firstRunDone' : 'firstRunTodo')}</span><button type="button" disabled={!native} onClick={openInbox}>{t('firstRunInbox')}</button></li>
    </ol>
    {!connected && hasHost && <p>{t('firstRunConnectHint')}</p>}
  </section>;
}
