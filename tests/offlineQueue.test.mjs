// The queue of changes that wait for Zotero (src/offlineQueue.ts), against a Zotero that only takes notes.
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const KEY = 'readdikulus.offlineQueue.v1'
const kept = new Map()
globalThis.localStorage = {
  getItem: k => kept.get(k) ?? null,
  setItem: (k, v) => void kept.set(k, String(v)),
  removeItem: k => void kept.delete(k),
}
globalThis.window = globalThis
// An open channel would keep the tests from ending; there is only one window here.
delete globalThis.BroadcastChannel

/** What the app's own side would have: who is connected, and what was asked of it. */
const zotero = (globalThis.zotero = { account: 'A', sent: [], fail: null, during: null })
const FAKE_API = `
  const z = globalThis.zotero
  const call = name => async (...args) => {
    if (z.fail) throw z.fail
    z.sent.push([z.account, name, args[0]])
    z.during?.()
  }
  export const api = new Proxy({ zoteroConfig: async () => ({ settings: { userId: z.account } }) }, { get: (own, name) => own[name] ?? call(name) })
  export const errorText = e => (typeof e === 'string' ? e : e.message)
`
const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [{ name: 'fake-api', enforce: 'pre', load: id => (id.endsWith('/src/api.ts') ? FAKE_API : null) }],
})
after(() => server.close())
const queue = await server.ssrLoadModule('/src/offlineQueue.ts')
const rename = name => queue.enqueueOfflineOp({ kind: 'renameCollection', colKey: 'COLL2222', name })
const create = name => queue.enqueueOfflineOp({ kind: 'createCollection', name, parentKey: null, key: queue.newZoteroKey() })
/** Another account is connected, and the window shows its library. */
const connect = who => {
  zotero.account = who
  queue.setQueueAccount(who)
}

beforeEach(() => {
  kept.clear()
  Object.assign(zotero, { sent: [], fail: null, during: null })
  connect('A')
})

test('what waits is sent in its order, once', async () => {
  create('one')
  rename('two')
  assert.deepEqual(await queue.flushOfflineQueue(), { flushed: 2, remaining: 0, error: null })
  assert.deepEqual(zotero.sent, [['A', 'zoteroCreateCollection', 'one'], ['A', 'zoteroRenameCollection', 'COLL2222']])
  assert.equal(kept.has(KEY), false)
})

test('changes of one account wait while another is connected', async () => {
  create('for A')
  rename('for A too')
  connect('B')
  create('for B')
  assert.equal(queue.queuedElsewhere('B'), 2)
  assert.deepEqual(await queue.flushOfflineQueue(), { flushed: 1, remaining: 0, error: null })
  assert.deepEqual(zotero.sent, [['B', 'zoteroCreateCollection', 'for B']])

  // They hold up nothing that is done in B.
  assert.equal(await queue.inOrder(async () => 'done'), 'done')

  connect('A')
  assert.equal(queue.queuedElsewhere('A'), 0)
  assert.equal((await queue.flushOfflineQueue()).flushed, 2)
  assert.deepEqual(zotero.sent.slice(1), [['A', 'zoteroCreateCollection', 'for A'], ['A', 'zoteroRenameCollection', 'COLL2222']])
})

test('an account connected while the queue is sent stops it', async () => {
  create('one')
  create('two')
  // The window doesn't know of it yet.
  zotero.during = () => void (zotero.account = 'B')
  await queue.flushOfflineQueue()
  assert.deepEqual(zotero.sent, [['A', 'zoteroCreateCollection', 'one']])
  assert.deepEqual(queue.loadOfflineQueue().map(op => [op.account, op.name]), [['A', 'two']])
})

test('changes from before accounts were noted belong to the one connected last', async () => {
  localStorage.setItem(KEY, JSON.stringify([{ id: 'x', createdAt: 1, kind: 'createCollection', name: 'old', parentKey: null }]))
  queue.setQueueAccount('')
  queue.setQueueAccount('A')
  connect('B')
  assert.equal((await queue.flushOfflineQueue()).flushed, 0)
  connect('A')
  assert.equal((await queue.flushOfflineQueue()).flushed, 1)
  assert.deepEqual(zotero.sent, [['A', 'zoteroCreateCollection', 'old']])
})

test('offline they stay, and what can never go through does not hold up the rest', async () => {
  create('one')
  rename('two')
  for (const why of ["Couldn't reach Zotero", 'Zotero rejected the API key or lacks permission. Check Zotero settings']) {
    zotero.fail = why
    assert.equal((await queue.flushOfflineQueue()).remaining, 2, why)
    await assert.rejects(queue.inOrder(async () => assert.fail('it must wait for its turn')))
  }
  zotero.fail = 'The Zotero item or user was not found'
  assert.deepEqual(await queue.flushOfflineQueue(), { flushed: 0, remaining: 0, error: zotero.fail })
})
