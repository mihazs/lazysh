import {expect,type Page,type BrowserContext} from '@playwright/test';
import {test} from './fixtures/terminalBackend';
import {requestedBackend} from '../src/e2eTerminalBackend';
import {mountNativeSurface,nativeInput} from './fixtures/nativeSurfacePage';
import {onAdapter} from './fixtures/terminalState';
import type {mountTerminalImeHarness} from './fixtures/TerminalImeHarness';
declare global {interface Window {ownedIme:ReturnType<typeof mountTerminalImeHarness>}}

async function commitNativeComposition(page:Page,context:BrowserContext,text:string) {
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
  await cdp.send('Input.insertText',{text});
  await cdp.detach();
}

const native=requestedBackend()==='native';
test.use({syntheticBackend:true,userAgent:native?undefined:'Mozilla/5.0 (Linux; Android 14; Owned IME fixture) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36'});
test.beforeEach(async({page},info)=>{
  const nativeOnly=info.tags.includes('@native-ime');
  test.skip(nativeOnly&&!native,'Runs against the native DOM editor.');
  if(native){
    test.skip(!nativeOnly&&!info.tags.includes('@shared-ime'),'Exercises the xterm input observer or Android WebView trace.');
    await mountNativeSurface(page,'native');
    await onAdapter(page,adapter=>adapter.focus());
    return;
  }
  await page.goto('/');
  await page.evaluate(async()=>{const fixture=await import('/e2e/fixtures/TerminalImeHarness.ts');window.ownedIme=fixture.mountTerminalImeHarness();});
});
test.afterEach(async({page})=>{await page.evaluate(()=>{if(window.nativeSurface)window.nativeSurface.dispose();});});

test('read-only IME idle admission rejects empty composing and deferred completion without flushing',async({page})=>{
  expect(await page.evaluate(()=>{
    const {textarea:area,observation,writes}=window.ownedIme;
    const initial=observation.idle;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    const composing=observation.idle;
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'',bubbles:true}));
    const ending=observation.idle;
    return {initial,composing,ending,again:observation.idle,value:area.value,writes:[...writes]};
  })).toEqual({initial:true,composing:false,ending:false,again:false,value:'',writes:[]});
  await expect.poll(()=>page.evaluate(()=>window.ownedIme.observation.idle)).toBe(true);
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual([]);
});

test('read-only IME idle admission rejects pending empty fallback and unsupported adapters',async({page})=>{
  expect(await page.evaluate(()=>{
    const {textarea:area,observation,writes}=window.ownedIme;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true}));
    const keyPending=observation.idle;
    area.dispatchEvent(new InputEvent('input',{data:'',inputType:'insertCompositionText',bubbles:true}));
    return {keyPending,fallback:observation.idle,again:observation.idle,value:area.value,writes:[...writes]};
  })).toEqual({keyPending:false,fallback:false,again:false,value:'',writes:[]});
  await expect.poll(()=>page.evaluate(()=>window.ownedIme.observation.idle)).toBe(true);
  expect(await page.evaluate(async()=>{
    window.ownedIme.dispose();
    const {mountTerminalImeHarness}=await import('/e2e/fixtures/TerminalImeHarness.ts');
    window.ownedIme=mountTerminalImeHarness(true);
    return {idle:window.ownedIme.observation.idle,writes:window.ownedIme.writes};
  })).toEqual({idle:false,writes:[]});
});

for(const text of ['你好','👩🏽‍💻'])test(`ordinary IME completion preserves repeated ${text} transactions`,{tag:'@shared-ime'},async({page})=>{
  const writes=await page.evaluate(async({text,native})=>{
    const area=native?window.nativeSurface.session.adapter.inputElement()!:window.ownedIme.textarea;
    for(let transaction=0;transaction<2;transaction++){
      const prefix=area.value;
      area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,composed:true}));
      area.value=prefix+text;area.setSelectionRange(area.value.length,area.value.length);
      area.dispatchEvent(new CompositionEvent('compositionupdate',{data:text,bubbles:true,composed:true}));
      await new Promise(resolve=>setTimeout(resolve,10));
      area.dispatchEvent(new CompositionEvent('compositionend',{data:text,bubbles:true,composed:true}));
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    return native?window.nativeSurface.core!.inputs.map(input=>input.data):window.ownedIme.writes;
  },{text,native});
  expect(writes).toEqual([text,text]);
});

test('hardware input preserves identical consecutive commands',{tag:'@shared-ime'},async({page})=>{
  await page.keyboard.type('owned');await page.keyboard.press('Enter');
  await page.keyboard.type('owned');await page.keyboard.press('Enter');
  await expect.poll(()=>page.evaluate(native=>native
    ?window.nativeSurface.core!.keys.filter(key=>!key.release).map(({key})=>key==='Enter'?'\r':key).join('')
    :window.ownedIme.writes.join(''),native)).toBe('owned\rowned\r');
});

test('a terminal query burst keeps the exact protocol replies and the next typed byte within the native queue',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {adapter,writes}=window.ownedIme;
    await adapter.write(new TextEncoder().encode('\x1b[6n'.repeat(520)),()=>adapter.sendInput('s','keyboard'));
    return {bytes:writes.join(''),writes:writes.length};
  });
  expect(result.bytes).toBe('\x1b[1;1R'.repeat(520)+'s');
  expect(result.writes).toBeLessThanOrEqual(32);
});

