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
        tm(['load-buffer','-b','owned','-'],draft);
        tm(['paste-buffer','-p','-r','-d','-b','owned','-t',pane]);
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
    } finally {
      spawnSync(tmux,['-S',socket,'kill-server'],{env,timeout:3_000,stdio:'ignore'});
      await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    }
  },55_000,
);
