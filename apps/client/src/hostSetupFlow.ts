import type {api} from './bridge';
import {LocalUiError} from './i18n/localError';
import {parseCompanionInstall} from './CompanionInstallPanel';
import {planHostSetup,type HostSetupOutcome,type SetupPlan} from './hostSetup';

type SetupApi=Pick<typeof api,'installCompanion'|'installCompanionFromDevice'|'companionSetup'>;
export type SetupStep='companion'|'shim';
/** `host` has the host download the companion; `device` uploads it from this device when the host has no route to GitHub. */
export type SetupRoute='host'|'device';

/** What the host still lacks, read without changing anything; `undefined` when there is nothing to offer or the host cannot say. */
export async function readHostSetup(api:Pick<SetupApi,'companionSetup'>,sessionId:string):Promise<SetupPlan|undefined> {
  try {return planHostSetup(await api.companionSetup(sessionId,{action:'check'}));} catch {return undefined;}
}

/** Installs the companion when the plan says so, then enables the browser shim. Throws a `LocalUiError` the user can read when an item ends not as asked. */
export async function setUpHost(api:SetupApi,sessionId:string,plan:SetupPlan,route:SetupRoute,onStep:(step:SetupStep)=>void=()=>{}):Promise<void> {
  if(plan.companion) {
    onStep('companion');
    const install=route==='device'?api.installCompanionFromDevice:api.installCompanion;
    if(parseCompanionInstall(await install(sessionId,()=>{})).status==='uncertain')throw new LocalUiError('companionInstallUncertain');
  }
  onStep('shim');
  const outcome:HostSetupOutcome=await api.companionSetup(sessionId,{action:'apply',shim:true});
  if(outcome.status!=='report')throw new LocalUiError('hostSetupFailed');
  if(outcome.items.shim?.state==='unsupported')throw new LocalUiError('hostSetupUnsupported');
  if(!outcome.complete)throw new LocalUiError('hostSetupFailed');
}