// Stock Herdr asks for both default colors and all 256 palette entries on attach and on every resize (#661).
test('a Herdr host color query burst and the next typed byte stay within the native queue',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {adapter,writes}=window.ownedIme;
    const palette=Array.from({length:256},(_,index)=>`\x1b]4;${index};?\x1b\\`).join('');
    await adapter.write(new TextEncoder().encode(`\x1b]10;?\x1b\\\x1b]11;?\x1b\\${palette}`),()=>adapter.sendInput('s','keyboard'));
    return {bytes:writes.join(''),writes:writes.length};
  });
  expect(result.bytes.split(';rgb:')).toHaveLength(258+1);
  expect(result.bytes.endsWith('\x1b\\s')).toBe(true);
  expect(result.writes).toBeLessThanOrEqual(32);
});

test('batched terminal replies stay within the native plain-input limit',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {adapter,writes}=window.ownedIme,encoder=new TextEncoder();
    await adapter.write(encoder.encode('\x1b[6n'.repeat(12_000)));
    return {exact:writes.join('')==='\x1b[1;1R'.repeat(12_000),lengths:writes.map(write=>encoder.encode(write).byteLength)};
  });
  expect(result.exact).toBe(true);
  expect(result.lengths.length).toBeGreaterThan(1);
  expect(Math.max(...result.lengths)).toBeLessThanOrEqual(65536);
});

test('retiring the input observer discards pending parser replies',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const {adapter,observation,writes}=window.ownedIme;
    await adapter.write(new TextEncoder().encode('\x1b[6n'.repeat(20)),()=>observation.dispose());
    return writes;
  });
  expect(writes).toEqual([]);
});

test('native composition canceled by blur cannot reappear when focus returns',{tag:'@native-ime'},async({page,context})=>{
  await page.evaluate(async()=>{
    const adapter=window.nativeSurface.session.adapter,area=adapter.inputElement()!;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='retired preedit';
    adapter.blur();
    adapter.focus();
    // The old input method completes after a focus round trip.
    area.value='retired preedit';
    area.dispatchEvent(new CompositionEvent('compositionend',{data:area.value,bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,20));
  });
  await commitNativeComposition(page,context,'fresh input');
  await page.keyboard.press('Enter');
  await expect.poll(()=>nativeInput(page)).toEqual({text:['fresh input'],keys:['Enter'],editor:''});
});

test('Android key229 autocorrection replaces the synthetic active word once',async({page})=>{
  await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    const edit=async(value:string,data:string,inputType:string)=>{
      area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
      area.value=value;area.setSelectionRange(value.length,value.length);
      area.dispatchEvent(new InputEvent('input',{data,inputType,bubbles:true,composed:true}));
      await new Promise(resolve=>setTimeout(resolve,10));
    };
    await edit('teh','teh','insertText');
    await edit('the','the','insertReplacementText');
  });
  const writes=await page.evaluate(()=>window.ownedIme.writes);
  let remote='';for(const character of writes.join(''))remote=character==='\x7f'?remote.slice(0,-1):remote+character;
  expect(remote,JSON.stringify({writes})).toBe('the');
  await page.keyboard.press('Enter');
  await test.info().attach('owned-ime-wire',{body:JSON.stringify({writes:await page.evaluate(()=>window.ownedIme.writes)}),contentType:'application/json'});
});

test('Android composition completion after Enter does not replay the previous synthetic command',async({page})=>{
  await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,composed:true}));
    area.value='owned';
    area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'owned',bubbles:true,composed:true}));
    await new Promise(resolve=>setTimeout(resolve,10));
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,composed:true,cancelable:true}));
    // A late IME DOM commit completes the original composing range after keydown cleared it.
    area.value='owned';
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'owned',bubbles:true,composed:true}));
    await new Promise(resolve=>setTimeout(resolve,10));
  });
  const writes=await page.evaluate(()=>window.ownedIme.writes);
  expect(writes.join(''),JSON.stringify({writes})).toBe('owned\r');
});

test('a canceled composition cannot replay after blur',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='old';area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'old',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,10));
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}));
    area.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
    area.value='old';area.dispatchEvent(new CompositionEvent('compositionend',{data:'old',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  });
  expect(writes).toEqual([]);
});

for(const keydown of [true,false])test(`owned ASCII edits grow, shrink and repeat with key229=${keydown}`,async({page})=>{
  const writes=await page.evaluate(async keydown=>{
    const area=window.ownedIme.textarea;
    for(const [value,data,inputType] of [['teh','teh','insertText'],['the','the','insertReplacementText'],['there','there','insertReplacementText'],['the','the','insertReplacementText'],['thethe','the','insertText']]){
      if(keydown)area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
      area.dispatchEvent(new InputEvent('beforeinput',{data,inputType,bubbles:true,composed:true}));
      area.value=value;area.setSelectionRange(value.length,value.length);
      area.dispatchEvent(new InputEvent('input',{data,inputType,bubbles:true,composed:true}));
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    return window.ownedIme.writes;
  },keydown);
  const remote:string[]=[];for(const character of writes.join('')){if(character==='\x7f')remote.pop();else remote.push(character);}
  expect(remote.join(''),JSON.stringify({writes})).toBe('thethe');
});

test('Enter uses the final DOM commit, repeated Enter/end do not replay, and a next composition is independent',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='teh';area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'teh',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,5));
    for(let count=0;count<2;count++)area.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}));
    area.value='the';area.dispatchEvent(new CompositionEvent('compositionend',{data:'the',bubbles:true}));
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'the',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,5));
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='the';area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'the',bubbles:true}));
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'the',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,5));
    return window.ownedIme.writes;
  });
  expect(writes.join(''),JSON.stringify({writes})).toBe('the\rthe');
});

