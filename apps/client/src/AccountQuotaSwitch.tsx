import {LocalUiError} from './i18n/localError';
import HostPolicySwitches,{type HostPolicyForm} from './HostPolicySwitches';

type Policy={schemaVersion:1;revision:number;accountQuotaEnabled:boolean;collectorEnabled:boolean;collectorIntervalMinutes:number};
export function parseAccountQuotaPolicy(value:unknown):Policy {
  const policy=value as Policy|null;
  // The native layer already refused unknown fields and other versions.
  if(!policy || policy.schemaVersion!==1 || !Number.isSafeInteger(policy.revision) || policy.revision<0 || typeof policy.accountQuotaEnabled!=='boolean')throw new LocalUiError('companionUnsupported');
  return policy;
}
const form:HostPolicyForm<Policy,{allowed:boolean}>={
  get:'get_account_quota_policy',update:'update_account_quota_policy',companionRequired:'account_quota_policy_companion_required',
  parse:parseAccountQuotaPolicy,
  draft:policy=>({allowed:policy.accountQuotaEnabled}),
  payload:draft=>({accountQuotaEnabled:draft.allowed}),
  legend:'accountQuotaLegend',save:'accountQuotaSave',saved:'accountQuotaSaved',unsupported:'accountQuotaUnsupported',
  switches:[{field:'allowed',label:'accountQuotaSwitch',hint:'accountQuotaHint'}],
};
export default function AccountQuotaSwitch(props:{sessionId:string;visible:boolean;reload:number}) {
  return <HostPolicySwitches form={form} {...props}/>;
}
