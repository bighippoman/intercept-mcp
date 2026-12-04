import {describe,it,expect} from 'vitest';
import {relevantPassages} from '../passages.js';
import {runPipeline} from '../pipeline.js';
import {requestSignal} from '../request-context.js';
describe('research evidence and provider latency',()=>{
 it('returns verbatim deep passages with source offsets and a citation',()=>{
  const content='# Introduction\n\n'+('General overview of the surrounding subject. '.repeat(100))+'\n\n## Quantum error correction\n\nA surface code uses stabilizer measurements to detect errors.';
  const result=relevantPassages(content,'quantum error correction','https://example.org/paper');
  expect(result.length).toBeGreaterThan(0);expect(result[0].text).toContain('stabilizer');expect(content.slice(result[0].startIndex,result[0].endIndex)).toBe(result[0].text);expect(result[0].citationUrl).toContain('https://example.org/paper#:~:text=');
 });
 it('does not wait for a stalled hosted provider after usable content arrives',async()=>{
  let cancelled=false;const start=Date.now();
  const result=await runPipeline('https://example.org/',[
   {name:'fast',tier:2,fetch:async()=>({content:'Readable full document',source:'fast',quality:.8,timing:1})},
   {name:'stalled',tier:2,fetch:()=>new Promise((_,reject)=>requestSignal()!.addEventListener('abort',()=>{cancelled=true;reject(new Error('cancelled'));},{once:true}))},
  ]);
  expect(result.result.source).toBe('fast');expect(Date.now()-start).toBeLessThan(800);expect(cancelled).toBe(true);
 });
});

it('keeps short technical terms and ignores question filler', () => {
 const content='# AI systems\n\nAI systems use training data to classify information and support decisions.\n\n# Other topic\n\nGardening improves soil and plant health.';
 const result=relevantPassages(content,'How does AI use data?','https://example.org/guide');
 expect(result.length).toBeGreaterThan(0);expect(result[0].text).toContain('AI systems');
 expect(relevantPassages(content,'AI','https://example.org/guide').length).toBeGreaterThan(0);
});

it('respects the total excerpt budget and exact Unicode/whitespace offsets', () => {
 const content='\n  # AI evidence 🌍\n\n'+Array.from({length:30},(_,i)=>`AI research example ${i} describes independent evidence and compares source methods. `).join('\n\n')+'\n  ';
 const result=relevantPassages(content,'AI research evidence','https://example.org/guide',3,350);
 expect(result.length).toBeGreaterThan(0);
 expect(result.reduce((sum,p)=>sum+p.text.length,0)).toBeLessThanOrEqual(350);
 for(const passage of result)expect(content.slice(passage.startIndex,passage.endIndex)).toBe(passage.text);
 for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++)expect(result[i].endIndex<=result[j].startIndex || result[j].endIndex<=result[i].startIndex).toBe(true);
});

it('does not return repeated copies of the same relevant paragraph', () => {
 const paragraph='AI research evaluates evidence from source documents and compares methods to explain how model behavior changes. ';
 const content=Array.from({length:35},()=>paragraph).join('\n\n');
 const result=relevantPassages(content,'AI research evidence','https://example.org/guide');
 expect(result).toHaveLength(1);
});

it('retains fenced examples and table headers with their full heading paths', () => {
 const content='# Client manual\n\n## Requests\n\n### Retry configuration\n\n```js\nconst retry = { attempts: 3, backoff: 200 };\nconsole.log(retry);\n```\n\n## Plan limits\n\n| Plan | Requests per minute |\n| --- | --- |\n| Starter | 60 |\n| Team | 600 |\n';
 const code=relevantPassages(content,'retry configuration attempts','https://example.org/manual',1,800)[0];
 expect(code.kind).toBe('code');expect(code.headingPath).toEqual(['Client manual','Requests','Retry configuration']);expect(code.text).toContain('```js');expect(code.text).toContain('console.log(retry);\n```');expect(code.truncated).toBe(false);
 const table=relevantPassages(content,'Team requests minute','https://example.org/manual',1,800)[0];
 expect(table.kind).toBe('table');expect(table.text).toContain('| Plan | Requests per minute |');expect(table.text).toContain('| Team | 600 |');
 for(const passage of [code,table])expect(content.slice(passage.startIndex,passage.endIndex)).toBe(passage.text);
});

it('labels a structural block cut by a small caller budget', () => {
 const content='# API\n\n```js\n'+Array.from({length:30},(_,i)=>`retry(${i});`).join('\n')+'\n```';
 const result=relevantPassages(content,'retry','https://example.org/',1,100);
 expect(result[0].text.length).toBeLessThanOrEqual(100);expect(result[0].truncated).toBe(true);expect(result[0].kind).toBe('code');
});
