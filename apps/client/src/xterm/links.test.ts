// @vitest-environment jsdom
import {describe,expect,it} from 'vitest';
import {findUrls,type Rows} from '../terminalLinks';

const urls=(rows:Rows,cols:number,line:number)=>findUrls(rows,cols,line).map(link=>link.text);
const long='https://example.com/docs/guides/getting-started/installation?ref=terminal&lang=en#section-two';

describe('with a real xterm buffer',()=>{
  async function terminalWith(cols:number,output:string) {
    const {Terminal}=await import('@xterm/xterm');
    const terminal=new Terminal({cols,rows:12,allowProposedApi:false});
    await new Promise<void>(resolve=>terminal.write(output,resolve));
    return terminal;
  }
  it('reads rows xterm soft-wrapped itself, wide characters and the scrollback included',async()=>{
    const terminal=await terminalWith(24,`${'x\r\n'.repeat(14)}世界 ${long} done\r\n`);
    expect(terminal.buffer.active.baseY).toBeGreaterThan(0);
    const first=terminal.buffer.active.length-1-Math.ceil((`世界 ${long} done`.length+2)/24);
    const hits=[...Array(8).keys()].map(offset=>urls(terminal.buffer.active,24,first+offset+1));
    expect(hits.filter(list=>list.length).every(list=>list.length===1&&list[0]===long)).toBe(true);
    expect(hits.filter(list=>list.length).length).toBeGreaterThanOrEqual(4);
    terminal.dispose();
  });
  it('asks the link provider for one logical URL and activates it with the whole text',async()=>{
    const {installTerminalLinks}=await import('./links');
    const terminal=await terminalWith(20,`go ${long}\r\n`);
    let provider!:{provideLinks:(line:number,callback:(links:{text:string;activate:(event:MouseEvent,text:string)=>void}[]|undefined)=>void)=>void};
    terminal.registerLinkProvider=candidate=>{provider=candidate as typeof provider;return {dispose(){}};};
    const opened:string[]=[];
    installTerminalLinks(terminal,url=>opened.push(url));
    const links=await new Promise<{text:string;activate:(event:MouseEvent,text:string)=>void}[]|undefined>(resolve=>provider.provideLinks(3,resolve));
    expect(links?.map(link=>link.text)).toEqual([long]);
    // WebKitGTK emits a synthetic primary-looking mouseup while the right button remains held.
    links![0].activate(new MouseEvent('mouseup',{button:0,buttons:2}),links![0].text);
    expect(opened).toEqual([]);
    links![0].activate(new MouseEvent('click'),links![0].text);
    expect(opened).toEqual([long]);
    expect(typeof terminal.options.linkHandler?.activate).toBe('function');
    terminal.options.linkHandler?.activate(new MouseEvent('click'),'https://hyperlink.example/osc8',{start:{x:1,y:1},end:{x:2,y:1}});
    expect(opened.at(-1)).toBe('https://hyperlink.example/osc8');
    terminal.dispose();
  });
  describe('a tap with a finger',()=>{
    const CELL={width:8,height:16};
    async function openedTerminal(output:string,beforeOpen?:(terminal:import('@xterm/xterm').Terminal)=>void) {
      const terminal=await terminalWith(40,output);
      beforeOpen?.(terminal);
      // xterm reads the pixel ratio and its changes through matchMedia, which jsdom lacks.
      window.matchMedia??=((query:string)=>({matches:false,media:query,onchange:null,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){},dispatchEvent:()=>false})) as typeof window.matchMedia;
      const host=document.createElement('div');
      document.body.append(host);
      terminal.open(host);
      // jsdom has no layout: give the screen one box so a point maps to a cell.
      const screen=terminal.element!.querySelector('.xterm-screen')!;
      screen.getBoundingClientRect=()=>({left:0,top:0,right:terminal.cols*CELL.width,bottom:terminal.rows*CELL.height,width:terminal.cols*CELL.width,height:terminal.rows*CELL.height,x:0,y:0,toJSON(){}});
      return terminal;
    }
    const press=(terminal:import('@xterm/xterm').Terminal,pointerType:string,column:number,row:number)=>{
      const down=new MouseEvent('pointerdown',{bubbles:true});
      Object.defineProperty(down,'pointerType',{value:pointerType});
      terminal.element!.dispatchEvent(down);
      terminal.element!.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:column*CELL.width+3,clientY:row*CELL.height+3}));
    };
    const settled=()=>new Promise(resolve=>setTimeout(resolve,0));
    // Row 0 is "see ~/notes/todo.txt now": the path covers columns 4 to 20.
    const output='see ~/notes/todo.txt now\r\n';

    it('opens the path under it once the host confirms the file, before any hover',async()=>{
      const {installTerminalLinks}=await import('./links');
      const terminal=await openedTerminal(output);
      const opened:string[]=[];
      installTerminalLinks(terminal,()=>{},{exists:async()=>true,open:link=>opened.push(link.path)});
      press(terminal,'touch',10,0);
      await settled();
      expect(opened).toEqual(['~/notes/todo.txt']);
      terminal.dispose();
    });
    it('opens the path when the links were installed before the terminal was opened, as the pane does',async()=>{
      const {installTerminalLinks}=await import('./links');
      const opened:string[]=[];
      const terminal=await openedTerminal(output,unopened=>{installTerminalLinks(unopened,()=>{},{exists:async()=>true,open:link=>opened.push(link.path)});});
      press(terminal,'touch',10,0);
      await settled();
      expect(opened).toEqual(['~/notes/todo.txt']);
      terminal.dispose();
    });
    it.each(['newer tap','disposal'])('ignores an older path check after %s',async(replacement)=>{
      const {installTerminalLinks}=await import('./links');
      const terminal=await openedTerminal(output+'see /other/new.txt now\r\n');
      const opened:string[]=[];
      let confirmFirst!:(exists:boolean)=>void;
      const first=new Promise<boolean>(resolve=>{confirmFirst=resolve;});
      const links=installTerminalLinks(terminal,()=>{},{
        exists:link=>link.path==='~/notes/todo.txt'?first:Promise.resolve(true),
        open:link=>opened.push(link.path),
      });
      press(terminal,'touch',10,0);
      if(replacement==='newer tap')press(terminal,'touch',10,1);
      else links.dispose();
      await settled();
      confirmFirst(true);
      await first;
      if(replacement==='newer tap')links.dispose();
      terminal.dispose();
      expect(opened).toEqual(replacement==='newer tap'?['/other/new.txt']:[]);
    });
    describe('the link menu',()=>{
      const target='https://ex.invalid/o?x=1&y=(2)';
      // Row 0 is "visit <url>, ok": the URL covers columns 6 to 34, the comma and prose after it are not part of it.
      const text=`visit ${target}, ok\r\n\x1b]8;;https://owned.invalid/real\x1b\\https://shown.invalid/label\x1b]8;;\x1b\\\r\n`;
      const rightClick=(terminal:import('@xterm/xterm').Terminal,column:number,row:number,init:MouseEventInit={})=>{
        const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:column*CELL.width+3,clientY:row*CELL.height+3,...init});
        terminal.element!.dispatchEvent(event);
        return event;
      };
      it('finds the whole address under a cell, trailing punctuation left out, and the target of a hyperlink rather than its text',async()=>{
        const {urlAt}=await import('./links');
        const terminal=await openedTerminal(text);
        expect(urlAt(terminal,{x:10,y:0})).toBe(target);
        expect(urlAt(terminal,{x:1,y:0})).toBeUndefined();
        expect(urlAt(terminal,{x:target.length+6,y:0})).toBeUndefined();
        expect(urlAt(terminal,{x:3,y:1})).toBe('https://owned.invalid/real');
        terminal.dispose();
      });
      it('shows the menu for a right click over a URL, never opens it, and leaves a click elsewhere or a program that owns the mouse alone',async()=>{
        const {installTerminalLinks}=await import('./links');
        const terminal=await openedTerminal(text);
        const opened:string[]=[],menus:unknown[][]=[];
        installTerminalLinks(terminal,url=>opened.push(url),undefined,(...args)=>menus.push(args));
        const over=rightClick(terminal,10,0);
        expect(over.defaultPrevented).toBe(true);
        expect(menus).toEqual([[target,{x:10*CELL.width+3,y:3,pointer:'mouse'}]]);
        expect(rightClick(terminal,1,0).defaultPrevented).toBe(false);
        expect(rightClick(terminal,3,1,{}).defaultPrevented).toBe(true);
        expect(menus.at(-1)?.[0]).toBe('https://owned.invalid/real');
        await new Promise<void>(resolve=>terminal.write('\x1b[?1000h',resolve));
        expect(rightClick(terminal,10,0).defaultPrevented).toBe(false);
        expect(rightClick(terminal,10,0,{shiftKey:true}).defaultPrevented).toBe(true);
        expect(menus).toHaveLength(3);
        expect(opened).toEqual([]);
        terminal.dispose();
      });
      it('opens a URL only for the primary button',async()=>{
        const {installTerminalLinks}=await import('./links');
        const terminal=await openedTerminal(text);
        const opened:string[]=[];
        installTerminalLinks(terminal,url=>opened.push(url),undefined,()=>{});
        terminal.options.linkHandler?.activate(new MouseEvent('mouseup',{button:2}),'https://owned.invalid/real',{start:{x:1,y:2},end:{x:2,y:2}});
        terminal.options.linkHandler?.activate(new MouseEvent('mouseup',{button:0,buttons:2}),'https://owned.invalid/real',{start:{x:1,y:2},end:{x:2,y:2}});
        expect(opened).toEqual([]);
        terminal.options.linkHandler?.activate(new MouseEvent('mouseup',{button:0}),'https://owned.invalid/real',{start:{x:1,y:2},end:{x:2,y:2}});
        expect(opened).toEqual(['https://owned.invalid/real']);
        terminal.dispose();
      });
    });
    it('opens nothing for a tap beside the path, a path the host does not have, a mouse click or after the links are disposed',async()=>{
      const {installTerminalLinks}=await import('./links');
      const terminal=await openedTerminal(output);
      const opened:string[]=[];
      let exists=true;
      const links=installTerminalLinks(terminal,()=>{},{exists:async()=>exists,open:link=>opened.push(link.path)});
      press(terminal,'touch',1,0);
      press(terminal,'touch',30,0);
      press(terminal,'mouse',10,0);
      exists=false;
      press(terminal,'touch',10,0);
      await settled();
      expect(opened).toEqual([]);
      exists=true;
      links.dispose();
      press(terminal,'touch',10,0);
      await settled();
      expect(opened).toEqual([]);
      terminal.dispose();
    });
  });
});
