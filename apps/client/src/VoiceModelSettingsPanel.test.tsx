// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installSpeechCapture } from "./test/speechCapture";
import { cleanupNativeMocks } from "./test/nativeCoreMock";
import VoicePanel from './VoicePanel';
import VoiceModelSettingsPanel from './VoiceModelSettingsPanel';
import { catalogEntry, type DownloadCall, downloadFixture } from './test/voiceDownloadFixture';

vi.mock('@tauri-apps/api/core', async original => ({ ...await (await import("./test/nativeCoreMock")).mockNativeCore(original), Channel:class {onmessage:((event:unknown)=>void)|undefined;} }));
afterEach(() => { cleanupNativeMocks(); vi.useRealTimers(); vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });
const noop=()=>{};
const downloadButton=()=>screen.findByRole('button',{name:'Download selected model'}) as Promise<HTMLButtonElement>;

it('downloads only on explicit click, shows bounded progress and selects the installed model',async()=>{
  const fixture=downloadFixture();render(<VoiceModelSettingsPanel disabled={false} onBusy={noop}/>);
  const button=await downloadButton();
  expect(invoke).not.toHaveBeenCalledWith('voice_download_model',expect.anything(), { headers: { "X-Lazysh-Access": expect.any(String) } });
  fireEvent.click(button);
  const request=vi.mocked(invoke).mock.calls.find(([name])=>name==='voice_download_model')![1] as DownloadCall;
  expect(request.id).toBe('tiny.en');expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(request).not.toHaveProperty('url');expect(request).not.toHaveProperty('sha256');
  expect((screen.getByLabelText('Import model') as HTMLInputElement).disabled).toBe(true);
  await act(async()=>{request.events.onmessage({requestId:request.requestId,received:100,total:catalogEntry.bytes,stage:'downloading'});});
  expect(screen.getByRole('progressbar',{name:'Model download'}).getAttribute('value')).toBe('100');
  await act(async()=>{request.events.onmessage({requestId:request.requestId,received:catalogEntry.bytes,total:catalogEntry.bytes,stage:'verifying'});});
  expect(screen.getByRole('status').textContent).toContain('SHA-256');
  fixture.installed.push({id:catalogEntry.file,bytes:catalogEntry.bytes});
  await act(async()=>{fixture.complete();});
  await waitFor(()=>expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe(catalogEntry.file));
  expect(button.disabled).toBe(true);
  expect(invoke).not.toHaveBeenCalledWith('voice_transcribe',expect.anything(), { headers: { "X-Lazysh-Access": expect.any(String) } });
});
it('waits for cancellation cleanup and ignores stale download progress without installing',async()=>{
  const fixture=downloadFixture();render(<VoiceModelSettingsPanel disabled={false} onBusy={noop}/>);
  fireEvent.click(await downloadButton());
  const request=vi.mocked(invoke).mock.calls.find(([name])=>name==='voice_download_model')![1] as DownloadCall;
  fireEvent.click(screen.getByRole('button',{name:'Cancel download'}));
  expect(invoke).toHaveBeenCalledWith('voice_download_cancel',{requestId:request.requestId}, { headers: { "X-Lazysh-Access": expect.any(String) } });
  expect((screen.getByRole('button',{name:'Cancelling download…'}) as HTMLButtonElement).disabled).toBe(true);
  await act(async()=>{request.events.onmessage({requestId:request.requestId,received:catalogEntry.bytes,total:catalogEntry.bytes,stage:'installed'});});
  expect(screen.getByRole('status').textContent).toContain('Cancelling');
  await act(async()=>{fixture.fail('Model download cancelled');});
  await waitFor(()=>expect((screen.getByRole('button',{name:'Download selected model'}) as HTMLButtonElement).disabled).toBe(false));
  expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('');
  expect(screen.queryAllByRole('alert')).toEqual([]);
});
it('reports verification failure and cancels only its own in-flight download on unmount',async()=>{
  const fixture=downloadFixture();const view=render(<VoiceModelSettingsPanel disabled={false} onBusy={noop}/>);
  fireEvent.click(await downloadButton());
  await act(async()=>{fixture.fail('Model SHA-256 verification failed; no model was installed');});
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','Model SHA-256 verification failed; no model was installed');
  expect((screen.getByRole('button',{name:'Download selected model'}) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Download selected model'}));
  const request=vi.mocked(invoke).mock.calls.filter(([name])=>name==='voice_download_model').at(-1)![1] as DownloadCall;
  view.unmount();
  expect(invoke).toHaveBeenCalledWith('voice_download_cancel',{requestId:request.requestId}, { headers: { "X-Lazysh-Access": expect.any(String) } });
  expect(vi.mocked(invoke).mock.calls.map(([name])=>name)).not.toContain('voice_cancel');
  await act(async()=>{fixture.fail('Model download cancelled');});
});
it('disables downloads for an existing file and at the three-model quota',async()=>{
  const fixture=downloadFixture([{id:catalogEntry.file,bytes:catalogEntry.bytes}]);
  const view=render(<VoiceModelSettingsPanel disabled={false} onBusy={noop}/>);
  expect((await downloadButton()).disabled).toBe(true);
  view.unmount();
  fixture.installed.splice(0,1,{id:'one.bin',bytes:1024},{id:'two.bin',bytes:1024},{id:'three.bin',bytes:1024});
  render(<VoiceModelSettingsPanel disabled={false} onBusy={noop}/>);
  expect((await downloadButton()).disabled).toBe(true);
  expect(screen.getByText(/maximum three/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith('voice_download_model',expect.anything(), { headers: { "X-Lazysh-Access": expect.any(String) } });
});
it('removes the selected model and rereads the installed list',async()=>{
  const fixture=downloadFixture([{id:'one.bin',bytes:2048}]);
  vi.mocked(invoke).mockImplementation(async command=>{
    if(command==='voice_models')return [...fixture.installed];
    if(command==='voice_remove_model'){fixture.installed.length=0;return;}
    return [];
  });
  render(<VoiceModelSettingsPanel disabled={false} onBusy={noop}/>);
  await waitFor(()=>expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('one.bin'));
  fireEvent.click(screen.getByRole('button',{name:'Remove selected model'}));
  expect(invoke).toHaveBeenCalledWith('voice_remove_model',{id:'one.bin'},{ headers: { "X-Lazysh-Access": expect.any(String) } });
  await waitFor(()=>expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe(''));
});
it('locks every control while dictation is recording or transcribing',async()=>{
  downloadFixture([{id:'one.bin',bytes:2048}]);render(<VoiceModelSettingsPanel disabled onBusy={noop}/>);
  await waitFor(()=>expect(screen.getByRole('option',{name:/one\.bin/})).toBeTruthy());
  expect((await downloadButton()).disabled).toBe(true);
  for(const label of ['Import model','Model','Downloadable model'])expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button',{name:'Remove selected model'}) as HTMLButtonElement).disabled).toBe(true);
});

function VoiceWithSettings() {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[recording,setRecording]=useState(false);
  return <><VoicePanel settingsBusy={busy} onBusyChange={setRecording}/><button onClick={()=>setOpen(!open)}>Settings</button>{open && <VoiceModelSettingsPanel disabled={recording} onBusy={setBusy}/>}</>;
}
it('blocks recording while the model page is open, rereads models once it closes and never cancels dictation',async()=>{
  const installed:{id:string;bytes:number}[]=[];
  vi.mocked(invoke).mockImplementation(async command=>{
    if(command==='voice_models')return [...installed];
    if(command==='voice_model_catalog')return [];
    return undefined;
  });
  const {microphone}=installSpeechCapture();
  render(<VoiceWithSettings/>);
  fireEvent.click(screen.getByRole('button',{name:'Settings'}));
  await waitFor(()=>expect((screen.getByRole('button',{name:'Record speech'}) as HTMLButtonElement).disabled).toBe(true));
  installed.push({id:'ggml-tiny.bin',bytes:2048});
  fireEvent.click(screen.getByRole('button',{name:'Settings'}));
  await waitFor(()=>expect(screen.getByLabelText('Model')).toHaveProperty('value','ggml-tiny.bin'));
  expect((screen.getByRole('button',{name:'Record speech'}) as HTMLButtonElement).disabled).toBe(false);
  expect(microphone).not.toHaveBeenCalled();
  expect(vi.mocked(invoke).mock.calls.map(([name])=>name)).not.toContain('voice_cancel');
});
it('keeps an active recording and its native cancel untouched when the model page closes',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='voice_models'?[{id:'ggml-tiny.bin',bytes:2048}]:[]);
  installSpeechCapture();
  render(<VoiceWithSettings/>);
  await waitFor(()=>expect(screen.getByLabelText('Model')).toHaveProperty('value','ggml-tiny.bin'));
  fireEvent.click(screen.getByRole('button',{name:'Record speech'}));
  await screen.findByRole('button',{name:'Stop and transcribe'});
  fireEvent.click(screen.getByRole('button',{name:'Settings'}));
  expect((screen.getByLabelText('Import model') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Settings'}));
  expect(screen.getByRole('button',{name:'Stop and transcribe'})).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.map(([name])=>name)).not.toContain('voice_cancel');
});
