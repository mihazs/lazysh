import {LocalUiError} from './i18n/localError';
import HostPolicySwitches,{type HostPolicyForm} from './HostPolicySwitches';

type Policy={schemaVersion:1;revision:number;nestedAgentSuppressionEnabled:boolean;suppressWhileDesktopUnlocked:boolean};
const fields=['schemaVersion','revision','nestedAgentSuppressionEnabled','suppressWhileDesktopUnlocked'];
export function parseNotificationPolicy(value:unknown):Policy {
  const policy=value as Policy|null;
  if(!policy || typeof policy!=='object' || Array.isArray(policy) || Object.keys(policy).some(key=>!fields.includes(key)) || policy.schemaVersion!==1 || !Number.isSafeInteger(policy.revision) || policy.revision<0
    || typeof policy.nestedAgentSuppressionEnabled!=='boolean' || typeof policy.suppressWhileDesktopUnlocked!=='boolean')throw new LocalUiError('companionUnsupported');
  return policy;
}
const form:HostPolicyForm<Policy,{nested:boolean;unlocked:boolean}>={
  get:'get_notification_policy',update:'update_notification_policy',companionRequired:'notification_policy_companion_required',
  parse:parseNotificationPolicy,
  draft:policy=>({nested:policy.nestedAgentSuppressionEnabled,unlocked:policy.suppressWhileDesktopUnlocked}),
  payload:draft=>({nestedAgentSuppressionEnabled:draft.nested,suppressWhileDesktopUnlocked:draft.unlocked}),
  legend:'notificationsLegend',save:'notificationsSave',saved:'notificationsSaved',unsupported:'notificationsUnsupported',
  switches:[{field:'nested',label:'notificationsNested',hint:'notificationsNestedHint'},{field:'unlocked',label:'notificationsUnlocked',hint:'notificationsUnlockedHint'}],
};
export default function NotificationSwitches(props:{sessionId:string;visible:boolean;reload:number}) {
  return <HostPolicySwitches form={form} {...props}/>;
}
