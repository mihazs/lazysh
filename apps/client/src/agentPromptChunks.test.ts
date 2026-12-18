import {expect,it} from 'vitest';
import {promptChunks} from './agentPromptChunks';

it('streams more than a MiB without splitting a Unicode character or changing content',()=>{
  const text=('x'.repeat(4095)+'🌱\n界\t').repeat(270);
  const encoded=new TextEncoder();
  let offset=0,count=0;
  for(const part of promptChunks(text,4096)){
    expect(encoded.encode(part).length).toBeLessThanOrEqual(4096);
    expect(part).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(text.slice(offset,offset+part.length)).toBe(part);
    offset+=part.length;count++;
  }
  expect(offset).toBe(text.length);expect(count).toBeGreaterThan(256);
});
