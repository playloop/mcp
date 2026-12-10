/**
 * Tools: playtester-distribution surface.
 *
 *   - list_playtest_batches  → /api/v1/batches/{game}
 *   - get_playtest_batch     → /api/v1/batches/{game}/{batchId}
 *   - list_playtest_keys     → /api/v1/batches/{game}/{batchId}/keys
 *   - list_tester_invites    → /api/v1/batches/{game}/{batchId}/invites
 *   - reserve_playtest_key   → POST /api/v1/batches/{game}/{batchId}/invites
 *   - cancel_key_link        → POST /api/v1/batches/{game}/{batchId}/invites/{inviteId}/cancel
 *   - hand_out_keys          → POST /api/v1/batches/{game}/{batchId}/keys/hand-out
 *
 * Writes: `cancel_key_link` ends a link and returns its unclaimed keys to the
 * batch. `hand_out_keys` returns key codes for the user to send themselves
 * (admin or owner); those keys are recorded as claimed and never return.
 * `reserve_playtest_key` holds one key (or `keys` of them) for a named person and
 * returns their one-person redemption link. The agent asks who the key is
 * for (name and email) first; asking again for the same email returns the
 * same link; nothing is emailed and the key itself is never returned. Other
 * batch changes (minting a batch, importing or generating keys, revoking a
 * key) stay in the dashboard.
 *
 * Sensitive material is stripped server-side on every endpoint:
 *   - key cleartext + ciphertext + fingerprint never leave the server
 *   - per-invite redemption token never leaves the server
 *   - tester IP at redemption never leaves the server (country is the
 *     coarsest geo allowed; it's already shown in the dashboard's
 *     distinct-country sharing signal)
 */
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { PlayloopClient } from '../client.js'
import type {
  PlaytestBatchListResponse,
  PlaytestBatchDetailResponse,
  PlaytestKeysResponse,
  TesterInvitesResponse,
  PlaytestHandlesResponse,
} from '../types.js'
import {
  jsonContent,
  errorContent,
  READ_ONLY_TOOL_ANNOTATIONS,
  IDEMPOTENT_WRITE_TOOL_ANNOTATIONS,
  WRITE_TOOL_ANNOTATIONS,
} from './_shared.js'

