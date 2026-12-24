import {useSyncExternalStore} from 'react';
import {t,useUi} from './i18n/core';
import {isHostBrowserDataSaver,onHostBrowserDataSaver,setHostBrowserDataSaver} from './hostBrowserConfirmation';

/** The device-wide Data saver choice, offered with a host's browser settings and in Preferences. */
export default function HostBrowserDataSaver() {
  useUi();
  const dataSaver=useSyncExternalStore(onHostBrowserDataSaver,isHostBrowserDataSaver,isHostBrowserDataSaver);
  return <label><input type="checkbox" checked={dataSaver} onChange={event=>setHostBrowserDataSaver(event.target.checked)}/>{t('hostBrowserDataSaver')}</label>;
}
