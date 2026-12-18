import { LocalUiError } from './i18n/localError';

export type AppleCapability = {
  available: boolean;
  reason: string;
  supportedLanguages: string[];
  installedLanguages: string[];
  reservedLanguages: string[];
};
export function appleCapability(value: unknown): AppleCapability {
  const capability = value as AppleCapability;
  if (!capability || typeof capability.available !== 'boolean' || typeof capability.reason !== 'string' || capability.reason.length > 1024
    || !Array.isArray(capability.supportedLanguages) || !Array.isArray(capability.installedLanguages) || !Array.isArray(capability.reservedLanguages)
    || capability.supportedLanguages.length > 300 || capability.installedLanguages.length > 300 || capability.reservedLanguages.length > 300
    || [...capability.supportedLanguages, ...capability.installedLanguages, ...capability.reservedLanguages]
      .some(code => typeof code !== 'string' || code.length > 64 || !/^[a-zA-Z0-9-]+$/.test(code)))
    throw new LocalUiError('voiceInvalidApple');
  return capability;
}
