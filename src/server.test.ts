/**
 * Most of these assert the boring guarantees, because those are the ones an
 * agent will find the hard way: the key is not in a URL, an unavailable
 * resource is not an error, and nothing here can write.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { APIS, SourcevineClient, SourcevineError, toolName } from './client.js';
import { buildServer } from './server.js';
import { WATCH_TOOL_NAMES, idempotencyKey } from './watches.js';

type Captured = { url: string; init: RequestInit };

function stubFetch(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  const calls: Captured[] = [];
  const impl = (async (url: string | URL, requestInit: RequestInit) => {
    calls.push({ url: String(url), init: requestInit });
    return new Response(JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const PROFILE = APIS.find((a) => a.slug === 'tiktok-profile')!;
const POSTS = APIS.find((a) => a.slug === 'tiktok-posts')!;

// ── the catalog is the tool list ────────────────────────────────────────────

test('every catalog API becomes a tool', async () => {
  const { impl } = stubFetch({ success: true, available: true, data: {} });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const { tools } = await client.listTools();
  assert.equal(tools.length, APIS.length + WATCH_TOOL_NAMES.length);
  assert.ok(tools.find((t) => t.name === 'youtube_transcript'));
  await client.close();
});

test('tool names are protocol-legal', () => {
  for (const api of APIS) {
    assert.match(toolName(api), /^[a-z0-9_]+$/, `${api.slug} produced an illegal name`);
  }
});

test('every tool is annotated read-only', async () => {
  const { impl } = stubFetch({ success: true, available: true, data: {} });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const { tools } = await client.listTools();
  for (const tool of tools) {
    if (tool.name === 'watch_buy') continue;        // the one tool that spends, annotated as such
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} is not marked read-only`);
  }
  await client.close();
});

test('the description states the cost', async () => {
  const { impl } = stubFetch({ success: true, available: true, data: {} });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const tool = (await client.listTools()).tools.find((t) => t.name === 'youtube_transcript')!;
  assert.match(tool.description!, /2 credits a call/);
  await client.close();
});

// ── the key never travels in a URL ──────────────────────────────────────────

test('the key is sent as a header, never a query parameter', async () => {
  const { impl, calls } = stubFetch({ success: true, available: true, data: {} });
  await new SourcevineClient('sv_live_secret', 'https://x', impl).call(PROFILE, {
    url: 'https://www.tiktok.com/@a',
  });
  assert.ok(!calls[0].url.includes('sv_live_secret'), 'the key leaked into the URL');
  assert.ok(!calls[0].url.includes('access_key'));
  assert.equal(
    (calls[0].init.headers as Record<string, string>).Authorization,
    'Bearer sv_live_secret',
  );
});

// ── no cache control ────────────────────────────────────────────────────────

test('a call never sends a cache parameter', async () => {
  const { impl, calls } = stubFetch({ success: true, available: true, data: {} });
  await new SourcevineClient('k', 'https://x', impl).call(PROFILE, { url: 'u' });
  assert.ok(!calls[0].url.includes('cache='));
});

test('list APIs pass a cursor through', async () => {
  const { impl, calls } = stubFetch({ success: true, available: true, data: { items: [] } });
  await new SourcevineClient('k', 'https://x', impl).call(POSTS, { url: 'u', cursor: 'abc' });
  assert.ok(calls[0].url.includes('cursor=abc'));
});

// ── unavailable is an answer, not a failure ─────────────────────────────────

test('a deleted resource is a normal result, not an error', async () => {
  const { impl } = stubFetch({
    success: true,
    available: false,
    data: null,
    availability: { status: 'not_found', reason: null },
  }, { headers: { 'X-Credits-Charged': '1' } });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const res: any = await client.callTool({
    name: 'tiktok_profile',
    arguments: { url: 'https://www.tiktok.com/@gone' },
  });
  assert.notEqual(res.isError, true, 'an agent told "error" here retries a deleted post forever');
  const payload = JSON.parse(res.content[0].text);
  assert.equal(payload.available, false);
  // Not found is charged like any lookup (2026-09-29); report the header, never a hardcoded 0.
  assert.equal(payload.creditsCharged, 1);
  await client.close();
});

test('an auth failure is surfaced as a tool error', async () => {
  const { impl } = stubFetch(
    { success: false, error: { code: 'unauthenticated', message: 'Invalid or revoked API key.' } },
    { status: 401 },
  );
  const server = buildServer(new SourcevineClient('bad', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const res: any = await client.callTool({
    name: 'tiktok_profile',
    arguments: { url: 'https://www.tiktok.com/@a' },
  });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /unauthenticated/);
  await client.close();
});

// ── spend is visible ────────────────────────────────────────────────────────

test('credits charged are reported back to the caller', async () => {
  const { impl } = stubFetch(
    { success: true, available: true, data: { username: 'a' } },
    { headers: { 'X-Credits-Charged': '2' } },
  );
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const res: any = await client.callTool({
    name: 'tiktok_profile',
    arguments: { url: 'https://www.tiktok.com/@a' },
  });
  assert.equal(JSON.parse(res.content[0].text).creditsCharged, 2);
  await client.close();
});

test('an unreachable host says so rather than throwing a bare TypeError', async () => {
  const impl = (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => new SourcevineClient('k', 'https://x', impl).call(PROFILE, { url: 'u' }),
    (e: unknown) => e instanceof SourcevineError && e.code === 'unreachable',
  );
});

test('every comments API offers a cursor, because it returns nextCursor', async () => {
  const { impl } = stubFetch({ success: true, available: true, data: {} });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const { tools } = await client.listTools();
  const comments = tools.filter((t) => t.name.endsWith('_comments'));
  assert.ok(comments.length >= 4);
  for (const t of comments) {
    assert.ok('cursor' in (t.inputSchema.properties ?? {}), `${t.name} cannot page`);
  }
  await client.close();
});

test('an upstream failure passes its availability status on, not a bare HTTP code', async () => {
  const { impl } = stubFetch(
    { success: true, available: false, data: null,
      availability: { status: 'upstream_unavailable', reason: 'provider timed out' } },
    { status: 503 },
  );
  await assert.rejects(
    new SourcevineClient('k', 'https://x', impl).call(PROFILE, { url: 'https://www.tiktok.com/@a' }),
    (e: SourcevineError) => e.code === 'upstream_unavailable' && e.message === 'provider timed out',
  );
});

test('the server announces the package version', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const { impl } = stubFetch({ success: true, available: true, data: {} });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  assert.equal(client.getServerVersion()?.version, pkg.version);
  await client.close();
});


// ── watches ─────────────────────────────────────────────────────────────────

test('watch_buy sends the quoted total and a stable idempotency key', async () => {
  const { impl, calls } = stubFetch({ watches: [{ id: 1 }], credits_charged: 24 }, { status: 201 });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const args = { type: 'profile', urls: ['https://www.tiktok.com/@u'], interval: '24h', days: 30, accept_credits: 24 };
  await client.callTool({ name: 'watch_buy', arguments: args });
  await client.callTool({ name: 'watch_buy', arguments: args });
  const tool = (await client.listTools()).tools.find((t) => t.name === 'watch_buy')!;
  assert.equal(tool.annotations?.readOnlyHint, false);
  assert.equal(calls[0].url, 'https://x/v1/watches');
  const h0 = calls[0].init.headers as Record<string, string>;
  const h1 = calls[1].init.headers as Record<string, string>;
  assert.equal(h0['Idempotency-Key'], h1['Idempotency-Key']);         // a retried call replays
  assert.equal(JSON.parse(String(calls[0].init.body)).accept_credits, 24);
  assert.ok(!calls[0].url.includes('k'), 'key in URL');
  await client.close();
});

test('the idempotency key changes with the day and the arguments', () => {
  const a = idempotencyKey({ x: 1 }, new Date('2026-12-08T10:00:00Z'));
  assert.equal(a, idempotencyKey({ x: 1 }, new Date('2026-12-08T23:00:00Z')));
  assert.notEqual(a, idempotencyKey({ x: 1 }, new Date('2026-12-09T00:00:00Z')));
  assert.notEqual(a, idempotencyKey({ x: 2 }, new Date('2026-12-08T10:00:00Z')));
});


test('a new request_id buys again; a post watch longer than 30 days is refused locally', async () => {
  const { impl, calls } = stubFetch({ watches: [{ id: 1 }], replayed: false }, { status: 201 });
  const server = buildServer(new SourcevineClient('k', 'https://x', impl));
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);

  const args = { type: 'profile', urls: ['https://www.tiktok.com/@u'], accept_credits: 24 };
  await client.callTool({ name: 'watch_buy', arguments: args });
  await client.callTool({ name: 'watch_buy', arguments: { ...args, request_id: 'again' } });
  const k0 = (calls[0].init.headers as Record<string, string>)['Idempotency-Key'];
  const k1 = (calls[1].init.headers as Record<string, string>)['Idempotency-Key'];
  assert.notEqual(k0, k1);
  assert.equal(JSON.parse(String(calls[1].init.body)).request_id, undefined);   // never sent to the API

  const long = await client.callTool({ name: 'watch_quote', arguments: { type: 'post', urls: ['https://x/p'], days: 60 } });
  assert.equal(long.isError, true);
  assert.equal(calls.length, 2);
  await client.close();
});


test('an explicit request_id keeps its key across midnight UTC', () => {
  const args = { type: 'post', urls: ['https://x/p'], accept_credits: 3, request_id: 'order-7' };
  assert.equal(idempotencyKey(args, new Date('2026-12-08T23:59:59Z')), idempotencyKey(args, new Date('2026-12-09T00:00:01Z')));
});

test('a tagged client says it is the MCP package on every request', async () => {
  const seen: Record<string, string>[] = [];
  const impl = (async (_url: string, init: RequestInit) => {
    seen.push(init.headers as Record<string, string>);
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  }) as unknown as typeof fetch;
  const client = new SourcevineClient('k', 'https://x', impl, 'mcp/0.2.5');
  await client.call(PROFILE, { url: 'u' });
  await client.request('GET', '/v1/watches');
  for (const h of seen) {
    assert.equal(h['X-Sourcevine-Client'], 'mcp/0.2.5');
    assert.equal(h['User-Agent'], 'sourcevine-mcp/0.2.5');
  }
});
