import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../server.js';
import { __resetAuthForTests } from '../auth.js';

const target='https://research.example.org/evidence';
const markdown='# AI evidence\n\n'+Array.from({length:12},(_,i)=>`## Study ${i+1}\n\nAI systems use data to compare research methods and identify patterns in independent evidence. This example examines source quality, reproducibility, reasoning, statistical uncertainty and observed behavior in experiment ${i+1}.\n\n`).join('');
const ddg='<div class="result"><a class="result__a" href="https://research.example.org/evidence">AI evidence</a><div class="result__snippet">Research methods</div></div>';
let client:Client,server:ReturnType<typeof createServer>;
beforeEach(async()=>{
 for(const name of ['BRAVE_API_KEY','GITHUB_TOKEN','INTERCEPT_AUTH'])vi.stubEnv(name,'');
 vi.stubEnv('SEARXNG_URL','https://search.example.org');vi.stubEnv('INTERCEPT_SHARED_CACHE','false');__resetAuthForTests();
 server=createServer();client=new Client({name:'contract-test',version:'1'});const [ct,st]=InMemoryTransport.createLinkedPair();await server.connect(st);await client.connect(ct);
});
afterEach(async()=>{await client.close();await server.close();vi.restoreAllMocks();vi.unstubAllEnvs();__resetAuthForTests();});
const data=(result:unknown)=>result as {isError?:boolean;structuredContent:any;content:Array<{text:string}>};

it('tries the next search provider after an empty result',async()=>{
 const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async input=>new URL(String(input)).hostname === 'search.example.org'?Response.json({results:[]}):new Response(ddg));
 const result=data(await client.callTool({name:'search',arguments:{query:'How does AI use data?'}}));
 expect(result.isError).toBeFalsy();expect(result.structuredContent.source).toBe('duckduckgo');expect(result.structuredContent.results).toHaveLength(1);
 expect(result.structuredContent.attempts).toEqual([{source:'searxng',status:'empty'},{source:'duckduckgo',status:'success'}]);expect(fetch).toHaveBeenCalledTimes(2);
});

it('reports genuine no-results separately from a provider outage',async()=>{
 vi.spyOn(globalThis,'fetch').mockImplementation(async input=>new URL(String(input)).hostname === 'search.example.org'?Response.json({results:[]}):new Response('<div class="no-results">No results found</div>'));
 const search=data(await client.callTool({name:'search',arguments:{query:'unmatched query'}}));
 expect(search.isError).toBeFalsy();expect(search.structuredContent.status).toBe('no_results');expect(search.structuredContent.results).toEqual([]);
 const research=data(await client.callTool({name:'research',arguments:{query:'unmatched query'}}));
 expect(research.isError).toBeFalsy();expect(research.structuredContent.searchStatus).toBe('no_results');expect(research.structuredContent.results).toEqual([]);
 vi.mocked(globalThis.fetch).mockImplementation(async()=>new Response('unavailable',{status:503}));
 const failed=data(await client.callTool({name:'search',arguments:{query:'unmatched query'}}));expect(failed.isError).toBe(true);expect(failed.content[0].text).toContain('unavailable');
});

it('falls back when a provider reports engine failures instead of treating that as an empty query',async()=>{
 vi.spyOn(globalThis,'fetch').mockImplementation(async input=>new URL(String(input)).hostname === 'search.example.org'?Response.json({results:[],unresponsive_engines:[['engine','timeout']]}):new Response(ddg));
 const result=data(await client.callTool({name:'search',arguments:{query:'AI research'}}));
 expect(result.structuredContent.attempts[0]).toEqual({source:'searxng',status:'unavailable'});expect(result.structuredContent.source).toBe('duckduckgo');
});