test('consecutive compositions before the commit timer preserve both legitimate messages',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    for(const text of ['你好','👩🏽‍💻']){
      const prefix=area.value;
      area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      area.value=prefix+text;
      area.dispatchEvent(new CompositionEvent('compositionupdate',{data:text,bubbles:true}));
      area.dispatchEvent(new CompositionEvent('compositionend',{data:text,bubbles:true}));
    }
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  });
  expect(writes.join(''),JSON.stringify({writes})).toBe('你好👩🏽‍💻');
});

test('hardware control commits preedit once and clears ownership before late end',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='owned';area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'owned',bubbles:true}));
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',code:'ArrowLeft',keyCode:37,bubbles:true,cancelable:true}));
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'owned',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  });
  expect(writes.join(''),JSON.stringify({writes})).toBe('owned\x1b[D');
});

test('unknown xterm helper shape keeps ordinary upstream keyboard behavior',async({page})=>{
  await page.evaluate(async()=>{
    window.ownedIme.dispose();
    const fixture=await import('/e2e/fixtures/TerminalImeHarness.ts');window.ownedIme=fixture.mountTerminalImeHarness(true);
  });
  await page.keyboard.type('owned');await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>window.ownedIme.writes.join(''))).toBe('owned\r');
  expect(await page.evaluate(()=>{window.ownedIme.observation.dispose();return window.ownedIme.textarea.getAttribute('autocomplete');})).toBeNull();
});

for(const inputType of ['insertReplacementText','insertCompositionText'])test(`unapplied combining correction sends no replay or guessed erasure for ${inputType}`,async({page})=>{
  const writes=await page.evaluate(async inputType=>{
    await window.ownedIme.replace('éx');await window.ownedIme.replace('èy',inputType);
    return window.ownedIme.writes;
  },inputType);
  expect(writes,JSON.stringify({writes})).toEqual(['éx']);
  expect(await page.evaluate(()=>window.ownedIme.proposal)).toEqual({text:'èy',truncated:false});
});

test('owned non-tail ASCII correction preserves editable context',async({page})=>{
  const result=await page.evaluate(async()=>{
    const owner=window.ownedIme;
    await owner.replace('teh tail');
    for(const [text,cursor] of [['the tail',3],['there tail',5],['the tail',3],['the the tail',7]] as const)
      await owner.replace(text,'insertReplacementText',cursor);
    let remote='';
    for(const character of owner.writes.join(''))remote=character==='\x7f'?remote.slice(0,-1):remote+character;
    return {remote,proposal:owner.proposal,readOnly:owner.textarea.readOnly};
  });
  expect(result).toEqual({remote:'the the tail',proposal:null,readOnly:false});
});

test('unapplied native Unicode correction does not submit a deferred Enter',async({page,context})=>{
  await page.evaluate(async()=>{await window.ownedIme.replace('éx');window.ownedIme.textarea.select();});
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'èy',selectionStart:3,selectionEnd:3});
  await page.evaluate(()=>window.ownedIme.textarea.dispatchEvent(new KeyboardEvent('keydown',{
    key:'Enter',code:'Enter',keyCode:13,bubbles:true,composed:true,cancelable:true,
  })));
  await cdp.send('Input.insertText',{text:'èy'});
  await cdp.detach();
  await page.waitForTimeout(20);
  const writes=await page.evaluate(()=>window.ownedIme.writes);
  expect(writes,JSON.stringify({writes})).toEqual(['éx']);
});

for(const boundary of ['reset','dispose'] as const)test(`unapplied context is cleared at the ${boundary} lifetime boundary`,async({page})=>{
  const result=await page.evaluate(async boundary=>{
    const owner=window.ownedIme;
    await owner.replace('éx');await owner.replace('èy');
    const before=owner.proposal;
    owner.observation[boundary]();
    return {before,after:owner.proposal,writes:owner.writes};
  },boundary);
  expect(result).toEqual({before:{text:'èy',truncated:false},after:null,writes:['éx']});
});

test('a skipped edit keeps the focused editor typing without dismissal',async({page,context})=>{
  const skipped=await page.evaluate(async()=>{
    const owner=window.ownedIme;
    await owner.replace('éx');await owner.replace('èy');
    return {proposal:owner.proposal,readOnly:owner.textarea.readOnly,focused:document.activeElement===owner.textarea,value:owner.textarea.value};
  });
  expect(skipped).toEqual({proposal:{text:'èy',truncated:false},readOnly:false,focused:true,value:''});
  const cdp=await context.newCDPSession(page);await cdp.send('Input.insertText',{text:'new'});await cdp.detach();
  await page.evaluate(()=>window.ownedIme.adapter.sendInput('protocol-reply','terminal-reply'));
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual(['éx','new','protocol-reply']);
  await page.evaluate(()=>window.ownedIme.observation.dismiss());
  expect(await page.evaluate(()=>({proposal:window.ownedIme.proposal,readOnly:window.ownedIme.textarea.readOnly,focused:document.activeElement===window.ownedIme.textarea})))
    .toEqual({proposal:null,readOnly:false,focused:true});
});

test('unapplied context is bounded without splitting a supplementary character',async({page})=>{
  const result=await page.evaluate(async()=>{
    await window.ownedIme.replace('éx');await window.ownedIme.replace('x'.repeat(65535)+'👩tail');
    const proposal=window.ownedIme.proposal;
    return {length:proposal?.text.length,truncated:proposal?.truncated,last:proposal?.text.slice(-1),writes:window.ownedIme.writes};
  });
  expect(result).toEqual({length:65535,truncated:true,last:'x',writes:['éx']});
});

