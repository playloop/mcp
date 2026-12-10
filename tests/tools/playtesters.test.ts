import { describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerPlaytestersTools } from '../../src/tools/playtesters.js'
import { fakeClient } from '../_helpers.js'
import { PlayloopApiError } from '../../src/client.js'

interface ToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

function tools(routes: Record<string, unknown> | ((path: string, query?: unknown) => unknown)) {
  const server = new McpServer({ name: 'test', version: '0.0.0' })
  registerPlaytestersTools(server, fakeClient(routes))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (server as unknown as { _registeredTools: Record<string, any> })._registeredTools
}

function fail(status: number, body: { error: string } & Record<string, unknown> = { error: 'nope' }) {
  return () => {
    throw new PlayloopApiError(status, body)
  }
}

async function run(tool: { handler: (a: unknown, b: unknown) => Promise<unknown> }, args: unknown) {
  return (await tool.handler(args, {})) as ToolResult
}

describe('playtester distribution tools', () => {
  it('all eight register', () => {
    const t = tools({})
    for (const name of [
      'list_playtest_batches',
      'get_playtest_batch',
      'list_playtest_keys',
      'list_tester_invites',
      'reserve_playtest_key',
      'cancel_key_link',
      'hand_out_keys',
      'list_playtest_handles',
    ]) {
      expect(t[name], name).toBeDefined()
    }
  })

  it('list_playtest_batches: happy path + game encoding + 404', async () => {
    const spy = vi.fn(() => ({ game: 'g', batches: [{ id: 'b_1' }] }))
    const out = await run(tools(spy as never)['list_playtest_batches'], {
      game: 'foo bar',
      sort: 'name',
      order: 'asc',
    })
    expect(out.isError).toBeFalsy()
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/foo%20bar', { sort: 'name', order: 'asc' })
    expect(JSON.parse(out.content[0]!.text).batches).toHaveLength(1)

    const err = await run(tools(fail(404))['list_playtest_batches'], { game: 'ghost' })
    expect(err.isError).toBe(true)
    expect(JSON.parse(err.content[0]!.text).status).toBe(404)
  })

  it('get_playtest_batch: encodes both path params + happy path', async () => {
    const spy = vi.fn(() => ({ game: 'g', batch: { id: 'b 1' } }))
    await run(tools(spy as never)['get_playtest_batch'], { game: 'g', batch_id: 'b 1' })
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/g/b%201', undefined)
  })

  it('list_playtest_keys: hits the keys sub-path + surfaces 403', async () => {
    const spy = vi.fn((_p: string, _q?: unknown) => ({ keys: [] }))
    await run(tools(spy as never)['list_playtest_keys'], { game: 'g', batch_id: 'b1' })
    expect(spy.mock.calls[0]![0]).toBe('/api/v1/batches/g/b1/keys')

    const err = await run(
      tools(fail(403, { error: 'management key required', requiredScope: 'management' }))['list_playtest_keys'],
      { game: 'g', batch_id: 'b1' },
    )
    expect(err.isError).toBe(true)
    expect(JSON.parse(err.content[0]!.text).requiredScope).toBe('management')
  })

  it('list_tester_invites: hits the invites sub-path + passes sort through', async () => {
    const spy = vi.fn(() => ({ invites: [] }))
    await run(tools(spy as never)['list_tester_invites'], {
      game: 'g',
      batch_id: 'b1',
      sort: 'redeemed_at',
    })
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/g/b1/invites', { sort: 'redeemed_at' })
  })

  it('reserve_playtest_key: POSTs who the key is for to the invites path, game and batch encoded', async () => {
    const spy = vi.fn(() => ({ invite: { redeem_url: 'https://playloop.gg/redeem/pl_inv_x' }, reused: false }))
    const out = await run(tools(spy as never)['reserve_playtest_key'], {
      game: 'pp',
      batch_id: 'b 1',
      name: 'Jane Doe',
      email: 'jane@outlet.com',
      outlet: 'PC Gamer',
    })
    expect(out.isError).toBeFalsy()
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/pp/b%201/invites', {
      name: 'Jane Doe',
      email: 'jane@outlet.com',
      outlet: 'PC Gamer',
    })
    expect(JSON.parse(out.content[0]!.text).invite.redeem_url).toContain('/redeem/')

    const err = await run(tools(fail(409, { error: 'no_keys_left' }))['reserve_playtest_key'], {
      game: 'pp',
      batch_id: 'b1',
      name: 'A',
      email: 'a@x.com',
    })
    expect(err.isError).toBe(true)
    expect(JSON.parse(err.content[0]!.text).status).toBe(409)
  })

  it('reserve_playtest_key: passes a key count through for one link holding several keys', async () => {
    const spy = vi.fn(() => ({ invite: { keys: 10, redeem_url: 'https://playloop.gg/redeem/pl_inv_y' }, reused: false }))
    const out = await run(tools(spy as never)['reserve_playtest_key'], {
      game: 'pp',
      batch_id: 'b1',
      name: 'Emma',
      email: 'emma@outlet.example',
      outlet: '80 Level',
      keys: 10,
    })
    expect(out.isError).toBeFalsy()
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/pp/b1/invites', {
      name: 'Emma',
      email: 'emma@outlet.example',
      outlet: '80 Level',
      keys: 10,
    })
    expect(JSON.parse(out.content[0]!.text).invite.keys).toBe(10)
  })

  it('reserve_playtest_key: needs a name and an email (the agent asks who it is for)', () => {
    const schema = tools({})['reserve_playtest_key'].inputSchema
    expect(schema.safeParse({ game: 'g', batch_id: 'b', email: 'a@x.com' }).success).toBe(false)
    expect(schema.safeParse({ game: 'g', batch_id: 'b', name: 'A' }).success).toBe(false)
    expect(schema.safeParse({ game: 'g', batch_id: 'b', name: 'A', email: 'a@x.com' }).success).toBe(true)
  })

  it('cancel_key_link: POSTs to the link cancel path, all three ids encoded', async () => {
    const spy = vi.fn(() => ({ invite_id: 'inv 1', keys_returned: 7, keys_claimed: 3 }))
    const out = await run(tools(spy as never)['cancel_key_link'], { game: 'pp', batch_id: 'b 1', invite_id: 'inv 1' })
    expect(out.isError).toBeFalsy()
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/pp/b%201/invites/inv%201/cancel', {})
    expect(JSON.parse(out.content[0]!.text).keys_returned).toBe(7)

    const err = await run(tools(fail(404))['cancel_key_link'], { game: 'pp', batch_id: 'b1', invite_id: 'x' })
    expect(err.isError).toBe(true)
  })

  it('hand_out_keys: POSTs who the keys are for and how many to the hand-out path', async () => {
    const spy = vi.fn(() => ({ handed_out: { codes: ['A', 'B'] } }))
    const out = await run(tools(spy as never)['hand_out_keys'], {
      game: 'pp',
      batch_id: 'b1',
      name: 'Emma',
      email: 'emma@outlet.example',
      outlet: '80 Level',
      count: 2,
    })
    expect(out.isError).toBeFalsy()
    expect(spy).toHaveBeenCalledWith('/api/v1/batches/pp/b1/keys/hand-out', {
      name: 'Emma',
      email: 'emma@outlet.example',
      outlet: '80 Level',
      count: 2,
    })
    const schema = tools({})['hand_out_keys'].inputSchema
    expect(schema.safeParse({ game: 'g', batch_id: 'b', name: 'A', email: 'a@x.com' }).success).toBe(false)
    expect(schema.safeParse({ game: 'g', batch_id: 'b', name: 'A', email: 'a@x.com', count: 26 }).success).toBe(false)
    expect(schema.safeParse({ game: 'g', batch_id: 'b', name: 'A', email: 'a@x.com', count: 3 }).success).toBe(true)

    const err = await run(tools(fail(403))['hand_out_keys'], { game: 'pp', batch_id: 'b1', name: 'A', email: 'a@x.com', count: 1 })
    expect(err.isError).toBe(true)
  })

  it('list_playtest_handles: hits the handles path + 404', async () => {
    const spy = vi.fn((_p: string, _q?: unknown) => ({ handles: [{ deviceId: 'd_1' }] }))
    const out = await run(tools(spy as never)['list_playtest_handles'], { game: 'g' })
    expect(out.isError).toBeFalsy()
    expect(spy.mock.calls[0]![0]).toBe('/api/v1/handles/g')

    const err = await run(tools(fail(404))['list_playtest_handles'], { game: 'ghost' })
    expect(err.isError).toBe(true)
  })

  it('the batch tools require game (and batch_id where applicable)', () => {
    const t = tools({})
    expect(t['list_playtest_batches'].inputSchema.safeParse({ game: '' }).success).toBe(false)
    expect(t['get_playtest_batch'].inputSchema.safeParse({ game: 'g' }).success).toBe(false)
    expect(t['get_playtest_batch'].inputSchema.safeParse({ game: 'g', batch_id: 'b' }).success).toBe(true)
  })
})
