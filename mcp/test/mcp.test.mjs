import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../server/index.js';
import {
  RelayClient, applyOp, emptyState, itemPayload, materialize, parseNameVariant,
  productKey, productKeyOfRaw, storePayload, walkOrder,
} from '../client.js';
import { ShoppingListService } from '../service.js';

async function startRelay() {
  const dir = mkdtempSync(join(tmpdir(), 'thelist-mcp-'));
  const server = createApp({ dbPath: join(dir, 'test.db') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    dir,
    close: async () => {
      server.closeDb();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function createList(base, memberName = 'Sam') {
  return fetch(`${base}/v1/lists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName, listName: 'Groceries' }),
  }).then((r) => r.json());
}

function opFor(entity, row) {
  return {
    id: randomUUID(),
    entity,
    entityId: row.id,
    payload: JSON.stringify(entity === 'item' ? itemPayload(row) : storePayload(row)),
    updatedAt: row.updatedAt,
  };
}

async function pushOps(base, code, token, ops) {
  const res = await fetch(`${base}/v1/lists/${code}/ops`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ deviceId: 'test-phone', ops }),
  }).then((r) => r.json());
  assert.equal(res.accepted, ops.length);
  return res;
}

async function pullState(base, code, token) {
  const page = await fetch(`${base}/v1/lists/${code}/ops?since=0`, {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => r.json());
  return materialize(page.ops);
}

function phoneItem(overrides = {}) {
  const now = overrides.updatedAt ?? 1000;
  return {
    id: randomUUID(),
    listId: 'groceries',
    name: 'Milk',
    variant: null,
    amount: null,
    storeId: null,
    location: null,
    price: null,
    priceUnit: null,
    onList: true,
    completedAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('materialise is last-write-wins, ties go to the incoming op, tombstones stick', () => {
  const state = emptyState();
  const base = phoneItem({ id: 'i1', name: 'Milk', updatedAt: 100 });
  applyOp(state, opFor('item', base));
  applyOp(state, opFor('item', { ...base, name: 'Stale', updatedAt: 50 }));
  assert.equal(state.items.get('i1').name, 'Milk');
  applyOp(state, opFor('item', { ...base, name: 'Tie wins', updatedAt: 100 }));
  assert.equal(state.items.get('i1').name, 'Tie wins');
  applyOp(state, opFor('item', { ...base, deletedAt: 200, updatedAt: 200 }));
  applyOp(state, opFor('item', { ...base, name: 'Zombie', updatedAt: 150 }));
  assert.equal(state.items.get('i1').deletedAt, 200);
});

test('name + type identity mirrors ItemNames.kt, including a slash left in an old name', () => {
  assert.deepEqual(parseNameVariant('Milk / Full Fat'), { name: 'Milk', variant: 'Full Fat' });
  assert.deepEqual(parseNameVariant('Oil / Olive / Extra Virgin'), { name: 'Oil', variant: 'Olive / Extra Virgin' });
  assert.deepEqual(parseNameVariant('Milk /'), { name: 'Milk /', variant: null });
  // A pre-types row stores "Milk / Full Fat" as the name; a typed add must meet it.
  assert.equal(productKey('Milk / Full Fat', null), productKeyOfRaw('milk/fullfat'.replace('fullfat', 'full fat')));
  assert.notEqual(productKey('Milk', 'Skimmed'), productKeyOfRaw('Milk / Full Fat'));
});

test('walk order groups by aisle label, unplaced last, input order inside a group', () => {
  const mk = (name, location, createdAt) => ({ name, location, createdAt });
  const ordered = walkOrder([
    mk('unplaced', null, 1),
    mk('coffee', 'A6', 2),
    mk('tea', 'A6', 3),
    mk('bananas', 'a1', 4),
  ]).map((i) => i.name);
  assert.deepEqual(ordered, ['bananas', 'coffee', 'tea', 'unplaced']);
});

test('a full voice trip against the relay: next, got it, price, location, shelf, finish shop', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const created = await createList(relay.base);

  const walmart = { id: randomUUID(), listId: 'groceries', name: 'Walmart', createdAt: 10, updatedAt: 10, deletedAt: null };
  const coffee = phoneItem({ name: 'Coffee', amount: '1 bag', storeId: walmart.id, location: 'A6', createdAt: 100, updatedAt: 100 });
  const bananas = phoneItem({ name: 'Bananas', location: 'A1', createdAt: 200, updatedAt: 200 });
  const milk = phoneItem({ name: 'Milk', amount: '1 gallon', createdAt: 300, updatedAt: 300 });
  const eggs = phoneItem({ name: 'Eggs', completedAt: 500, createdAt: 400, updatedAt: 500 });
  const rice = phoneItem({ name: 'Rice', onList: false, createdAt: 600, updatedAt: 600 });
  await pushOps(relay.base, created.code, created.token, [
    opFor('store', walmart),
    ...[coffee, bananas, milk, eggs, rice].map((i) => opFor('item', i)),
  ]);

  const service = new ShoppingListService(new RelayClient({
    baseUrl: relay.base, code: created.code, token: created.token, stateFile: join(relay.dir, 'state.json'),
  }));

  // In the Walmart shop, coffee (A6) is next even though bananas were typed first.
  let r = await service.getNext({ store: 'Walmart' });
  assert.match(r.text, /Next: 1 bag Coffee/);
  assert.match(r.text, /Walmart, A6/);

  // "Got it" with no name picks up the next item in this shop.
  r = await service.markInCart({ store: 'Walmart' });
  assert.match(r.text, /Coffee is in the basket/);

  // Unscoped next follows walking order: bananas (A1) before unplaced milk.
  r = await service.getNext();
  assert.match(r.text, /Next: Bananas/);

  // Milk has nothing saved: the typical-layout hint is offered, labelled as a guess.
  r = await service.findLocation({ name: 'milk' });
  assert.match(r.text, /Dairy/);
  assert.equal(r.data.where.source, 'typical');

  // Picking milk up with the price the shopper stated.
  r = await service.markInCart({ name: 'Milk', price: 3.49, priceUnit: 'each' });
  assert.match(r.text, /Milk is in the basket/);

  // Learning where milk lives saves it on the row, for the app too.
  r = await service.setLocation({ name: 'milk', store: 'Walmart', aisle: 'A12' });
  assert.match(r.text, /Walmart, A12/);
  assert.equal(r.data.store_created, false);

  // A shop that doesn't exist yet is created as a store op the relay actually relays.
  r = await service.setLocation({ name: 'bananas', store: 'Aldi', aisle: 'A3' });
  assert.equal(r.data.store_created, true);

  let state = await pullState(relay.base, created.code, created.token);
  const milkNow = state.items.get(milk.id);
  assert.equal(milkNow.price, 3.49);
  assert.equal(milkNow.storeId, walmart.id);
  assert.equal(milkNow.location, 'A12');
  assert.ok(milkNow.completedAt, 'milk should be in the basket');
  assert.equal([...state.stores.values()].some((s) => s.name === 'Aldi'), true);

  // Adding a shelf name revives its row instead of duplicating it (app behaviour).
  r = await service.addItem({ name: 'rice' });
  assert.match(r.text, /back on the list/);
  state = await pullState(relay.base, created.code, created.token);
  assert.equal(state.items.get(rice.id).onList, true);
  assert.equal(state.items.get(rice.id).deletedAt, null);

  // Skip puts a row away on the shelf; put-back undoes the most recent move.
  r = await service.skipItem({ name: 'bananas' });
  assert.match(r.text, /away on the shelf/);
  r = await service.putBack({});
  assert.match(r.text, /back on the list/);

  // Finish shop empties the basket onto the shelf, keeping completedAt like the app.
  r = await service.finishShop();
  assert.match(r.text, /Shop finished/);
  state = await pullState(relay.base, created.code, created.token);
  assert.equal(state.items.get(coffee.id).onList, false);
  assert.equal(state.items.get(milk.id).onList, false);
  assert.ok(state.items.get(milk.id).completedAt);
  assert.equal(state.items.get(bananas.id).onList, true);
});

test('stdio MCP end-to-end over a real relay list', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const created = await createList(relay.base, 'Phone');
  const milk = phoneItem({ name: 'Milk', amount: '1 gallon', createdAt: 100, updatedAt: 100 });
  await pushOps(relay.base, created.code, created.token, [opFor('item', milk)]);

  const proc = spawn(process.execPath, ['index.js'], {
    cwd: join(import.meta.dirname, '..'),
    env: {
      ...process.env,
      THE_LIST_SERVER_URL: relay.base,
      THE_LIST_CODE: created.code,
      THE_LIST_TOKEN: created.token,
      THE_LIST_STATE_FILE: join(relay.dir, 'mcp-state.json'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { proc.stdin.end(); proc.kill(); });

  const call = (obj) => new Promise((resolve, reject) => {
    const onData = (chunk) => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === obj.id) { proc.stdout.off('data', onData); resolve(msg); }
        } catch { /* partial line; keep waiting */ }
      }
    };
    proc.stdout.on('data', onData);
    proc.once('error', reject);
    proc.stdin.write(JSON.stringify(obj) + '\n');
  });

  const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(init.result.serverInfo.name, 'thelist-shopping');

  const tools = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = tools.result.tools.map((tool) => tool.name);
  assert.ok(names.includes('mark_item_in_cart') && names.includes('finish_shop'));

  const next = await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_next_item', arguments: {} } });
  assert.match(next.result.content[0].text, /Next: 1 gallon Milk/);
  assert.match(next.result.content[0].text, /Dairy/);

  const got = await call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'mark_item_in_cart', arguments: {} } });
  assert.match(got.result.content[0].text, /Milk is in the basket/);

  const state = await pullState(relay.base, created.code, created.token);
  assert.ok(state.items.get(milk.id).completedAt, 'the phone should see milk in the basket after sync');
});
