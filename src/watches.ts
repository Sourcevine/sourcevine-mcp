/**
 * Watch tools: scheduled checks of a profile or a post (sourcevine.io/docs/watches/).
 * Separate from the catalog tools because a watch is bought, not called: the
 * buy tool spends credits up front, so it takes the total the quote returned
 * and never picks a price on its own.
 */
import { createHash } from 'node:crypto';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { SourcevineClient, SourcevineError } from './client.js';

export const WATCH_TOOL_NAMES = ['watch_quote', 'watch_buy', 'list_watches', 'watch_events'] as const;

const kind = z.enum(['profile', 'post', 'stats']).describe('profile: new posts from an account. post: one post\'s numbers over time. stats: one account\'s numbers (followers, following, posts, likes) over time.');
const urls = z.array(z.string()).min(1).max(500).describe('Public profile or post links, up to 500.');
const interval = z.enum(['24h', '6h', '1h']).optional().describe('Refresh. Default 24h. Some platforms refuse faster refresh; the quote says which.');
const days = z.number().int().min(1).max(90).optional().describe('How long the watch runs, in days. Profile and stats: default 30, at most 90. Posts: default 7, at most 30.');
const MAX_DAYS: Record<string, number> = { profile: 90, post: 30, stats: 90 };

function tooLong(args: Record<string, unknown>) {
  const max = MAX_DAYS[String(args.type)];
  return typeof args.days === 'number' && max !== undefined && args.days > max
    ? failure(new SourcevineError(`A ${args.type} watch runs at most ${max} days.`, 'bad_request'))
    : null;
}

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function failure(error: unknown) {
  const message = error instanceof SourcevineError ? `${error.code}: ${error.message}` : (error as Error).message;
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

/** Same arguments on the same UTC day = the same purchase, so a retried tool
 *  call replays it instead of buying twice. */
export function idempotencyKey(args: Record<string, unknown>, now: Date = new Date()): string {
  // An explicit request_id names the order on its own, whatever the date: a
  // retry across midnight UTC must find the same purchase (implementation review).
  // Without one, the same arguments on the same UTC day are one order.
  const scope = typeof args.request_id === 'string' && args.request_id ? 'rid' : now.toISOString().slice(0, 10);
  return 'mcp-' + createHash('sha256').update(JSON.stringify([scope, args])).digest('hex').slice(0, 40);
}
// `request_id` is part of the hashed arguments, so a deliberate second
// purchase of the same watch on the same day passes a new one and buys again,
// while a retried call (same arguments, same request_id) replays.

export function registerWatchTools(server: McpServer, client: SourcevineClient): void {
  server.registerTool('watch_quote', {
    title: 'Quote a watch',
    description: 'Price a watch before buying it: credits per target per day, the total, and any links that cannot be watched. Free; reads nothing.',
    inputSchema: { type: kind, urls, interval, days },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (args: Record<string, unknown>) => {
    const refused = tooLong(args);
    if (refused) return refused;
    try {
      return text(await client.request('POST', '/v1/watches/quote', args));
    } catch (error) {
      return failure(error);
    }
  });

  server.registerTool('watch_buy', {
    title: 'Buy a watch',
    description: 'Buy the quoted watch. Spends accept_credits up front (checks we fail are refunded). Pass the total_credits from watch_quote; a changed price is refused, not charged. Ask the user before calling this. If the result says "replayed": true, this exact purchase was already made today and nothing new was bought; to buy it again on purpose, pass a new request_id.',
    inputSchema: { type: kind, urls, interval, days,
                   accept_credits: z.number().int().min(1).describe('total_credits from watch_quote.'),
                   send_to: z.enum(['email', 'digest', 'feed']).optional().describe('Where alerts go: email per alert, a daily digest, or the pull feed only (default). Or use channel_id.'),
                   channel_id: z.string().regex(/^chn_[a-z0-9]+$/).optional().describe('A Slack, Discord or webhook channel (chn_ id) to send alerts to.'),
                   webhook: z.boolean().optional().describe('Send to the project\'s only channel. With several channels, use channel_id.'),
                   target: z.object({ metric: z.enum(['views', 'likes', 'comments', 'shares', 'saves']),
                                      value: z.number().int().min(0) }).optional()
                     .describe('Post watches only: send post.target_reached once when this number is reached.'),
                   request_id: z.string().max(64).optional()
                     .describe('Any new value buys again when the same watch was already bought today.') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args: Record<string, unknown>) => {
    const refused = tooLong(args);
    if (refused) return refused;
    const { request_id: _requestId, ...body } = args;
    try {
      return text(await client.request('POST', '/v1/watches', body, idempotencyKey(args)));
    } catch (error) {
      return failure(error);
    }
  });

  server.registerTool('list_watches', {
    title: 'List watches',
    description: 'Your watches with their state, 100 at a time, newest first. Pass next_before from the previous call to see older ones. Free.',
    inputSchema: { state: z.enum(['active', 'paused', 'ended']).optional(),
                   before: z.string().regex(/^wch_[a-z0-9]+$/).optional().describe('next_before from the previous page (a wch_ id).') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (args: Record<string, unknown>) => {
    try {
      const params = new URLSearchParams();
      if (args.state) params.set('state', String(args.state));
      if (args.before) params.set('before', String(args.before));
      const query = params.size ? `?${params}` : '';
      return text(await client.request('GET', `/v1/watches${query}`));
    } catch (error) {
      return failure(error);
    }
  });

  server.registerTool('watch_events', {
    title: 'Watch events',
    description: 'What your watches found, in order: post.new, post.reading, post.target_reached, *.unavailable. Pass next_after from the previous call to continue. Free.',
    inputSchema: { after: z.number().int().min(0).optional().describe('The last seq you processed (0 for the start).') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (args: Record<string, unknown>) => {
    try {
      return text(await client.request('GET', `/v1/watches/events?after=${Number(args.after ?? 0)}`));
    } catch (error) {
      return failure(error);
    }
  });
}