export function registerPlaytestersTools(
  server: McpServer,
  client: PlayloopClient,
): void {
  server.registerTool(
    'list_playtest_batches',
    {
      title: 'List playtest batches',
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      description:
        'List every playtest batch for a game, name, distribution target (Steam / itch / Keymailer / etc.), fulfillment source, redemption mode (invite or public share link), identity mode, and rollup counts (key_count / redeemed_count / revoked_count, plus available_count: keys anyone can still get, and held_count: keys held for a named person\'s unclaimed link). For "how many keys are left?" use available_count, not key_count minus redeemed_count. Useful for answering "how is my Steam Next Fest distribution going?" Returns `{ game, batches: PlaytestBatch[] }`.',
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        sort: z
          .enum(['created_at', 'name', 'key_count', 'redeemed_count'])
          .optional()
          .describe('Sort field. Default created_at.'),
        order: z.enum(['asc', 'desc']).optional().describe('Default desc.'),
      },
    },
    async ({ game, ...query }) => {
      try {
        const data = await client.get<PlaytestBatchListResponse>(
          `/api/v1/batches/${encodeURIComponent(game)}`,
          query as Record<string, string | undefined>,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'get_playtest_batch',
    {
      title: 'Get playtest batch',
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      description:
        'Detail for one playtest batch. Same fields as `list_playtest_batches` plus the full `instructions` Markdown (the redemption-page copy the studio wrote, can be long). No key cleartext / ciphertext under any circumstances. Returns `{ game, batch: PlaytestBatch }`.',
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        batch_id: z.string().min(1).describe('Playtest batch id.'),
      },
    },
    async ({ game, batch_id }) => {
      try {
        const data = await client.get<PlaytestBatchDetailResponse>(
          `/api/v1/batches/${encodeURIComponent(game)}/${encodeURIComponent(batch_id)}`,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'list_playtest_keys',
    {
      title: 'List playtest keys',
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      description:
        "List keys in a batch with lifecycle + redemption metadata: status (`available` / `reserved` / `redeemed` / `revoked` / `expired`), when it was redeemed, by which email + handle, from which country (ISO-3166 alpha-2), with which user-agent, and the linked invite id if any. Use this to answer 'who redeemed what, when, and from where' without ever holding a cleartext key. Paginated, returns `{ batch, keys: PlaytestKey[], hasMore, total }`.",
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        batch_id: z.string().min(1).describe('Playtest batch id.'),
        sort: z.enum(['created_at', 'redeemed_at', 'status']).optional().describe('Sort field. Default created_at.'),
        order: z.enum(['asc', 'desc']).optional().describe('Default desc.'),
        limit: z.number().int().min(1).max(100).optional().describe('Default 20, max 100.'),
        offset: z.number().int().nonnegative().optional().describe('Default 0.'),
      },
    },
    async ({ game, batch_id, ...query }) => {
      try {
        const data = await client.get<PlaytestKeysResponse>(
          `/api/v1/batches/${encodeURIComponent(game)}/${encodeURIComponent(batch_id)}/keys`,
          query as Record<string, string | number | undefined>,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'list_tester_invites',
    {
      title: 'List tester invites',
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      description:
        "List every 1:1 invite in a batch, recipient email, optional personal note, and the send / opened / redeemed timestamps. `opened_at` is a best-effort email-tracking beacon and may be null even when the recipient did open (many email clients block beacons); `redeemed_at` is the definitive 'did they actually use the link' signal. The per-tester redemption token is NEVER returned. Each invite also has `expires_at` (when an unclaimed one-person link stops working, or null) and `status`: `waiting`, `claimed`, or `expired`, so you can answer 'whose links are still waiting, and whose expired?'. Returns `{ batch, invites: TesterInvite[] }`.",
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        batch_id: z.string().min(1).describe('Playtest batch id.'),
        sort: z
          .enum(['sent_at', 'redeemed_at'])
          .optional()
          .describe('Sort field. Default sent_at.'),
        order: z.enum(['asc', 'desc']).optional().describe('Default desc.'),
      },
    },
    async ({ game, batch_id, ...query }) => {
      try {
        const data = await client.get<TesterInvitesResponse>(
          `/api/v1/batches/${encodeURIComponent(game)}/${encodeURIComponent(batch_id)}/invites`,
          query as Record<string, string | undefined>,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'reserve_playtest_key',
    {
      title: 'Reserve a playtest key for a person',
      annotations: IDEMPOTENT_WRITE_TOOL_ANNOTATIONS,
      description:
        "Hold one key (or, with `keys`, several) from a playtest batch for a named person and return their one-person redemption link (`redeem_url`). Ask the user who the key is for (their name and email, and optionally their outlet or channel) before calling; never invent a recipient. The key is held for that person only: when they open the link and claim, they get exactly that key, and the batch records who claimed it and when. Asking again for the same email while their link is unclaimed returns the same link (`reused: true`) instead of holding a second key. Pass `keys` (1 to 25, default 1) when one person needs several, such as an outlet asking for keys for its team: one link holds them all, the recipient claims only as many as they need and can come back for more, and any still unclaimed when the link expires go back to the batch. Nothing is emailed: give the link to the user to send. The link only works for 14 days; after that it expires and the key goes back to the batch (a claimed key is never taken back). When you hand over the link, tell the user it expires in 14 days and give them `email_line`, the exact sentence they must put in their message to the recipient. The raw key is never returned. Requires a member, admin, or owner role. 409 `no_keys_left` when the batch has fewer free keys than asked for (nothing is held then). 409 `open_link_exists` when that email already has an open link holding a different number of keys (the response carries that link). Returns `{ invite: { id, email, for, keys, redeem_url, created_at, expires_at }, reused, link_days, email_line, batch: { id, name, keys_available } }`, where `for` records who the link was made for. To see whose links are still waiting, claimed, or expired, use list_tester_invites.",
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        batch_id: z.string().min(1).describe('Playtest batch id (see list_playtest_batches).'),
        name: z.string().min(1).max(120).describe("Who the key is for: the person's name."),
        email: z.string().min(3).max(254).describe("That person's email address. The key is tied to it."),
        outlet: z
          .string()
          .max(120)
          .optional()
          .describe('Optional: their outlet, channel, or why they get a key (e.g. "PC Gamer", "YouTube").'),
        keys: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe('Optional: how many keys this one link holds (default 1, at most 25). The recipient claims only what they need; unclaimed keys go back to the batch when the link expires.'),
      },
    },
    async (args: Record<string, unknown>) => {
      const { game, batch_id, ...body } = args as {
        game: string
        batch_id: string
      } & Record<string, unknown>
      try {
        const data = await client.post<Record<string, unknown>>(
          `/api/v1/batches/${encodeURIComponent(game)}/${encodeURIComponent(batch_id)}/invites`,
          body,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'cancel_key_link',
    {
      title: 'Cancel a key link',
      annotations: IDEMPOTENT_WRITE_TOOL_ANNOTATIONS,
      description:
        "Cancel one redemption link made by reserve_playtest_key. The link stops working at once, and every key it still holds goes back to the batch for other people (those keys were never shown to anyone, so they are safe to give out again). Keys already claimed through the link stay claimed; a claimed key is never taken back. Use it when someone will not use their link, or before handing their keys out directly with hand_out_keys. Get `invite_id` from list_tester_invites (the `id` field). Cancelling twice changes nothing more. Afterwards list_tester_invites shows the link as `expired`. Requires a member, admin, or owner role. 404 when the link is not in that batch. Returns `{ invite_id, keys_returned, keys_claimed, batch: { id, name, keys_available } }`.",
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        batch_id: z.string().min(1).describe('Playtest batch id (see list_playtest_batches).'),
        invite_id: z.string().min(1).describe('The link to cancel: the invite `id` from list_tester_invites.'),
      },
    },
    async (args: Record<string, unknown>) => {
      const { game, batch_id, invite_id } = args as { game: string; batch_id: string; invite_id: string }
      try {
        const data = await client.post<Record<string, unknown>>(
          `/api/v1/batches/${encodeURIComponent(game)}/${encodeURIComponent(batch_id)}/invites/${encodeURIComponent(invite_id)}/cancel`,
          {},
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'hand_out_keys',
    {
      title: 'Hand out key codes to send yourself',
      annotations: WRITE_TOOL_ANNOTATIONS,
      description:
        `Take keys straight out of a playtest batch and return their codes, for the user to send by hand (for example in their own email to a press outlet). Ask the user who the keys are for (name and email, and optionally the outlet) and how many before calling; never invent a recipient. The codes are returned ONCE, in this response: give them to the user and tell them to keep them safe, because Playloop will not show them again. Each key is recorded as claimed by that recipient the moment it is handed out, so it never goes back to the batch, and list_tester_invites shows who it went to ("Handed out to <name> (<outlet>)"). Playloop cannot see whether a key was later activated on the store; the user checks that with the store's own key lookup. Prefer reserve_playtest_key when the recipient can use a link: a link keeps the codes hidden until claimed and returns unused keys to the batch. Every call hands out new keys; it is not idempotent. Requires an admin or owner role. 409 \`no_keys_left\` when fewer than \`count\` keys are free (nothing is handed out then). Returns \`{ handed_out: { invite_id, email, for, codes, created_at }, batch: { id, name, keys_available } }\`.`,
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        batch_id: z.string().min(1).describe('Playtest batch id (see list_playtest_batches).'),
        name: z.string().min(1).max(120).describe('Who the keys are for: the person\'s name.'),
        email: z.string().min(3).max(254).describe('That person\'s email address, recorded as who claimed the keys.'),
        outlet: z
          .string()
          .max(120)
          .optional()
          .describe('Optional: their outlet or channel (e.g. "PC Gamer").'),
        count: z
          .number()
          .int()
          .min(1)
          .max(25)
          .describe('How many keys to hand out (1 to 25).'),
      },
    },
    async (args: Record<string, unknown>) => {
      const { game, batch_id, ...body } = args as {
        game: string
        batch_id: string
      } & Record<string, unknown>
      try {
        const data = await client.post<Record<string, unknown>>(
          `/api/v1/batches/${encodeURIComponent(game)}/${encodeURIComponent(batch_id)}/keys/hand-out`,
          body,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )

  server.registerTool(
    'list_playtest_handles',
    {
      title: 'List playtest handles',
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      description:
        "List SDK-linked tester handles for a game with rollup metrics: session_count, total_play_time_ms, last_seen_at, distinct_countries (a wide spread can indicate a shared key). Defaults to last_seen_at desc, recently-active testers first; sort by session_count or total_play_time_ms to find your most-engaged testers. The one-shot claim token is NEVER returned. Paginated, returns `{ game, handles: PlaytestHandle[], hasMore, total }`.",
      inputSchema: {
        game: z.string().min(1).describe('Game id, slug, or exact name.'),
        sort: z
          .enum(['last_seen_at', 'session_count', 'total_play_time_ms', 'created_at'])
          .optional()
          .describe('Sort field. Default last_seen_at.'),
        order: z.enum(['asc', 'desc']).optional().describe('Default desc.'),
        limit: z.number().int().min(1).max(100).optional().describe('Default 20, max 100.'),
        offset: z.number().int().nonnegative().optional().describe('Default 0.'),
      },
    },
    async ({ game, ...query }) => {
      try {
        const data = await client.get<PlaytestHandlesResponse>(
          `/api/v1/handles/${encodeURIComponent(game)}`,
          query as Record<string, string | number | undefined>,
        )
        return jsonContent(data)
      } catch (err) {
        return errorContent(err)
      }
    },
  )
}