test('protocol output between compositionend and commit does not consume the input owner',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const {textarea:area,adapter}=window.ownedIme;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='owned';area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'owned',bubbles:true}));
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'owned',bubbles:true}));
    adapter.sendInput('synthetic-protocol-reply','terminal-reply');
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  });
  expect(writes).toEqual(['synthetic-protocol-reply','owned']);
});

for(const boundary of ['reset','dispose','flush'] as const)test(`pending Enter is fenced by ${boundary} without duplicate input`,async({page})=>{
  const writes=await page.evaluate(async boundary=>{
    const {textarea:area,observation}=window.ownedIme;
    area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    area.value='owned';area.dispatchEvent(new CompositionEvent('compositionupdate',{data:'owned',bubbles:true}));
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}));
    area.dispatchEvent(new CompositionEvent('compositionend',{data:'owned',bubbles:true}));
    observation[boundary]();
    if(boundary==='flush')observation.flush();
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  },boundary);
  expect(writes).toEqual(boundary==='flush'?['owned']:[]);
});

test('a non-user protocol reply does not surrender the editable ASCII suffix',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const {textarea:area,adapter}=window.ownedIme;
    for(const value of ['teh','the']){
      await window.ownedIme.replace(value);
      if(value==='teh')adapter.sendInput('synthetic-protocol-reply','terminal-reply');
    }
    return window.ownedIme.writes;
  });
  expect(writes).toEqual(['teh','synthetic-protocol-reply','\x7f\x7fhe']);
});

test('hardware command boundary prevents a new correction from erasing the previous command',async({page})=>{
  await page.keyboard.type('owned');await page.keyboard.press('Enter');
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    for(const value of ['teh','the']){
      await window.ownedIme.replace(value);
    }
    return window.ownedIme.writes;
  });
  expect(writes.join('')).toBe('owned\rteh\x7f\x7fhe');
});

test('an edit after cursor movement retains unapplied context without replay',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    for(const value of ['teh','the']){
      await window.ownedIme.replace(value);
      if(value==='teh')area.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',code:'ArrowLeft',keyCode:37,bubbles:true,cancelable:true}));
    }
    return window.ownedIme.writes;
  });
  expect(writes).toEqual(['teh','\x1b[D']);
  expect(await page.evaluate(()=>window.ownedIme.proposal)).toEqual({text:'the',truncated:false});
});

test('a changed DOM baseline retains the intercepted edit for review without replay',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const area=window.ownedIme.textarea;
    area.value='foreign';area.setSelectionRange(7,7);
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
    area.dispatchEvent(new InputEvent('beforeinput',{data:'updated',inputType:'insertReplacementText',bubbles:true,composed:true}));
    area.value='updated';area.setSelectionRange(7,7);
    area.dispatchEvent(new InputEvent('input',{data:'updated',inputType:'insertReplacementText',bubbles:true,composed:true}));
    await new Promise(resolve=>setTimeout(resolve,5));
    return window.ownedIme.writes;
  });
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>window.ownedIme.proposal)).toEqual({text:'updated',truncated:false});
});

for(const boundary of ['reset','another focused control'] as const)test(`native CDP composition cannot commit into a revoked editor after ${boundary}`,async({page,context})=>{
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'owned',selectionStart:5,selectionEnd:5});
  await page.evaluate(boundary=>{
    if(boundary==='reset')window.ownedIme.observation.reset();
    else {const button=document.createElement('button');button.textContent='Owned focus boundary';document.body.append(button);button.focus();}
  },boundary);
  await cdp.send('Input.insertText',{text:'owned'});
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual([]);
  expect(await page.evaluate(()=>window.ownedIme.textarea.readOnly)).toBe(true);
  await page.evaluate(()=>window.ownedIme.adapter.sendInput('synthetic-protocol-reply','terminal-reply'));
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual(['synthetic-protocol-reply']);
  await cdp.detach();
});

test('a newly focused editor preserves explicit key229-absent native input after revocation',async({page,context})=>{
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'old',selectionStart:3,selectionEnd:3});
  await page.evaluate(()=>{window.ownedIme.observation.reset();window.ownedIme.observation.resume();window.ownedIme.adapter.focus();});
  // CDP targets the newly focused editor; it cannot represent an old Android InputConnection.
  await cdp.send('Input.insertText',{text:'new 👩🏽‍💻'});
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual(['new 👩🏽‍💻']);
  await cdp.detach();
});

test('foreground eligibility returning alone does not revive a revoked native composition editor',async({page,context})=>{
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'old',selectionStart:3,selectionEnd:3});
  await page.evaluate(()=>window.ownedIme.setAcceptsInput(false));
  await cdp.send('Input.insertText',{text:'old'});
  await page.evaluate(()=>window.ownedIme.setAcceptsInput(true));
  await cdp.send('Input.insertText',{text:'old'});
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual([]);
  expect(await page.evaluate(()=>window.ownedIme.textarea.readOnly)).toBe(true);
  const screen=(await page.evaluate(()=>window.ownedIme.adapter.screenBounds()))!;
  await page.mouse.click(screen.left+12,screen.top+12);
  expect(await page.evaluate(()=>window.ownedIme.textarea.readOnly)).toBe(false);
  await cdp.send('Input.insertText',{text:'old'});
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual(['old']);
  await cdp.detach();
});