it('preserves conditional-check freshness through shared and session caches and every tool envelope',async()=>{
 vi.stubEnv('INTERCEPT_SHARED_CACHE','true');
 const retrievedAt=new Date(Date.now()-2*86400_000).toISOString(),checkedAt=new Date(Date.now()-10_000).toISOString(),hash=createHash('sha256').update(markdown).digest('hex');
 const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async input=>{
  const url=String(input);
  if(new URL(url).hostname === 'search.example.org')return Response.json({results:[{title:'AI evidence',url:target,content:'AI research'}]});
  if(new URL(url).hostname === 'agentsweb.org')return Response.json({url:target,markdown,source:'origin',source_kind:'live',completeness:'complete',content_hash:hash,trust_level:2,age_seconds:10,retrieved_at:retrievedAt,verified_at:retrievedAt,checked_at:checkedAt,validation:'not_modified'});
  throw new Error('Unexpected origin retrieval after a recent validation');
 });
 const batch=data(await client.callTool({name:'fetch_batch',arguments:{urls:[target],maxLength:300,maxAgeSeconds:30}}));
 expect(batch.structuredContent.results[0]).toMatchObject({ok:true,completeness:'partial',sourceKind:'live',retrievedAt,verifiedAt:retrievedAt,checkedAt,validation:'not_modified',contentHash:hash,canonicalUrl:target,returnedLength:300,truncated:true});
 const full=data(await client.callTool({name:'fetch',arguments:{url:target,maxAgeSeconds:30,maxLength:10000}}));
 expect(full.structuredContent.completeness).toBe('complete');expect(full.structuredContent.source).toContain('cache (agentsweb');
 const research=data(await client.callTool({name:'research',arguments:{query:'AI research',count:1,maxLength:10000}}));
 expect(research.structuredContent.results[0]).toMatchObject({fetched:true,sourceKind:'live',retrievedAt,checkedAt,validation:'not_modified',contentHash:hash,completeness:'complete'});
 expect(fetch.mock.calls.filter(([input])=>new URL(String(input)).hostname === 'agentsweb.org')).toHaveLength(1);
});

it('preserves the archive timestamp in batch and research structured results',async()=>{
 vi.stubEnv('INTERCEPT_SHARED_CACHE','true');const archivedAt='2020-01-01T00:00:00Z';
 vi.spyOn(globalThis,'fetch').mockImplementation(async input=>new URL(String(input)).hostname === 'search.example.org'?Response.json({results:[{title:'AI evidence',url:target,content:'AI research'}]}):Response.json({url:target,markdown,source:'wayback',source_kind:'archive',completeness:'complete',trust_level:1,age_seconds:10,retrieved_at:new Date().toISOString(),archived_at:archivedAt}));
 const batch=data(await client.callTool({name:'fetch_batch',arguments:{urls:[target],maxLength:10000}}));expect(batch.structuredContent.results[0]).toMatchObject({sourceKind:'archive',archivedAt,completeness:'complete'});
 const research=data(await client.callTool({name:'research',arguments:{query:'AI research',count:1,maxLength:10000}}));expect(research.structuredContent.results[0]).toMatchObject({sourceKind:'archive',archivedAt,completeness:'complete'});
});

it('enforces the source-text budget in passage-only research without returning the entire document on no matches',async()=>{
 vi.spyOn(globalThis,'fetch').mockImplementation(async input=>new URL(String(input)).hostname === 'search.example.org'?Response.json({results:[{title:'Evidence source',url:target,content:'Research methods'}]}):new Response(markdown,{headers:{'Content-Type':'text/markdown'}}));
 const result=data(await client.callTool({name:'research',arguments:{query:'How does AI use data?',count:1,passagesOnly:true,maxLength:250}}));
 const source=result.structuredContent.results[0];expect(source.passages.length).toBeGreaterThan(0);expect(source.passages.reduce((sum:number,p:any)=>sum+p.text.length,0)).toBeLessThanOrEqual(250);expect(source.returnedLength).toBeLessThanOrEqual(250);expect(source.completeness).toBe('partial');expect(source.nextStartIndex).toBeUndefined();
 for(const p of source.passages)expect(markdown.slice(p.startIndex,p.endIndex)).toBe(p.text);
 const unmatched=data(await client.callTool({name:'research',arguments:{query:'weather forecast',count:1,passagesOnly:true,maxLength:250}}));
 expect(unmatched.structuredContent.results[0].passages).toEqual([]);expect(unmatched.structuredContent.results[0].returnedLength).toBe(0);expect(unmatched.content[0].text).toContain('No query-relevant passages');expect(unmatched.content[0].text).not.toContain('independent evidence');
});

it('does not attach invented source hashes or live provenance to unavailable batch results',async()=>{
 vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response('unavailable',{status:404}));
 const result=data(await client.callTool({name:'fetch_batch',arguments:{urls:[target],maxTier:1}}));
 expect(result.isError).toBe(true);expect(result.structuredContent.results[0]).toMatchObject({ok:false,completeness:'unavailable'});
 expect(result.structuredContent.results[0].sourceKind).toBeUndefined();expect(result.structuredContent.results[0].contentHash).toBeUndefined();expect(result.structuredContent.results[0].retrievedAt).toBeUndefined();
});
