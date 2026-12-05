import {X} from 'lucide-react';
import {useEffect,useRef,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {t} from './i18n/core';

export default function Modal({title,close,step,children,presentation='page',returnFocus}:{title:string;close:()=>void;step:string;children:ReactNode;presentation?:'page'|'sheet';returnFocus?:()=>HTMLElement|null}) {
  const ref=useRef<HTMLDivElement>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const first=useRef(true);
  // Each later step starts at the heading so a stray Enter never confirms.
  useEffect(()=>{if(first.current)first.current=false;else heading.current?.focus();},[step]);
  const closeRef=useRef(close);closeRef.current=close;
  useEffect(()=>{
    const previous=returnFocus?.() ?? document.activeElement as HTMLElement|null;
    const node=ref.current!;
    const controls=()=>[...node.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(item=>!item.matches(':disabled') && item.getClientRects().length>0);
    (node.querySelector<HTMLElement>('input:not([type="radio"])')??controls()[0])?.focus();
    const topmost=()=>[...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].at(-1)===node;
    const key=(event:KeyboardEvent)=>{
      if(!topmost())return;
      if(event.key==='Escape'){event.stopPropagation();closeRef.current();return;}
      if(event.key!=='Tab')return;
      const items=controls(),first=items[0],last=items.at(-1);
      const active=document.activeElement;
      if(!node.contains(active)){event.preventDefault();(event.shiftKey?last:first)?.focus();}
      else if(event.shiftKey && (active===first || active===heading.current)){event.preventDefault();last?.focus();}
      else if(!event.shiftKey && active===last){event.preventDefault();first?.focus();}
    };
    const back=(event:Event)=>{if(topmost()){event.preventDefault();closeRef.current();}};
    document.addEventListener('keydown',key);window.addEventListener('lazysh-workspace-back',back);
    return()=>{document.removeEventListener('keydown',key);window.removeEventListener('lazysh-workspace-back',back);previous?.focus();};
  },[]);
  return createPortal(<div className="dialog-backdrop herdr-create" data-mobile-presentation={presentation}>
    <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-label={title}>
      <div className="dialog-heading"><h2 ref={heading} tabIndex={-1}>{title}</h2><button className="icon-button" aria-label={t('appCloseValue1',{value1:title})} onClick={close}><X size={19}/></button></div>
      <div className="dialog-content">{children}</div>
    </div>
  </div>,document.body);
}