test('observer disposal restores original readonly state and a rebound editor accepts new native input',async({page,context})=>{
  const states=await page.evaluate(async()=>{
    const {adapter,textarea:area,observation,writes}=window.ownedIme;
    observation.reset();observation.dispose();
    const restored=area.readOnly,completionRestored=area.getAttribute('autocomplete');
    area.readOnly=true;area.setAttribute('autocomplete','on');
    const readonly=adapter.observeInput!(data=>writes.push(data));
    readonly.reset();readonly.resume();const retained=area.readOnly,completionActive=area.getAttribute('autocomplete');readonly.dispose();const disposed=area.readOnly,completionDisposed=area.getAttribute('autocomplete');
    area.readOnly=false;area.removeAttribute('autocomplete');
    window.ownedIme.observation=adapter.observeInput!(data=>writes.push(data));
    window.ownedIme.observation.resume();adapter.focus();
    return {restored,retained,disposed,completionRestored,completionActive,completionDisposed};
  });
  expect(states).toEqual({restored:false,retained:true,disposed:true,completionRestored:null,completionActive:'off',completionDisposed:'on'});
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.insertText',{text:'rebound'});
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual(['rebound']);
  await cdp.detach();
});

test('revoked unsupported-edit fallback cannot emit after the editor is explicitly resumed',async({page})=>{
  const writes=await page.evaluate(async()=>{
    await window.ownedIme.replace('éx');
    const {textarea:area,observation,adapter}=window.ownedIme;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
    area.value='èy';area.setSelectionRange(area.value.length,area.value.length);
    area.dispatchEvent(new InputEvent('input',{data:'èy',inputType:'insertReplacementText',bubbles:true,composed:true}));
    observation.reset();observation.resume();adapter.focus();
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  });
  expect(writes).toEqual(['éx']);
});

for(const [value,inputType,expected] of [['é','insertReplacementText','\x7f'],['👩🏽‍💻','insertReplacementText','👩🏽‍💻'],['owned paste','insertFromPaste','owned paste']] as const)test(`unapplied corrections preserve literal paste for ${inputType} ${value}`,async({page})=>{
  const writes=await page.evaluate(async({value,inputType})=>{
    if(inputType!=='insertFromPaste')await window.ownedIme.replace('éx');
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
    area.value=value;area.setSelectionRange(value.length,value.length);
    area.dispatchEvent(new InputEvent('input',{data:value,inputType,bubbles:true,composed:true}));
    await new Promise(resolve=>setTimeout(resolve,10));
    return window.ownedIme.writes;
  },{value,inputType});
  expect(writes).toEqual(inputType==='insertFromPaste'?[expected]:value==='é'?['éx',expected]:['éx']);
});

test('native composition replacing an owned committed ASCII range edits the original word',async({page,context})=>{
  await page.evaluate(async()=>{await window.ownedIme.replace('teh');window.ownedIme.textarea.setSelectionRange(0,3);});
  await commitNativeComposition(page,context,'the');
  const writes=await page.evaluate(()=>window.ownedIme.writes);
  const remote:string[]=[];for(const character of writes.join('')){if(character==='\x7f')remote.pop();else remote.push(character);}
  expect(remote.join(''),JSON.stringify({writes})).toBe('the');
  await page.keyboard.press('Enter');
  await test.info().attach('owned-native-range-wire',{body:JSON.stringify({writes:await page.evaluate(()=>window.ownedIme.writes)}),contentType:'application/json'});
});

for(const [initial,replacement,cursor] of [['éx','èy',false],['teh','the',true]] as const)test(`native selected-range composition keeps unsupported erasure bounded after cursor=${cursor} ${initial}`,async({page,context})=>{
  await page.evaluate(initial=>window.ownedIme.replace(initial),initial);
  if(cursor)await page.keyboard.press('ArrowLeft');
  await page.evaluate(()=>window.ownedIme.textarea.select());
  await commitNativeComposition(page,context,replacement);
  expect(await page.evaluate(()=>window.ownedIme.writes)).toEqual(cursor?[initial,'\x1b[D']:[initial]);
});

test.describe('Mac platform contract',()=>{
  test.use({userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'});
for(const macOptionIsMeta of [false,true])for(const screenReaderMode of [false,true])test(`Mac platform native composition and controls keep macOptionIsMeta=${macOptionIsMeta} screenReaderMode=${screenReaderMode}`,async({page,context})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}));
  await page.reload();
  const configuration=await page.evaluate(async options=>{
    const {mountTerminalImeHarness}=await import('/e2e/fixtures/TerminalImeHarness.ts');
    window.ownedIme=mountTerminalImeHarness(false,options);
    return {mac:(window.ownedIme.terminal as unknown as {_core:{browser:{isMac:boolean}}})._core.browser.isMac,screenReaderMode:window.ownedIme.terminal.options.screenReaderMode,macOptionIsMeta:window.ownedIme.terminal.options.macOptionIsMeta};
  },{macOptionIsMeta,screenReaderMode});
  expect(configuration).toEqual({mac:true,macOptionIsMeta,screenReaderMode});
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'你好',selectionStart:2,selectionEnd:2});
  await cdp.send('Input.insertText',{text:'你好'});
  await expect.poll(()=>page.evaluate(()=>window.ownedIme.writes.join(''))).toBe('你好');
  await page.keyboard.press('Enter');
  await page.keyboard.type('c');
  await page.keyboard.press('Alt+x');
  // Chromium emulates key events, not macOS layout conversion; provide its native text commit explicitly.
  if(!macOptionIsMeta)await cdp.send('Input.insertText',{text:'≈'});
  expect(await page.evaluate(()=>window.ownedIme.writes.join(''))).toBe(`你好\rc${macOptionIsMeta?'\x1bx':'≈'}`);
  await cdp.detach();
});

});


