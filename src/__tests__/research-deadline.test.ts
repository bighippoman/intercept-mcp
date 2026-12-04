import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../server.js";
import { __resetAuthForTests } from "../auth.js";

const fast = "https://fast.example.org/evidence";
const slow = "https://slow.example.org/evidence";
const markdown = "# Research evidence\n\n" + Array.from({length:8},(_,i) => `## Experiment ${i+1}\n\nEvidence from this experiment compares research methods, observed outcomes and source quality. Independent evidence supports careful interpretation of the measured result.\n\n`).join("");
const sources = (urls: string[]) => Response.json({results:urls.map(url => ({title:"Research evidence",url,content:"Research methods"}))});
const resultData = (value: unknown) => value as {isError?:boolean;structuredContent:any;content:Array<{type:string;text:string}>};
let client: Client, server: ReturnType<typeof createServer>;

beforeEach(async () => {
  for (const key of ["BRAVE_API_KEY","GITHUB_TOKEN","INTERCEPT_AUTH","CF_API_TOKEN","CF_ACCOUNT_ID","FLARESOLVERR_URL","WEB_UNLOCKER_URL","INTERCEPT_PROXIES"]) vi.stubEnv(key,"");
  vi.stubEnv("INTERCEPT_SHARED_CACHE","false");
  vi.stubEnv("SEARXNG_URL","https://search.example.org");
  vi.stubEnv("USE_STEALTH_FETCH","false");
  __resetAuthForTests();
  server = createServer();
  client = new Client({name:"research-deadline-test",version:"1"});
  const [ct,st] = InMemoryTransport.createLinkedPair();
  await server.connect(st); await client.connect(ct);
});

afterEach(async () => {
  await client.close(); await server.close();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); __resetAuthForTests();
});

function stall(signal: AbortSignal | null | undefined, onAbort: () => void): Promise<Response> {
  return new Promise((_,reject) => {
    const abort = () => { onAbort(); reject(signal?.reason ?? new Error("aborted")); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort",abort,{once:true});
  });
}

it("preserves completed passages at the shared deadline and identifies unfinished sources", async () => {
  let aborted = 0, calls = 0;
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    calls++;
    const host = new URL(String(input)).hostname;
    if (host === "search.example.org") return sources([slow,fast]);
    if (host === "fast.example.org") return new Response(markdown,{headers:{"Content-Type":"text/markdown"}});
    return stall(init?.signal,() => aborted++);
  });
  const progress: Array<{progress:number;total?:number;message?:string}> = [];
  const result = resultData(await client.callTool({name:"research",arguments:{query:"research evidence",count:2,timeoutMs:500,maxLength:350,passagesOnly:true,maxProviderAttempts:2}},undefined,{onprogress:value => progress.push(value)}));
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject({status:"partial",stopReason:"deadline",searchStatus:"ok"});
  expect(result.structuredContent.results.map((item: any) => item.url)).toEqual([slow,fast]);
  const [unfinished,completed] = result.structuredContent.results;
  expect(completed).toMatchObject({url:fast,status:"ok",fetched:true,completeness:"partial"});
  expect(completed.canonicalUrl).toBe(fast);
  expect(completed.contentHash).toBe(createHash("sha256").update(markdown.trim()).digest("hex"));
  expect(completed.passages.length).toBeGreaterThan(0);
  expect(completed.returnedLength).toBeLessThanOrEqual(350);
  for (const passage of completed.passages) expect(markdown.trim().slice(passage.startIndex,passage.endIndex)).toBe(passage.text);
  expect(result.content[0].text).toContain(completed.passages[0].text);
  expect(unfinished).toMatchObject({url:slow,status:"timed_out",fetched:false,completeness:"unavailable",contentLength:0,returnedLength:0,passages:[]});
  expect(unfinished.contentHash).toBeUndefined();
  expect(unfinished.retrievedAt).toBeUndefined();
  expect(unfinished.error).toContain("deadline");
  expect(aborted).toBeGreaterThan(0);
  expect(progress.some(value => value.message?.includes("1 retrieved"))).toBe(true);
  expect(progress.at(-1)).toMatchObject({progress:3,total:4});
  expect(progress.at(-1)?.message).toContain("deadline reached");
  expect(progress.every((value,index) => index === 0 || value.progress > progress[index-1].progress)).toBe(true);
  const requestsAtDeadline = calls, progressAtDeadline = progress.length;
  await new Promise(resolve => setTimeout(resolve,30));
  expect(calls).toBe(requestsAtDeadline);
  expect(progress).toHaveLength(progressAtDeadline);
});

it("reports total retrieval failure and keeps one provider budget shared across sources", async () => {
  const requests: string[] = [];
  vi.spyOn(globalThis,"fetch").mockImplementation(async input => {
    const url = String(input);
    if (new URL(url).hostname === "search.example.org") return sources([fast,slow]);
    requests.push(url);
    return new Response("Missing",{status:404});
  });
  const result = resultData(await client.callTool({name:"research",arguments:{query:"research evidence",count:2,maxProviderAttempts:1}}));
  expect(result.isError).toBe(true);
  expect(result.structuredContent.status).toBe("failed");
  expect(result.structuredContent.stopReason).toBeUndefined();
  expect(result.structuredContent.results).toHaveLength(2);
  for (const item of result.structuredContent.results) expect(item).toMatchObject({status:"failed",fetched:false,completeness:"unavailable",returnedLength:0});
  // One native-Markdown strategy can probe the page and its .md variant. The
  // second source cannot start a separate strategy after the shared cap is spent.
  expect(requests).toHaveLength(2);
  expect(requests.every(url => new URL(url).hostname === "fast.example.org")).toBe(true);
});

