// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import PhoneActiveSessions from './PhoneActiveSessions';

afterEach(cleanup);
function session(id:string,name:string,rows:string[],patch:Record<string,unknown>={}) {
  const listeners:Array<()=>void>=[];
  const adapter={
    viewport:()=>({top:0,rows:rows.length,length:rows.length,following:true}),
    readRows:(first:number,count:number)=>rows.slice(first,first+count),
    subscribe:(listener:()=>void)=>{listeners.push(listener);return{dispose:()=>listeners.splice(listeners.indexOf(listener),1)};},
  };
  return {id,name,destination:`${id}.invalid`,connected:true,adapter:adapter as never,rows,listeners,...patch};
}
it('lists connected sessions with host, transport and last output line, and activates the chosen one',()=>{
  const build=session('build','Build',['$ make','compiled 3 files','','  '],{mosh:{serverPath:'',portMin:1,portMax:2}});
  const review=session('review','Review',['ready'],{});
  const closed=session('closed','Closed',['x'],{connected:false});
  const onChoose=vi.fn();
  render(<PhoneActiveSessions sessions={[build,review,closed]} onChoose={onChoose}/>);
  const region=screen.getByRole('region',{name:'Active sessions'});
  const card=within(region).getByRole('button',{name:'Open active session Build'});
  expect(card.textContent).toContain('build.invalid');expect(card.textContent).toContain('Mosh');expect(card.textContent).toContain('compiled 3 files');
  expect(within(region).getByRole('button',{name:'Open active session Review'}).textContent).toContain('SSH');
  expect(within(region).queryByRole('button',{name:/Closed/})).toBeNull();
  fireEvent.click(card);expect(onChoose).toHaveBeenCalledExactlyOnceWith('build');
});
it('follows new output and renders nothing without a connected session',()=>{
  const build=session('build','Build',['one']);
  const view=render(<PhoneActiveSessions sessions={[build]} onChoose={vi.fn()}/>);
  build.rows.push('two');act(()=>build.listeners.forEach(listener=>listener()));
  expect(screen.getByRole('button',{name:'Open active session Build'}).textContent).toContain('two');
  view.rerender(<PhoneActiveSessions sessions={[{...build,connected:false}]} onChoose={vi.fn()}/>);
  expect(screen.queryByRole('region')).toBeNull();
});