test('sustained software messages keep a long owned context without replaying it after Enter',async({page,context})=>{
  const prefix='Inspect the owned workspace and report progress. '.repeat(12);
  for(let message=0;message<3;message++){
    await commitNativeComposition(page,context,prefix);
    await expect.poll(()=>page.evaluate(()=>window.ownedIme.textarea.value.length)).toBe(prefix.length);
    expect(prefix.length).toBeGreaterThan(512);
    await commitNativeComposition(page,context,'teh');
    await page.evaluate(()=>{const area=window.ownedIme.textarea;area.setSelectionRange(area.value.length-3,area.value.length);});
    await commitNativeComposition(page,context,'the');
    await expect.poll(()=>page.evaluate(()=>window.ownedIme.textarea.value)).toBe(prefix+'the');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(()=>window.ownedIme.textarea.value)).toBe('');
  }
  const writes=await page.evaluate(()=>window.ownedIme.writes);
  const remote:string[]=[];for(const character of writes.join('')){if(character==='\x7f')remote.pop();else remote.push(character);}
  expect(remote.join(''),JSON.stringify({writes})).toBe((prefix+'the\r').repeat(3));
});

for(const [inputType,initial,replacement,typed,final] of [
  ['insertCompositionText','teh','the','The tail','The the tail'],
  ['insertFromPaste','teh','the tail','The tail','The the tail'],
  ['deleteContentForward','abc def','abc ','ABC more','ABC '],
] as const)test(`owned fallback ${inputType} preserves exact edits and the next editable suffix`,async({page})=>{
  await page.evaluate(initial=>window.ownedIme.replace(initial),initial);
  const read=()=>page.evaluate(()=>{const o=window.ownedIme;let remote='';for(const c of o.writes.join(''))remote=c==='\x7f'?remote.slice(0,-1):remote+c;return {remote,proposal:o.proposal,readOnly:o.textarea.readOnly,sends:o.writes.length};});
  await page.evaluate(({replacement,inputType})=>window.ownedIme.replace(replacement,inputType,0),{replacement,inputType});
  expect(await read()).toEqual({remote:replacement,proposal:null,readOnly:false,sends:2});
  await page.evaluate(typed=>window.ownedIme.replace(typed,'insertReplacementText',0),typed);
  expect(await read()).toEqual({remote:typed,proposal:null,readOnly:false,sends:3});
  await page.evaluate(({final,inputType})=>window.ownedIme.replace(final,inputType,0),{final,inputType});
  expect(await read()).toEqual({remote:final,proposal:null,readOnly:false,sends:4});
});

for(const barrier of ['blur','reset','access','replacement'] as const)test(`pending owned fallback retires before ${barrier} and fresh input`,async({page})=>{
  const result=await page.evaluate(async barrier=>{
    const o=window.ownedIme;await o.replace('old');const staleWrites=o.writes;
    const area=o.textarea;area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
    area.value='new';area.setSelectionRange(0,0);area.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data:'new',bubbles:true,composed:true}));
    if(barrier==='replacement'){o.dispose();const {mountTerminalImeHarness}=await import('/e2e/fixtures/TerminalImeHarness.ts');window.ownedIme=mountTerminalImeHarness();}
    else if(barrier==='access')o.setAcceptsInput(false);
    else if(barrier==='reset')o.observation.reset();else area.blur();
    await new Promise(resolve=>setTimeout(resolve,10));const afterRetirement=[...staleWrites];
    if(barrier!=='replacement'){if(barrier==='access')o.setAcceptsInput(true);o.observation.resume();o.adapter.focus();}
    await window.ownedIme.replace('fresh');
    return {afterRetirement,oldWrites:[...staleWrites],freshWrites:[...window.ownedIme.writes],replaced:window.ownedIme.adapter!==o.adapter};
  },barrier);
  expect(result.afterRetirement).toEqual(['old']);expect(result.replaced).toBe(barrier==='replacement');
  expect(result.oldWrites).toEqual(barrier==='replacement'?['old']:['old','fresh']);
  expect(result.freshWrites).toEqual(barrier==='replacement'?['fresh']:['old','fresh']);
});

test('unknown edits without key229 keep the upstream fallback boundary',async({page})=>{
  const writes=await page.evaluate(async()=>{const o=window.ownedIme;await o.replace('owned');o.textarea.value='other';o.textarea.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data:'other',bubbles:true,composed:true}));await new Promise(resolve=>setTimeout(resolve,10));return o.writes;});
  expect(writes).toEqual(['owned']);
});

test('beforeinput and the next key229 flush each pending fallback exactly once',async({page})=>{
  const writes=await page.evaluate(async()=>{
    const o=window.ownedIme;await o.replace('teh');const area=o.textarea;
    for(const [value,inputType]of [['the','insertCompositionText'],['there','insertText'],['there the','insertCompositionText']]){
      area.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,composed:true}));
      area.dispatchEvent(new InputEvent('beforeinput',{inputType,data:value,bubbles:true,composed:true,cancelable:true}));
      area.value=value;area.setSelectionRange(0,0);area.dispatchEvent(new InputEvent('input',{inputType,data:value,bubbles:true,composed:true}));
    }
    await new Promise(resolve=>setTimeout(resolve,10));return o.writes;
  });
  expect(writes).toEqual(['teh','\x7f\x7fhe','re',' the']);
});