it("does not impose the default 25-second fetch deadline on a longer research request", async () => {
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timers = vi.spyOn(AbortSignal,"timeout").mockImplementation(ms => originalTimeout(ms === 25_000 ? 1 : ms));
  vi.spyOn(globalThis,"fetch").mockImplementation(async input => {
    if (new URL(String(input)).hostname === "search.example.org") return sources([fast]);
    await new Promise(resolve => setTimeout(resolve,20));
    return new Response(markdown,{headers:{"Content-Type":"text/markdown"}});
  });
  const result = resultData(await client.callTool({name:"research",arguments:{query:"research evidence",count:1,timeoutMs:120_000}}));
  expect(result.structuredContent).toMatchObject({status:"ok",results:[{status:"ok",fetched:true}]});
  expect(timers.mock.calls.some(([ms]) => ms === 25_000)).toBe(false);
  expect(timers.mock.calls.filter(([ms]) => ms === 120_000)).toHaveLength(2);
});

it("reports a search deadline as failure rather than an empty query result", async () => {
  let aborted = 0;
  const fetch = vi.spyOn(globalThis,"fetch").mockImplementation(async (_input,init) => stall(init?.signal,() => aborted++));
  const result = resultData(await client.callTool({name:"research",arguments:{query:"research evidence",timeoutMs:500}}));
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({status:"failed",stopReason:"deadline",results:[]});
  expect(result.structuredContent.searchStatus).not.toBe("no_results");
  expect(aborted).toBeGreaterThan(0);
  await new Promise(resolve => setTimeout(resolve,30));
  expect(fetch).toHaveBeenCalledOnce();
});

it("returns unavailable structured sources when the deadline leaves no completed evidence", async () => {
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => new URL(String(input)).hostname === "search.example.org" ? sources([slow]) : stall(init?.signal,() => {}));
  const result = resultData(await client.callTool({name:"research",arguments:{query:"research evidence",count:1,timeoutMs:500}}));
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({status:"failed",stopReason:"deadline",results:[{status:"timed_out",fetched:false,completeness:"unavailable",returnedLength:0}]});
});

it("stops unfinished work on caller cancellation without reporting it as an ordinary deadline", async () => {
  let aborted = 0;
  const requests: string[] = [];
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    const url = String(input), host = new URL(url).hostname;
    requests.push(url);
    if (host === "search.example.org") return sources([fast,slow]);
    if (host === "fast.example.org") return new Response(markdown,{headers:{"Content-Type":"text/markdown"}});
    return stall(init?.signal,() => aborted++);
  });
  const controller = new AbortController();
  const progress: Array<{message?:string}> = [];
  const pending = client.callTool({name:"research",arguments:{query:"research evidence",count:2,timeoutMs:120_000}},undefined,{signal:controller.signal,onprogress:value => {
    progress.push(value);
    if (value.message?.includes("1 retrieved")) controller.abort(new Error("User cancelled research"));
  }});
  await expect(pending).rejects.toThrow("User cancelled research");
  await vi.waitFor(() => expect(aborted).toBeGreaterThan(0));
  const callsAfterCancellation = requests.length, progressAfterCancellation = progress.length;
  await new Promise(resolve => setTimeout(resolve,30));
  expect(requests).toHaveLength(callsAfterCancellation);
  expect(progress).toHaveLength(progressAfterCancellation);
  expect(progress.some(value => value.message?.includes("deadline"))).toBe(false);
});

it("keeps a shared source request alive for another research caller after the first cancels", async () => {
  const release: Array<() => void> = [];
  let searchCalls = 0, originCalls = 0;
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    if (new URL(String(input)).hostname === "search.example.org") { searchCalls++; return sources([fast]); }
    originCalls++;
    await new Promise<void>((resolve,reject) => {
      const abort = () => reject(init?.signal?.reason);
      init?.signal?.addEventListener("abort",abort,{once:true});
      release.push(() => { init?.signal?.removeEventListener("abort",abort); resolve(); });
    });
    return new Response(markdown,{headers:{"Content-Type":"text/markdown"}});
  });
  const controller = new AbortController();
  const args = {query:"research evidence",count:1,timeoutMs:5000};
  const first = client.callTool({name:"research",arguments:args},undefined,{signal:controller.signal});
  await vi.waitFor(() => expect(originCalls).toBe(2));
  const second = client.callTool({name:"research",arguments:args});
  await vi.waitFor(() => expect(searchCalls).toBe(2));
  await new Promise(setImmediate);
  controller.abort(new Error("Cancel first caller only"));
  await expect(first).rejects.toThrow("Cancel first caller only");
  await new Promise(setImmediate);
  release.forEach(resolve => resolve());
  const remaining = resultData(await second);
  expect(remaining.structuredContent).toMatchObject({status:"ok",results:[{url:fast,fetched:true,status:"ok"}]});
  expect(originCalls).toBe(2);
});
