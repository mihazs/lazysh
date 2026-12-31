import {expect,type Page} from '@playwright/test';
import {installNativeBridge} from './nativeBridge';

export type AppTheme='forest'|'midnight'|'paper';
const host={id:'design-host',name:'Build box',host:'build.example',port:22,username:'dev',transport:'ssh'};

/** The real app over an owned local shell that writes nothing, in the chosen bundled app theme. */
export async function openApp(page:Page,appTheme:AppTheme) {
  await installNativeBridge(page,undefined,{nativeEvents:true});
  await page.addInitScript(({appTheme,host})=>{
    let terminals=0;
    if(!sessionStorage.getItem('design-seeded')){sessionStorage.setItem('design-seeded','1');localStorage.setItem('lazysh.preferences.v1',JSON.stringify({version:1,appTheme}));}
    const replies:Record<string,unknown>={list_hosts:[host],app_icon_status:{available:false,current:'unknown',reason:'Design fixture.'},
      local_capability:{available:true,reason:'Design fixture; no shell runs.'},theme_link_status:false,
      local_write:undefined,local_resize:undefined,local_ack:undefined,local_disconnect:undefined};
    window.nativeFixtureInvoke=async command=>{
      if(command==='local_connect')return {sessionId:`local:design-${++terminals}`};
      if(command in replies)return replies[command];
      throw new Error(`Unexpected design fixture command: ${command}`);
    };
  },{appTheme,host});
  await page.goto('/');
}
export async function openLocalTerminal(page:Page,phone:boolean) {
  if(phone)await page.getByRole('button',{name:'Open hosts',exact:true}).click();
  await page.getByRole('button',{name:'Open local terminal',exact:true}).click();
  await expect(page.locator('.xterm-screen:visible').first()).toBeVisible();
}