test('forward deletion without key229 keeps owned suggestions and subsequent typing in sync',async({page,context})=>{
  await commitNativeComposition(page,context,'abc def');
  const result=await page.evaluate(()=>{
    const o=window.ownedIme,area=o.textarea;
    const edit=(start:number,end:number,text:string,inputType:string)=>{
      area.setSelectionRange(start,end);
      area.dispatchEvent(new InputEvent('beforeinput',{inputType,data:text||null,bubbles:true,composed:true,cancelable:true}));
      area.setRangeText(text,start,end,'end');
      area.dispatchEvent(new InputEvent('input',{inputType,data:text||null,bubbles:true,composed:true}));
    };
    edit(4,7,'','deleteContentForward');
    edit(0,4,'xyz ','insertReplacementText');
    edit(4,4,'tail','insertText');
    return {writes:o.writes,proposal:o.proposal,readOnly:area.readOnly};
  });
  expect(result).toEqual({writes:['abc def','\x7f\x7f\x7f','\x7f\x7f\x7f\x7fxyz ','tail'],proposal:null,readOnly:false});
});

for(const boundary of ['unicode','cursor'] as const)test(`forward deletion without key229 skips ${boundary} edits without blocking`,async({page,context})=>{
  await commitNativeComposition(page,context,boundary==='unicode'?'éx':'abc');
  if(boundary==='cursor')await page.keyboard.press('ArrowLeft');
  const result=await page.evaluate(()=>{
    const o=window.ownedIme,area=o.textarea;
    area.setSelectionRange(0,1);
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'deleteContentForward',bubbles:true,composed:true,cancelable:true}));
    area.setRangeText('',0,1,'end');
    area.dispatchEvent(new InputEvent('input',{inputType:'deleteContentForward',bubbles:true,composed:true}));
    return {writes:o.writes,proposal:o.proposal,readOnly:area.readOnly};
  });
  expect(result.writes).toEqual(boundary==='unicode'?['éx']:['abc','\x1b[D']);
  expect(result.proposal).toEqual({text:boundary==='unicode'?'x':'bc',truncated:false});
  expect(result.readOnly).toBe(false);
});


test('zero-code Process preserves owned text before a native suggestion',async({page,context})=>{
  await commitNativeComposition(page,context,'teh');
  await page.evaluate(()=>{
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    area.dispatchEvent(new KeyboardEvent('keyup',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    area.select();
  });
  await commitNativeComposition(page,context,'the');
  expect(await page.evaluate(()=>({writes:window.ownedIme.writes,proposal:window.ownedIme.proposal}))).toEqual({writes:['teh','\x7f\x7fhe'],proposal:null});
});

test('zero-code Process during composition does not commit or replay preedit',{tag:'@shared-ime'},async({page,context})=>{
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'teh',selectionStart:3,selectionEnd:3});
  await page.evaluate(native=>{
    const area=native?window.nativeSurface.session.adapter.inputElement()!:window.ownedIme.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    area.dispatchEvent(new KeyboardEvent('keypress',{key:'Unidentified',keyCode:0,bubbles:true,composed:true}));
  },native);
  const writes=()=>page.evaluate(native=>native?window.nativeSurface.core!.inputs.map(input=>input.data):window.ownedIme.writes,native);
  expect(await writes()).toEqual([]);
  await cdp.send('Input.insertText',{text:'the'});
  await expect.poll(writes).toEqual(['the']);
  await cdp.detach();
});

test('modified Process still fences previous input',async({page,context})=>{
  await commitNativeComposition(page,context,'teh');
  await page.evaluate(()=>{
    const area=window.ownedIme.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:0,ctrlKey:true,bubbles:true,composed:true}));
    area.dispatchEvent(new KeyboardEvent('keyup',{key:'Process',keyCode:0,ctrlKey:true,bubbles:true,composed:true}));
    area.select();
  });
  await commitNativeComposition(page,context,'the');
  expect(await page.evaluate(()=>({writes:window.ownedIme.writes,proposal:window.ownedIme.proposal}))).toEqual({writes:['teh'],proposal:{text:'the',truncated:false}});
});


test('a finished keypress cannot classify later terminal output as hardware input',async({page})=>{
  const writes=await page.evaluate(()=>{
    const o=window.ownedIme,area=o.textarea;
    area.dispatchEvent(new KeyboardEvent('keypress',{key:'x',charCode:120,keyCode:120,which:120,bubbles:true,composed:true,cancelable:true}));
    area.dispatchEvent(new KeyboardEvent('keyup',{key:'x',bubbles:true,composed:true}));
    o.adapter.sendInput('!','keyboard');
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:'y',bubbles:true,composed:true}));
    area.value+='y';area.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'y',bubbles:true,composed:true}));
    return o.writes;
  });
  expect(writes).toEqual(['x','!','y']);
});

test('Process clears a previous held hardware classification before software input',async({page,context})=>{
  await commitNativeComposition(page,context,'teh');
  const writes=await page.evaluate(()=>{
    const o=window.ownedIme,area=o.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',keyCode:39,bubbles:true,composed:true}));
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:'z',bubbles:true,composed:true}));
    area.value+='z';area.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'z',bubbles:true,composed:true}));
    return o.writes;
  });
  expect(writes).toEqual(['teh','\x1b[C','z']);
});


