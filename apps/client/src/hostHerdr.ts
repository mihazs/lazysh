import type {api} from './bridge';
import {LocalUiError} from './i18n/localError';
import {parseManagedHerdrInstall} from './ManagedHerdrPanel';

type HerdrApi=Pick<typeof api,'installSetupManagedHerdr'>;
/** Fired after the saved hosts changed outside the hosts screen, so it reads them again. */
export const hostsChangedEvent='lazysh-hosts-changed';

export async function installAndSelectManagedHerdr(api:HerdrApi,sessionId:string):Promise<boolean> {
  const result=await api.installSetupManagedHerdr(sessionId,()=>{}) as {install?:unknown;selected?:unknown}|null;
  if(!result || typeof result.selected!=='boolean')throw new LocalUiError('managedHerdrInvalid');
  if(parseManagedHerdrInstall(result.install).status==='uncertain')throw new LocalUiError('managedHerdrUncertain');
  const {selected}=result;
  if(selected)window.dispatchEvent(new CustomEvent(hostsChangedEvent));
  return selected;
}
