import {execFileSync} from 'node:child_process';
import {describe,expect,it} from 'vitest';
import {agentArgv,agentCommand,argumentLimits,launchArguments,splitArguments,yoloFlags} from './agentLaunchOptions';

describe('agent launch arguments',()=>{
  it('splits like a shell without expanding anything',()=>{
    expect(splitArguments('')).toEqual({args:[]});
    expect(splitArguments('   ')).toEqual({args:[]});
    expect(splitArguments('--model opus  --continue')).toEqual({args:['--model','opus','--continue']});
    expect(splitArguments(`--append "two words" 'it''s' a\\ b ""`)).toEqual({args:['--append','two words','its','a b','']});
    expect(splitArguments('"say \\"hi\\" \\\\ \\n"')).toEqual({args:['say "hi" \\ \\n']});
    expect(splitArguments('$(touch x); echo $HOME && *')).toEqual({args:['$(touch','x);','echo','$HOME','&&','*']});
  });
  it('refuses unbalanced quotes, a trailing backslash, control characters and anything past the limits',()=>{
    for(const text of ['"open',"'open",'trailing\\'])expect(splitArguments(text),text).toEqual({problem:'quote'});
    for(const text of ['a\nb','a\tb','a\u0000b','a\u0085b'])expect(splitArguments(text),JSON.stringify(text)).toEqual({problem:'limit'});
    expect(splitArguments(Array(argumentLimits.count).fill('x').join(' '))).toHaveProperty('args');
    expect(splitArguments(Array(argumentLimits.count+1).fill('x').join(' '))).toEqual({problem:'limit'});
    expect(splitArguments('x'.repeat(argumentLimits.bytes))).toHaveProperty('args');
    expect(splitArguments('x'.repeat(argumentLimits.bytes+1))).toEqual({problem:'limit'});
    expect(splitArguments('é'.repeat(argumentLimits.bytes/2+1))).toEqual({problem:'limit'});
  });
});

describe('agent command line',()=>{
  it('is the bare executable without options, as before',()=>{
    expect(agentCommand('claude',false,[])).toBe('claude');
    expect(agentCommand('codex',false,[])).toBe('codex');
  });
  it('puts the verified YOLO flag first, then the arguments, and only for an agent that has one',()=>{
    expect(agentCommand('claude',true,['--model','opus'])).toBe('claude --dangerously-skip-permissions --model opus');
    expect(agentCommand('codex',true,[])).toBe('codex --dangerously-bypass-approvals-and-sandbox');
    expect(agentCommand('gemini',true,['-m','x'])).toBe('gemini --yolo -m x');
    expect(agentCommand('qwen',true,['-m','x'])).toBe('qwen --yolo -m x');
    expect(agentCommand('kimi',true,[])).toBe('kimi --yolo');
    expect(agentCommand('cursor',true,[])).toBe('cursor --yolo');
    expect(Object.keys(yoloFlags).sort()).toEqual(['claude','codex','cursor','gemini','kimi','opencode','qwen']);
    expect(agentArgv('opencode',true,['--continue'])).toEqual(['--auto','--continue']);
    expect(agentArgv('opencode',false,['--continue'])).toEqual(['--continue']);
  });
  it('quotes every word a shell would read, so metacharacters stay text',()=>{
    expect(agentCommand('claude',false,['two words','it\'s','$(touch x)',';','&&','*','','~/a','--k=v']))
      .toBe(`claude 'two words' 'it'\\''s' '$(touch x)' ';' '&&' '*' '' '~/a' --k=v`);
  });
  it('reaches a real POSIX shell as the same words, whatever the person typed',()=>{
    const typed=String.raw`--model "a b" 'it'\''s' "$(touch /nonexistent/x)" ';' '&&' '*' '~' \$HOME '' "\"q\"" é`;
    const split=splitArguments(typed);
    if(!('args' in split))throw new Error('unexpected problem');
    expect(split.args).toEqual(['--model','a b',"it's",'$(touch /nonexistent/x)',';','&&','*','~','$HOME','','"q"','é']);
    const printed=execFileSync('sh',['-c',`set -- ${agentCommand('claude',true,split.args)}; shift; printf '%s\\0' "$@"`],{encoding:'utf8'});
    expect(printed.split('\0').slice(0,-1)).toEqual([yoloFlags.claude,...split.args]);
  });
});

describe('arguments for a launcher',()=>{
  it('are the YOLO flag, when chosen and offered, then the typed words',()=>{
    expect(launchArguments('claude',{yolo:true,text:'--model opus "two words"'})).toEqual({args:['--dangerously-skip-permissions','--model','opus','two words']});
    expect(launchArguments('claude',{yolo:false,text:''})).toEqual({args:[]});
    expect(launchArguments('gemini',{yolo:true,text:'-m x'})).toEqual({args:['--yolo','-m','x']});
  });
  it('refuse what the native launcher would: an empty or blank word, a backslash, and more than 32 words counting the flag',()=>{
    for(const text of ["''",'" "',String.raw`'a\b'`,String.raw`a\\b`])expect(launchArguments('codex',{yolo:false,text}),text).toEqual({problem:'plain'});
    expect(launchArguments('codex',{yolo:false,text:'"open'})).toEqual({problem:'quote'});
    const most=Array(argumentLimits.count).fill('x').join(' ');
    expect(launchArguments('codex',{yolo:false,text:most})).toHaveProperty('args');
    expect(launchArguments('codex',{yolo:true,text:most})).toEqual({problem:'limit'});
    expect(launchArguments('gemini',{yolo:true,text:most})).toEqual({problem:'limit'});
  });
});