for(const preedit of [false,true])test(`a hardware keypress after Process sends once with preedit=${preedit}`,async({page,context})=>{
  const cdp=await context.newCDPSession(page);
  if(preedit)await cdp.send('Input.imeSetComposition',{text:'teh',selectionStart:3,selectionEnd:3});
  else await commitNativeComposition(page,context,'teh');
  const writes=await page.evaluate(preedit=>{
    const o=window.ownedIme,area=o.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    area.dispatchEvent(new KeyboardEvent('keypress',{key:'x',charCode:120,keyCode:120,which:120,bubbles:true,composed:true,cancelable:true}));
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:'x',bubbles:true,composed:true}));
    area.value+='x';area.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'x',bubbles:true,composed:true}));
    if(preedit)area.dispatchEvent(new CompositionEvent('compositionend',{data:'teh',bubbles:true,composed:true}));
    else area.dispatchEvent(new KeyboardEvent('keyup',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    return o.writes;
  },preedit);
  expect(writes).toEqual(['teh','x']);await cdp.detach();
});

test('an unsafe Process composition is skipped without blocking a hardware keypress',async({page,context})=>{
  await commitNativeComposition(page,context,'éx');
  await page.evaluate(()=>window.ownedIme.textarea.setSelectionRange(0,1));
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'a',selectionStart:1,selectionEnd:1});
  const result=await page.evaluate(()=>{
    const o=window.ownedIme,area=o.textarea;
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:0,bubbles:true,composed:true}));
    area.dispatchEvent(new KeyboardEvent('keypress',{key:'x',charCode:120,keyCode:120,which:120,bubbles:true,composed:true,cancelable:true}));
    return {writes:o.writes,proposal:o.proposal,readOnly:area.readOnly};
  });
  expect(result).toEqual({writes:['éx','x'],proposal:{text:'ax',truncated:false},readOnly:false});await cdp.detach();
});


for(const boundary of ['blur','access'] as const)test(`keypress after ${boundary} sends no terminal input`,async({page},testInfo)=>{
  const result=await page.evaluate(boundary=>{
    const o=window.ownedIme,area=o.textarea;
    if(boundary==='blur')area.blur();else o.setAcceptsInput(false);
    area.dispatchEvent(new KeyboardEvent('keypress',{key:'x',charCode:120,keyCode:120,which:120,bubbles:true,composed:true,cancelable:true}));
    return {writes:o.writes,readOnly:area.readOnly};
  },boundary);
  expect(result,testInfo.title).toEqual({writes:[],readOnly:true});
});

test('keyless composition-text replacement preserves an owned ASCII suffix',async({page})=>{
  const result=await page.evaluate(async()=>{
    const owner=window.ownedIme;await owner.replace('teh');
    const area=owner.textarea;
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertCompositionText',data:'the',bubbles:true,composed:true}));
    area.value='the';area.setSelectionRange(3,3);
    area.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data:'the',bubbles:true,composed:true}));
    await new Promise(resolve=>setTimeout(resolve,5));
    return {writes:owner.writes,proposal:owner.proposal,readOnly:area.readOnly};
  });
  expect(result).toEqual({writes:['teh','\x7f\x7fhe'],proposal:null,readOnly:false});
});


test('synthetic clipboard paste follows the xterm paste owner once',async({page})=>{
  const writes=await page.evaluate(()=>{
    const owner=window.ownedIme, data=new DataTransfer();data.setData('text/plain','owned paste');
    owner.textarea.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,composed:true}));
    return owner.writes;
  });
  expect(writes).toEqual(['owned paste']);
});

test('keyless composition-text correction refuses unowned Unicode erasure',async({page})=>{
  const result=await page.evaluate(async()=>{
    const owner=window.ownedIme;await owner.replace('éx');const area=owner.textarea;
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertCompositionText',bubbles:true,composed:true}));
    area.value='èy';area.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',bubbles:true,composed:true}));
    return {writes:owner.writes,proposal:owner.proposal,readOnly:area.readOnly};
  });
  expect(result).toEqual({writes:['éx'],proposal:{text:'èy',truncated:false},readOnly:false});
});

for(const abandoned of ['canceled','intervening input','intervening keydown','aborted'] as const)test(`${abandoned} retires a keyless composition beforeinput`,async({page})=>{
  const writes=await page.evaluate(async abandoned=>{
    const owner=window.ownedIme;await owner.replace('teh');const area=owner.textarea;
    if(abandoned==='canceled')area.addEventListener('beforeinput',event=>event.preventDefault(),{once:true});
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertCompositionText',bubbles:true,composed:true,cancelable:true}));
    if(abandoned==='aborted')await Promise.resolve();
    if(abandoned==='intervening keydown')area.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',bubbles:true,composed:true}));
    if(abandoned==='intervening input')area.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste',bubbles:true,composed:true}));
    area.value='the';area.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',bubbles:true,composed:true}));
    return owner.writes;
  },abandoned);
  expect(writes).toEqual(['teh']);
});

test('revocation retires a pending keyless composition beforeinput',async({page})=>{
  const result=await page.evaluate(async()=>{
    const owner=window.ownedIme;await owner.replace('teh');const area=owner.textarea;
    area.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertCompositionText',bubbles:true,composed:true}));
    owner.setAcceptsInput(false);area.value='the';area.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',bubbles:true,composed:true}));
    return {writes:owner.writes,proposal:owner.proposal};
  });
  expect(result).toEqual({writes:['teh'],proposal:null});
});
