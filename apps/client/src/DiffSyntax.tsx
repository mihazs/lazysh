import {useEffect,useState,type ReactNode} from 'react';
import {highlight,languages,maxHighlighted,type SyntaxNode} from './syntax';
import {t} from './i18n/core';
import type {Line} from './RepositoryPanel';

type Highlighted={left:ReactNode[][];right:ReactNode[][]};

/** Split highlighted hunk text into table lines while keeping only safe syntax classes. */
function splitNodes(nodes:SyntaxNode[]):{lines:ReactNode[][];text:string} {
  const lines:ReactNode[][]=[[]];let text='';
  function visit(items:SyntaxNode[],classes:string[]) {
    for(const node of items) {
      if(node.type==='text') {
        text+=node.value??'';
        const pieces=(node.value??'').split('\n');
        pieces.forEach((piece,index)=>{if(index)lines.push([]);if(piece)lines.at(-1)!.push(classes.length?<span key={lines.at(-1)!.length} className={classes.join(' ')}>{piece}</span>:piece);});
      } else if(node.type==='element' && node.tagName==='span') {
        const own=Array.isArray(node.properties?.className)?node.properties.className.filter((value):value is string=>typeof value==='string' && /^hljs[\w-]*$/.test(value)):[];
        visit(node.children??[],[...classes,...own]);
      }
    }
  }
  visit(nodes,[]);return {lines,text};
}

export default function DiffSyntax({path,beforePath=path,rows,children}:{path:string;beforePath?:string;rows:Line[];children:(nodes:Highlighted|undefined)=>ReactNode}) {
  const [enabled,setEnabled]=useState(false);
  const [result,setResult]=useState<{path:string;beforePath:string;rows:Line[];nodes:Highlighted}>();
  const afterLanguage=languages[path.split('.').at(-1)?.toLowerCase()??''];
  const beforeLanguage=languages[beforePath.split('.').at(-1)?.toLowerCase()??''];
  const size=rows.reduce((sum,row)=>sum+(row.left?.length??0)+(row.right?.length??0),0);
  const available=!!(afterLanguage || beforeLanguage) && size<=maxHighlighted && rows.length<=2000;
  useEffect(()=>{
    let active=true;
    if(enabled && available)void (async()=>{
      const nodes:Highlighted={left:[],right:[]};
      for(const side of ['left','right'] as const) {
        const language=side==='left'?beforeLanguage:afterLanguage;
        if(!language)continue;
        let group:number[]=[];
        // shortcut: syntax context starts at each hunk, use whole-file snapshots when available.
        const flush=async()=>{
          if(!group.length)return;
          const indexes=group;group=[];
          const text=indexes.map(index=>rows[index][side]!).join('\n');
          const parsedNodes=await highlight(language,text);
          if(!parsedNodes)return;
          const parsed=splitNodes(parsedNodes);
          if(parsed.text===text && parsed.lines.length===indexes.length)indexes.forEach((index,position)=>{nodes[side][index]=parsed.lines[position];});
        };
        for(let index=0;index<rows.length;index++){const row=rows[index];if(row.kind==='hunk')await flush();else if(row[side]!==undefined)group.push(index);}
        await flush();
      }
      if(active)setResult({path,beforePath,rows,nodes});
    })().catch(()=>{ /* Plain text remains available. */ });
    return ()=>{active=false;};
  },[enabled,available,afterLanguage,beforeLanguage,path,beforePath,rows]);
  return <>{available && <button type="button" onClick={()=>setEnabled(!enabled)}>{t(enabled?'codePlain':'codeHighlight')}</button>}{children(enabled && result?.path===path && result.beforePath===beforePath && result.rows===rows?result.nodes:undefined)}</>;
}
