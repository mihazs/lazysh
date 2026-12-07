import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type KeyboardEvent,type ReactNode,type RefObject} from 'react';
import './AgentChrome.css';
import './AgentComposerAttachMenu.css';

const EDGE=8,GAP=10;
type Place={left:number;top:number;maxHeight:number;arrow:number;side:'above'|'below'};

/**
 * The paperclip's context menu: the Agent view's options-menu rows in a popover pinned to the button, above it (below when
 * there is no room), clamped to the visual viewport. It is fixed, so opening it never moves the composer. Focus goes to the
 * first row and comes back to the button on Escape, Tab or a choice; a wheel or touch drag elsewhere, or a press outside, closes it.
 */
export default function AgentComposerAttachMenu({anchor,label,onClose,children}:{anchor:RefObject<HTMLElement|null>;label:string;onClose:(restoreFocus:boolean)=>void;children:ReactNode}) {
  const root=useRef<HTMLDivElement>(null),list=useRef<HTMLDivElement>(null);
  const [place,setPlace]=useState<Place>();
  const placed=!!place;
  const rows=()=>[...list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []];
  useLayoutEffect(()=>{
    const menu=root.current,body=list.current,button=anchor.current;if(!menu||!body||!button)return;
    const fit=()=>{
      const target=button.getBoundingClientRect(),view=window.visualViewport,width=view?.width ?? window.innerWidth,height=view?.height ?? window.innerHeight,x0=view?.offsetLeft ?? 0,y0=view?.offsetTop ?? 0;
      const above=target.top-y0-EDGE-GAP,below=y0+height-target.bottom-EDGE-GAP,need=body.scrollHeight;
      const side=need<=above || above>=below?'above':'below',room=Math.max(80,side==='above'?above:below),shown=Math.min(need,room);
      const box=menu.getBoundingClientRect().width,center=target.left+target.width/2;
      const left=Math.max(x0+EDGE,Math.min(center-box/2,x0+width-EDGE-box));
      setPlace({left,top:side==='above'?target.top-GAP-shown:target.bottom+GAP,maxHeight:room,arrow:Math.max(18,Math.min(center-left,box-18)),side});
    };
    fit();
    const view=window.visualViewport;
    window.addEventListener('resize',fit);view?.addEventListener('resize',fit);view?.addEventListener('scroll',fit);
    return ()=>{window.removeEventListener('resize',fit);view?.removeEventListener('resize',fit);view?.removeEventListener('scroll',fit);};
  },[anchor]);
  // A hidden element cannot take focus, so only once it is placed.
  useEffect(()=>{if(placed && !list.current?.contains(document.activeElement))rows()[0]?.focus({preventScroll:true});},[placed]);
  useEffect(()=>{
    const outside=(event:Event)=>event.target instanceof Node && !root.current?.contains(event.target);
    const away=(event:Event)=>{if(outside(event) && !(event.target instanceof Node && anchor.current?.contains(event.target)))onClose(false);};
    const escape=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose(true);}};
    document.addEventListener('pointerdown',away,true);document.addEventListener('wheel',away,{capture:true,passive:true});document.addEventListener('touchmove',away,{capture:true,passive:true});document.addEventListener('keydown',escape,true);
    return ()=>{document.removeEventListener('pointerdown',away,true);document.removeEventListener('wheel',away,true);document.removeEventListener('touchmove',away,true);document.removeEventListener('keydown',escape,true);};
  },[anchor,onClose]);
  const move=(event:KeyboardEvent)=>{
    // Tab leaves the menu: the button takes the focus first, so the browser then moves on from it.
    if(event.key==='Tab'){onClose(true);return;}
    const items=rows(),at=items.indexOf(document.activeElement as HTMLElement);
    const next=event.key==='ArrowDown'?at+1:event.key==='ArrowUp'?at-1:event.key==='Home'?0:event.key==='End'?items.length-1:undefined;
    if(next===undefined || !items.length)return;
    event.preventDefault();items[(next+items.length)%items.length].focus({preventScroll:true});
  };
  return <div ref={root} className="agent-attach-pop" data-side={place?.side} style={place?{left:place.left,top:place.top,'--arrow':`${place.arrow}px`,'--room':`${place.maxHeight}px`} as CSSProperties:{left:0,top:0,visibility:'hidden'}}>
    <div ref={list} className="agent-view-menu agent-attach-menu" role="menu" aria-label={label} onKeyDown={move}>{children}</div>
  </div>;
}
