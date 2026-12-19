import {expect,it} from 'vitest';
import {parseHostSetup,planHostSetup} from './hostSetup';

const report={
  status:'report',schemaVersion:1,action:'check',version:'1.2.3',complete:true,
  recorded:{shim:true,hooks:['claude']},
  items:{shim:{state:'installed',reason:null},hooks:[{agent:'claude',state:'configured',profileRoot:'/home/me/.claude'},{agent:'codex',state:'missingProfile',profileRoot:null}]},
};
const without=(edit:(value:any)=>void)=>{const copy=structuredClone(report);edit(copy);return copy;};

it('reads a setup report with every item state the companion can give',()=>{
  expect(parseHostSetup(report)).toEqual(report);
  expect(parseHostSetup(without(value=>{value.items.shim=null;value.action='apply';}))).toMatchObject({items:{shim:null},action:'apply'});
});
it('reads a removal, with or without the purge of the managed directory',()=>{
  const removed=without(value=>{value.action='uninstall';value.recorded={shim:false,hooks:[]};value.items.shim={state:'absent',reason:null};});
  expect(parseHostSetup(removed)).toEqual(removed);
  expect(parseHostSetup({...removed,purged:true})).toMatchObject({action:'uninstall',purged:true});
});
it('reads a companion that has no setup yet as its own result',()=>{
  expect(parseHostSetup({status:'companionTooOld'})).toEqual({status:'companionTooOld'});
});
it('refuses a response that is not exactly a setup report',()=>{
  for(const value of [
    null,'report',[],{},{status:'companionTooOld',extra:1},{...report,schemaVersion:2},{...report,extra:true},{...report,complete:'yes'},{...report,action:'remove'},{...report,purged:true},{...report,action:'uninstall',purged:'yes'},
    without(value=>{value.version='';}),
    without(value=>{value.items.shim.state='running';}),
    without(value=>{value.items.shim.reason='x'.repeat(65);}),
    without(value=>{value.items.hooks[0].agent='vim';}),
    without(value=>{value.items.hooks[0].state='maybe';}),
    without(value=>{value.items.hooks[0].profileRoot='/a\nb';}),
    without(value=>{value.items.hooks[0].detail={};}),
    without(value=>{value.recorded.hooks=Array(17).fill('claude');}),
    without(value=>{delete value.recorded;}),
  ])expect(()=>parseHostSetup(value)).toThrow('Invalid host setup response');
});

it('offers the companion when the host has no setup, and the shim only while it is not enabled or cannot be',()=>{
  const shim=(state:string)=>parseHostSetup(without(value=>{value.items.shim={state,reason:null};}));
  expect(planHostSetup({status:'companionTooOld'})).toEqual({companion:true,shim:true,hooks:[],conflicts:[]});
  expect(['absent','partial','failed'].map(state=>planHostSetup(shim(state)))).toEqual(Array(3).fill({companion:false,shim:true,hooks:[],conflicts:[]}));
  expect(['installed','unsupported'].map(state=>planHostSetup(shim(state)))).toEqual([undefined,undefined]);
  expect(planHostSetup(parseHostSetup(without(value=>{value.items.shim=null;})))).toBeUndefined();
});
it('offers the hooks of detected agents that have none, shows conflicts, and offers nothing for hooks that are already set',()=>{
  const hooks=(...rows:[string,string][])=>planHostSetup(parseHostSetup(without(value=>{value.items.hooks=rows.map(([agent,state])=>({agent,state,profileRoot:'/home/me/.profile'}));})));
  expect(hooks(['claude','absent'],['codex','prepared'],['gemini','conflict'],['droid','installed'],['cursor','configured'],['cline','unsupported']))
    .toEqual({companion:false,shim:false,hooks:['claude','codex'],conflicts:['gemini']});
  expect(hooks(['claude','conflict'],['droid','installed'])).toBeUndefined();
});
