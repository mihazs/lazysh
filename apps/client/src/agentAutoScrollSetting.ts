import {useSyncExternalStore} from 'react';
import {deviceSettingSubscriber} from './deviceSetting';

/** "Auto-scroll long titles": the Agent view header loops through a title or chips that do not fit. On by default; device-local, sync never carries it. */
export const agentAutoScrollKey = 'lazysh.agent-auto-scroll.v1';
const changed = 'lazysh-agent-auto-scroll';
let fallback = true;

function read() {
  try { return localStorage.getItem(agentAutoScrollKey) !== 'false'; } catch { return fallback; }
}

export function setAgentAutoScroll(value: boolean) {
  fallback = value;
  try { localStorage.setItem(agentAutoScrollKey, String(value)); } catch { /* Storage is blocked: the choice holds until the app restarts. */ }
  window.dispatchEvent(new Event(changed));
}

const subscribe = deviceSettingSubscriber(changed);

export function useAgentAutoScroll() { return useSyncExternalStore(subscribe, read, () => true); }
