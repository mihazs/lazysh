import {LocalUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import {t, useUi} from './i18n/core';
import { useEffect,useRef,useState } from 'react';
import { chromeColors, exportTheme, parseThemeImport, type ImportedTheme } from './themeImport';
import { readClipboardText, useClipboardPlatform } from './deviceClipboard';
import ThemeQrPanel from './ThemeQrPanel';
import {afterPreferenceSave, type Preferences} from './preferences';

type ImportMessage = {kind:'error';cause:UiErrorCause}|{kind:'notice';notice:'exported'|'applied'};
const noticeKeys={exported:'themeSelectTheExportedTextToCopyIt',applied:'themeThemeAppliedToAppAndTerminal'} as const;
type Props = {preferences: Preferences; apply: (patch: Partial<Preferences>) => boolean | Promise<boolean>};
export default function ThemeImportPanel({preferences,apply}: Props) {
  useUi();
  const [source,setSource]=useState(''),[name,setName]=useState(t("appImportedTheme")),[mode,setMode]=useState<'dark'|'light'>('dark');
  const details=useRef<HTMLDetailsElement>(null);
  const qrIntent=useRef(0),qrCancel=useRef<(()=>void)|null>(null);
  const invalidateQr=()=>{qrIntent.current++;qrCancel.current?.();};
  const [preview,setPreview]=useState<ImportedTheme>(),[output,setOutput]=useState(''),[message,setMessage]=useState<ImportMessage>();
  // Same platform path as terminal Paste: Android reads natively, other targets use the browser API.
  const clipboardPlatform=useClipboardPlatform(),clipboardRead=useRef<AbortController|null>(null),[reading,setReading]=useState(false);
  useEffect(()=>()=>{clipboardRead.current?.abort();clipboardRead.current=null;},[]);
  function review(input=source) {
    invalidateQr();
    setPreview(undefined);setMessage(undefined);
    try {setPreview(parseThemeImport(input,{name,mode}));} catch(error) {setMessage({kind:'error',cause:error instanceof LocalUiError?error:String(error)});}
  }
  function share(format:'json'|'code'|'link') {
    invalidateQr();
    try {
      const palette=preferences.customTheme ?? undefined;
      if (!palette) throw new LocalUiError('themeImportAThemeBeforeExportingIt');
      const value={v:1 as const,...(preferences.customThemeInfo??{name,mode}),colors:palette};
      setOutput(exportTheme(value)[format]);setMessage({kind:'notice',notice:'exported'});
    } catch(error) {setMessage({kind:'error',cause:error instanceof LocalUiError?error:String(error)});}
  }
  async function paste() {
    invalidateQr();
    if (clipboardRead.current) return;
    // Platform metadata is never fetched inside this gesture; a retry needs a new click.
    if (clipboardPlatform.phase!=='ready') {
      // A failed check still answers the tap, while the retry prepares the next read.
      if (clipboardPlatform.phase==='error') setMessage({kind:'error',cause:new LocalUiError('themeClipboardCouldNotBeReadPasteTheThemeInto')});
      void clipboardPlatform.retry();return;
    }
    const read=new AbortController();clipboardRead.current=read;setReading(true);
    try {
      const value=await readClipboardText(read.signal);
      if (read.signal.aborted) return;
      // Oversized input never replaces the draft; validation still reports the size error.
      if (value.length<=16384) setSource(value);
      review(value);
    } catch {if(!read.signal.aborted)setMessage({kind:'error',cause:new LocalUiError('themeClipboardCouldNotBeReadPasteTheThemeInto')});}
    finally {if(clipboardRead.current===read){clipboardRead.current=null;setReading(false);}}
  }
  return <details ref={details} onToggle={event=>{if(!event.currentTarget.open)invalidateQr();}}><summary onClick={()=>{if(details.current?.open)invalidateQr();}}>{t("themeImportAndShareTheme")}</summary>
    <p>{t("themePasteJSONOrALazyshThemeShareCodeNothing")}</p>
    <label>{t("themeThemeName")}<input maxLength={80} value={name} onChange={event=>{invalidateQr();setName(event.target.value);setPreview(undefined);}} /></label>
    <label>{t("themeThemeMode")}<select value={mode} onChange={event=>{invalidateQr();setMode(event.target.value as 'dark'|'light');setPreview(undefined);}}><option value="dark">{t("themeDark")}</option><option value="light">{t("themeLight")}</option></select></label>
    <label>{t("themeThemeJSONOrShareCode")}<textarea aria-label={t("themeThemeJSONOrShareCode")} maxLength={16384} value={source} onChange={event=>{invalidateQr();setSource(event.target.value);setPreview(undefined);}} /></label>
    <button type="button" onClick={()=>review()}>{t("themePreviewTheme")}</button>
    <button type="button" disabled={reading || clipboardPlatform.phase==='loading'} onClick={()=>void paste()}>{t("themeReadThemeFromClipboard")}</button>
    {preferences.customTheme && <button type="button" onClick={()=>review(JSON.stringify(preferences.customThemeInfo ? {v:1,...preferences.customThemeInfo,colors:preferences.customTheme} : preferences.customTheme))}>{t("themeReviewSavedPalette")}</button>}
    <ThemeQrPanel intent={qrIntent} cancelRef={qrCancel} onDecoded={payload=>review(payload)}/>
    {preview && <section className="theme-preview" aria-label={t("themeThemePreview")} style={chromeColors(preview)}>
      <h3>{preview.name}</h3><p>{preview.mode === 'light' ? t("themeLight") : t("themeDark")}{" "}{t("themeThemeLazysh")}</p>
      <pre style={{background:preview.colors.background,color:preview.colors.foreground}}>agent $ ready for review</pre>
      <button type="button" onClick={()=>{invalidateQr();afterPreferenceSave(apply({customTheme:preview.colors,customThemeInfo:{name:preview.name,mode:preview.mode},theme:'custom',appTheme:'custom'}),()=>{setPreview(value=>value===preview?undefined:value);setMessage({kind:'notice',notice:'applied'});});}}>{t("themeApplyToAppAndTerminal")}</button>
      <button type="button" onClick={()=>{invalidateQr();setPreview(undefined);}}>{t("themeCancelPreview")}</button>
    </section>}
    {message && (message.kind==='notice' || message.cause!=='') && <p role="status">{message.kind==='error'?uiErrorText(message.cause):t(noticeKeys[message.notice])}</p>}
    <button type="button" disabled={!preferences.customTheme} onClick={()=>share('json')}>{t("themeExportThemeJSON")}</button>
    <button type="button" disabled={!preferences.customTheme} onClick={()=>share('code')}>{t("themeExportThemeShareCode")}</button>
    <button type="button" disabled={!preferences.customTheme} onClick={()=>share('link')}>{t("themeExportThemeLink")}</button>
    {output && <label>{t("themeExportedTheme")}<textarea aria-label={t("themeExportedTheme")} readOnly value={output} onFocus={event=>event.currentTarget.select()} /></label>}
    <p>{t('themeQrLimits')}</p>
  </details>;
}
