import {expect,test} from 'bun:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const ownedLines=[
  'A0123456789 balance charlie delta echo foxtrot golf',
  'hotel india juliet kilo lima november oscar papa quebec',
  'romeo sierra tango uniform victor',
];
const width=60,height=24;
const rule='─'.repeat(width);
type Cursor={x:number;y:number};

async function waitFor<T>(label:string,read:()=>T|undefined):Promise<T> {
  const deadline=performance.now()+4_000;
  do {
    const value=read();
    if(value!==undefined)return value;
    await Bun.sleep(30);
  } while(performance.now()<deadline);
  throw new Error(`Owned Claude probe timed out: ${label}`);
}

test.skipIf(process.platform!=='linux'||process.env.LAZYSH_TEST_CLAUDE_BOUNDARIES!=='1')(
  'reads Claude line breaks and wrap spaces even when the visible drafts are identical',
  async()=>{
    const binary=Bun.which('claude'),tmux=Bun.which('tmux'),unshare=Bun.which('unshare');
    if(!binary||!tmux||!unshare)throw new Error('This probe requires Claude Code 2.1.326, tmux and unshare');
    const env={PATH:'/usr/local/bin:/usr/bin:/bin',TERM:'xterm-256color',USER:'owned',SHELL:'/bin/sh',
      ANTHROPIC_BASE_URL:'http://127.0.0.1:9',ANTHROPIC_AUTH_TOKEN:'fixture-only',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'};
    const isolated=['--user','--map-root-user','--net',binary];
    const root=await mkdtemp('/tmp/lazysh-claude-lines-'),socket=join(root,'tmux.sock'),work=join(root,'work');
    const tm=(args:string[],input?:string)=>execFileSync(tmux,['-f','/dev/null','-S',socket,...args],
      {env,encoding:'utf8',timeout:3_000,input});
    const show=(pane:string,format:string)=>tm(['display-message','-p','-t',pane,format]).trim();
    const cursor=(pane:string):Cursor|undefined=>{
      const match=/^0\|(\d+)\|(\d+)$/.exec(show(pane,'#{cursor_flag}|#{cursor_x}|#{cursor_y}'));
      return match?{x:Number(match[1]),y:Number(match[2])}:undefined;
    };
    const screen=(pane:string,styled=false)=>{
      const rows=tm(['capture-pane',styled?'-ep':'-p','-t',pane]).trimEnd().split('\n');
      const plain=rows.map(row=>row.replace(/\x1b\[[0-9;]*m/g,''));
      const first=plain.findIndex(row=>row.startsWith('❯'));
      const bottom=plain.indexOf(rule,first+1);
      if(first<1||plain[first-1]!==rule||bottom<=first)return;
      return {first,rows:rows.slice(first,bottom)};
    };
    const move=(pane:string,key:string,count=1)=>tm(['send-keys','-t',pane,'-N',String(count),key]);
    const start=async(pane:string)=>{
      const home=join(root,pane);
      await mkdir(home);
      await writeFile(join(home,'.claude.json'),JSON.stringify({hasCompletedOnboarding:true,theme:'dark',
        projects:{[work]:{hasTrustDialogAccepted:true,hasCompletedProjectOnboarding:true}}}));
      tm(['new-session','-d','-s',pane,'-x',String(width),'-y',String(height),'-c',work,
        '-e',`HOME=${home}`,unshare,...isolated,'--permission-mode','default']);
      await waitFor('empty ruled editor with bracketed paste',()=>{
        const current=screen(pane);
        return current?.rows.length===1&&current.rows[0].trimEnd()==='❯'&&show(pane,'#{bracket_paste_flag}')==='1'?true:undefined;
      });
    };
    const paste=(pane:string,draft:string)=>{
      tm(['load-buffer','-b','owned','-'],draft);
      tm(['paste-buffer','-p','-r','-d','-b','owned','-t',pane]);
    };
    try {
      const version=execFileSync(unshare,[...isolated,'--version'],
        {env:{...env,HOME:root},encoding:'utf8',timeout:3_000}).trim();
      expect(version).toBe('2.1.326 (Claude Code)');
      await mkdir(work);
      const drafts={
        soft:ownedLines.join(' '),
        hard:ownedLines.join('\n'),
        spaces:ownedLines[0]+'  '+ownedLines.slice(1).join(' '),
      };
      for(const [pane,draft] of Object.entries(drafts)) {
        await start(pane);
        paste(pane,draft);
        await waitFor('full pasted draft',()=>screen(pane)?.rows.length===ownedLines.length?true:undefined);
      }

      const original=screen('soft')!;
      expect(screen('hard')).toEqual(original);
      const ink=screen('soft',true);
      expect(ink).toBeDefined();
      expect(screen('hard',true)).toEqual(ink);
      expect(screen('spaces')).toEqual(original);
      const end=cursor('soft')!;
      expect(end).toEqual({x:ownedLines.at(-1)!.length+2,y:original.first+2});
      expect(cursor('hard')).toEqual(end);
      expect(cursor('spaces')).toEqual(end);

      const observe=(pane:string,label:string,matches:(point:Cursor)=>boolean)=>waitFor(label,()=>{
        expect(screen(pane)).toEqual(original);
        const point=cursor(pane);
        return point&&matches(point)?point:undefined;
      });
      const restore=async(pane:string,fromRow:number)=>{
        move(pane,'Down',end.y-fromRow);
        await observe(pane,'original end row',point=>point.y===end.y);
        move(pane,'C-e');
        await observe(pane,'restored cursor',point=>point.x===end.x&&point.y===end.y);
      };
      for(const pane of ['soft','hard']) {
        const lines=[];
        let lineEnd=end;
        while(true) {
          move(pane,'C-a');
          const start=await observe(pane,'logical start',point=>point.x===2&&point.y>=original.first&&point.y<=lineEnd.y);
          lines.unshift({start:start.y-original.first,end:lineEnd.y-original.first,x:lineEnd.x});
          if(start.y===original.first)break;
          move(pane,'Up');
          await observe(pane,'previous visual row',point=>point.y===start.y-1);
          move(pane,'C-e');
          lineEnd=await observe(pane,'previous logical end',point=>point.y===start.y-1&&point.x>2);
        }
        expect(lines).toEqual(pane==='soft'?[{start:0,end:2,x:end.x}]
          :ownedLines.map((line,index)=>({start:index,end:index,x:line.length+2})));
        await restore(pane,original.first);
        expect(screen(pane,true)).toEqual(ink);
      }
      for (const [pane,spaceCount] of [['soft',1],['spaces',2]] as const) {
        const originalInk=screen(pane,true);
        move(pane,'C-a');
        await observe(pane,'paragraph start',point=>point.x===2&&point.y===original.first);
        move(pane,'Down');
        const continuation=await observe(pane,'continuation start',point=>point.x===2&&point.y===original.first+1);
        move(pane,'Left');
        const edge=await observe(pane,'left of wrap',point=>point.y===original.first);
        expect(edge.x-ownedLines[0].length-1).toBe(spaceCount);
        move(pane,'Right');
        await observe(pane,'back across wrap',point=>point.x===continuation.x&&point.y===continuation.y);
        await restore(pane,continuation.y);
        expect(screen(pane,true)).toEqual(originalInk);
      }

      const clippedRows=Array.from({length:24},(_,i)=>`line${String(i+1).padStart(2,'0')}: ${'x'.repeat(45)}`);
      const stride=clippedRows[0].length+1;
      const frame=(pane:string)=>{
        const ansi=tm(['capture-pane','-ep','-t',pane]).trimEnd().split('\n');
        const plain=(line:string)=>line.replace(/\x1b\[[0-9;]*m/g,'');
        const lines=ansi.map(plain);
        const rules=lines.flatMap((line,index)=>/^─+(?: [↑↓] [1-9]\d* more )?─*$/.test(line)?[index]:[]);
        const [top,bottom]=rules.slice(-2);
        const caret=cursor(pane);
        if(top===undefined||bottom<=top+1||!caret||caret.y<=top||caret.y>=bottom)return;
        const inverse=ansi[caret.y].indexOf('\x1b[7m');
        // The cursor query can advance before the captured screen repaints.
        if(inverse<0||plain(ansi[caret.y].slice(0,inverse)).length!==caret.x)return;
        const above=Number(/↑ (\d+) more/.exec(lines[top])?.[1]??0);
        const below=Number(/↓ (\d+) more/.exec(lines[bottom])?.[1]??0);
        // tmux may count the inverse caret painted at End as a trailing blank cell.
        const visible=lines.slice(top+1,bottom).map(line=>line.slice(2).trimEnd());
        return {above,below,visible,ink:ansi.slice(top+1,bottom),caret,row:above+caret.y-top-1};
      };
      const at=async(pane:string,row:number,x?:number)=>waitFor('logical caret inside clipped editor',()=>{
        const view=frame(pane);
        return view?.row===row&&(x===undefined||view.caret.x===x)?view:undefined;
      });
      const hiddenGapRow=17; // At 60×24 Claude shows seven of the 24 visual rows.
      const soft=clippedRows.join(' ');
      const gap=hiddenGapRow*stride;
      const clipped={
        'clipped-soft':soft,
        'clipped-hard':clippedRows.join('\n'),
        'clipped-spaces':soft.slice(0,gap)+' '+soft.slice(gap),
      };
      for(const [pane,draft] of Object.entries(clipped)){
        await start(pane);
        let from=0;
        // Split inside a word so the paste path cannot strip a leading newline or space.
        for(let line=2;line<clippedRows.length;line+=2){
          const end=line*stride+20+Number(pane==='clipped-spaces'&&line>=hiddenGapRow);
          paste(pane,draft.slice(from,end));
          await at(pane,line,22);
          from=end;
        }
        paste(pane,draft.slice(from));
        await at(pane,clippedRows.length-1,stride+1);
      }
      const clippedEnd=frame('clipped-soft')!;
      expect(clippedEnd.above).toBe(hiddenGapRow);
      expect(clippedEnd.below).toBe(0);
      expect(frame('clipped-hard')).toEqual(clippedEnd);
      expect(frame('clipped-spaces')).toEqual(clippedEnd);

      for(const pane of Object.keys(clipped)){
        const hard=pane==='clipped-hard';
        const observed=new Map<number,string>();
        const record=(view:NonNullable<ReturnType<typeof frame>>)=>{
          expect(view.above+view.visible.length+view.below).toBe(clippedRows.length);
          view.visible.forEach((row,index)=>{
            const absolute=view.above+index;
            expect(observed.get(absolute)??row).toBe(row);
            observed.set(absolute,row);
          });
        };
        record(clippedEnd);
        move(pane,'C-a');
        // The same visible suffix is one logical line in one pane and many in the other.
        record(await at(pane,hard?clippedEnd.row:0,2));
        const key=hard?'Up':'Down';
        for(let offset=1;offset<clippedRows.length;offset++){
          move(pane,key);
          const row=hard?clippedEnd.row-offset:offset;
          record(await at(pane,row));
          if(hard){
            move(pane,'C-a');
            await at(pane,row,2);
            move(pane,'C-e');
            await at(pane,row,stride+1);
          }else if(row===clippedEnd.above){
            // Cross the wrap that was just above the initial viewport, then return.
            await at(pane,row,2);
            move(pane,'Left');
            record(await at(pane,row-1,stride+1+Number(pane==='clipped-spaces')));
            move(pane,'Right');
            await at(pane,row,2);
          }
        }
        expect(clippedRows.map((_,index)=>observed.get(index))).toEqual(clippedRows);
        if(hard){
          move(pane,'Down',clippedEnd.row);
          await at(pane,clippedEnd.row);
        }
        move(pane,'C-e');
        expect(await at(pane,clippedEnd.row,clippedEnd.caret.x)).toEqual(clippedEnd);
      }
    } finally {
      spawnSync(tmux,['-S',socket,'kill-server'],{env,timeout:3_000,stdio:'ignore'});
      await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    }
  },55_000,
);
