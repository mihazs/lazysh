import type { Page } from '@playwright/test';
import type {InvokeOptions} from '@tauri-apps/api/core';
declare global { interface Window {
  nativeFixtureInvoke: (command: string, args: Record<string, unknown>, options?:InvokeOptions) => Promise<unknown>;
  nativeFixtureEmit: (event:string,payload:unknown)=>void;
} }
/** Shared synthetic native admission; each spec retains its own command behavior. */
export async function installNativeBridge(page: Page, access = {reason:'Browser fixture', generation:'0'}, options:{nativeLocale?:boolean;nativeEvents?:boolean;clipboardAndroid?:boolean;screenReaderActive?:boolean;codexPages?:boolean;directoryLaunch?:{directoryReceipt:string;directoryMux:{kind:'tmux';tmuxServer:string}}}={}) {
  await page.addInitScript(({access,options}) => {
    let next=0;
    const callbacks=new Map<number,(value:unknown)=>void>();
    const listeners=new Map<number,{event:string;handler:number}>();
    if(options.nativeEvents) {
      Object.defineProperty(window,'__TAURI_EVENT_PLUGIN_INTERNALS__',{value:{unregisterListener(_event:string,id:number){listeners.delete(id);}}});
      window.nativeFixtureEmit=(event,payload)=>{for(const [id,listener] of listeners)if(listener.event===event)callbacks.get(listener.handler)?.({event,id,payload});};
    }
    Object.defineProperty(window, 'isTauri', {value:true});
    Object.defineProperty(window, '__TAURI_INTERNALS__', {value: {
      transformCallback: (callback:(value:unknown)=>void) => {if(!options.nativeEvents)return 1;const id=++next;callbacks.set(id,callback);return id;},
      unregisterCallback: (id:number) => {callbacks.delete(id);},
      invoke: async (command: string, args: Record<string, unknown> = {}, invokeOptions?:InvokeOptions) => {
        if(options.nativeEvents && command==='plugin:event|listen'){const id=++next;listeners.set(id,{event:String(args.event),handler:Number(args.handler)});return id;}
        if(options.nativeEvents && command==='plugin:event|unlisten'){listeners.delete(Number(args.eventId));return;}
        if (command === 'app_lock_status') return {initialized:true,supported:false,enabled:false,locked:false,...access};
        if (command === 'ui_locale_status' && !options.nativeLocale) return {nativeAuthority:false};
        if (command === 'clipboard_is_android') return options.clipboardAndroid === true;
        if (command === 'screen_reader_active') return options.screenReaderActive === true;
        if (command === 'app_lock_ready' || command === 'adopt_session') return;
        if (command === 'desktop_launch_read') return {directoryReceipt:null,hostReceipt:null,notice:null,...options.directoryLaunch};
        // Older synthetic companions continue to serve their existing transcript fixtures.
        if(!options.codexPages&&command==='agent_watch_start'&&args.page){
          (args.events as {onmessage:(event:unknown)=>void}).onmessage({type:'unavailable',reason:'companion_required'});
          return 'old-page-watch';
        }
        if(command==='agent_watch_stop'&&args.watchId==='old-page-watch')return;
        return window.nativeFixtureInvoke(command, args, invokeOptions);
      },
    }});
  }, {access,options});
}
/** Synthetic final audio only: never asks the host browser for a microphone. */
export async function installSyntheticAudio(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}});
    Object.defineProperty(window,'MediaRecorder',{value:class {
      state='inactive';mimeType='audio/webm';onstop?:()=>void;ondataavailable?:(event:{data:Blob})=>void;
      start(){this.state='recording';}
      stop(){this.state='inactive';this.ondataavailable?.({data:new Blob([new Uint8Array([0])])});this.onstop?.();}
    }});
    Object.defineProperty(window,'AudioContext',{value:class {
      async decodeAudioData(){return {sampleRate:16000,numberOfChannels:1,getChannelData:()=>new Float32Array(1600)};}
      async close(){}
    }});
  });
}

/** What an idle host answers for the host settings panel's three reads; pass it to `page.addInitScript` as its argument. */
export const idleHostSettings={
  get_companion_settings:{schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true},
  get_host_browser_settings:{schemaVersion:1,revision:0,hostBrowserEnabled:false},
  get_notification_policy:{schemaVersion:1,revision:0,nestedAgentSuppressionEnabled:false,suppressWhileDesktopUnlocked:false},
  get_account_quota_policy:{schemaVersion:1,revision:0,accountQuotaEnabled:true,collectorEnabled:true,collectorIntervalMinutes:30},
};
