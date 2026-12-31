import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../server/index.js';
import {
  RelayClient, itemPayload, materialize, storePayload,
} from '../client.js';
import { ShoppingListService } from '../service.js';

const DAY = 86_400_000;

async function startRelay() {
  const dir = mkdtempSync(join(tmpdir(), 'thelist-mcp-order-'));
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

async function createList(base) {
  return fetch(`${base}/v1/lists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: 'Sam', listName: 'Groceries' }),
  }).then((r) => r.json());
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
    priceUpdatedAt: null,
    onList: true,
    completedAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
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

async function setup(t, seedItems) {
  const relay = await startRelay();
  t.after(() => relay.close());
  const created = await createList(relay.base);
  const walmart = { id: randomUUID(), listId: 'groceries', name: 'Walmart', createdAt: 10, updatedAt: 10, deletedAt: null };
  const now = Date.now();
  const priced = (over) => phoneItem({
    storeId: walmart.id,
    price: 3.0, priceUnit: 'each', priceUpdatedAt: now - DAY, updatedAt: now - DAY,
    ...over,
  });
  const items = seedItems({ walmart, priced, now });
  await pushOps(relay.base, created.code, created.token, [
    opFor('store', walmart),
    ...items.map((i) => opFor('item', i)),
  ]);
  const service = new ShoppingListService(new RelayClient({
    baseUrl: relay.base, code: created.code, token: created.token, stateFile: join(relay.dir, 'state.json'),
  }));
  return { relay, created, walmart, items, service };
}

test('picked up by name out of walk order: the named item moves, the skipped-over next stays next', async (t) => {
  const { relay, created, items, service } = await setup(t, ({ priced }) => {
    const milk = priced({ name: 'Milk', amount: '1 gallon', location: 'A1', createdAt: 100 });
    const coffee = priced({ name: 'Coffee', amount: '1 bag', location: 'A6', createdAt: 200 });
    return [milk, coffee];
  });
  const [milk, coffee] = items;

  let r = await service.getNext({ store: 'Walmart' });
  assert.match(r.text, /Next: 1 gallon Milk/);

  // Standing wherever, the shopper picks up coffee first and says so.
  r = await service.markInCart({ name: 'coffee' });
  assert.match(r.text, /Coffee is in the basket/);
  assert.match(r.text, /Next: 1 gallon Milk/);

  let state = await pullState(relay.base, created.code, created.token);
  assert.ok(state.items.get(coffee.id).completedAt, 'coffee should be in the basket');
  assert.equal(state.items.get(milk.id).completedAt, null, 'milk should still be to buy');

  // And a bare "got it" now picks up milk — the item that was next all along.
  r = await service.getNext();
  assert.match(r.text, /Next: 1 gallon Milk/);
  r = await service.markInCart({});
  assert.match(r.text, /Milk is in the basket/);
  state = await pullState(relay.base, created.code, created.token);
  assert.ok(state.items.get(milk.id).completedAt);
});

test('saying a pick-up twice is a harmless confirmation, not an error or a second move', async (t) => {
  const { relay, created, items, service } = await setup(t, ({ priced }) => [
    priced({ name: 'Coffee', amount: '1 bag', location: 'A6', createdAt: 100 }),
  ]);
  const [coffee] = items;

  await service.markInCart({ name: 'Coffee' });
  const before = (await pullState(relay.base, created.code, created.token)).items.get(coffee.id);

  const r = await service.markInCart({ name: 'coffee' });
  assert.equal(r.data.already, true);
  assert.match(r.text, /already in the basket/);

  const after = (await pullState(relay.base, created.code, created.token)).items.get(coffee.id);
  assert.equal(after.completedAt, before.completedAt, 'completedAt must not move on a repeat');
  assert.equal(after.updatedAt, before.updatedAt);
});

test('a shelf item named at pick-up goes straight to the basket', async (t) => {
  const { relay, created, items, service } = await setup(t, ({ priced }) => [
    priced({ name: 'Rice', location: 'A3', onList: false, createdAt: 100 }),
    priced({ name: 'Milk', location: 'A1', createdAt: 200 }),
  ]);
  const [rice] = items;

  const r = await service.markInCart({ name: 'rice' });
  assert.match(r.text, /Rice is in the basket/);
  assert.match(r.text, /shelf/);

  const state = await pullState(relay.base, created.code, created.token);
  assert.equal(state.items.get(rice.id).onList, true);
  assert.ok(state.items.get(rice.id).completedAt);
});

test('picking up something that is nowhere on the list or shelf says so plainly', async (t) => {
  const { service } = await setup(t, ({ priced }) => [
    priced({ name: 'Milk', location: 'A1', createdAt: 100 }),
  ]);
  await assert.rejects(() => service.markInCart({ name: 'unicorn' }), /isn't on the list/);
});

test('identical duplicate rows: a named pick-up takes the most recently edited one instead of stalling', async (t) => {
  const { relay, created, items, service } = await setup(t, ({ priced, now }) => [
    priced({ name: 'Milk', amount: '1 gallon', location: 'A1', createdAt: 100, updatedAt: now - 2 * DAY }),
    priced({ name: 'Milk', amount: '1 gallon', location: 'A1', createdAt: 200, updatedAt: now - DAY }),
  ]);
  const [older, newer] = items;

  const r = await service.markInCart({ name: 'milk' });
  assert.match(r.text, /Milk is in the basket/);

  const state = await pullState(relay.base, created.code, created.token);
  assert.ok(state.items.get(newer.id).completedAt);
  assert.equal(state.items.get(older.id).completedAt, null);
});

test('different types of one product still ask which one when picked up by the bare name', async (t) => {
  const { service } = await setup(t, ({ priced }) => [
    priced({ name: 'Milk', variant: 'Full Fat', location: 'A1', createdAt: 100 }),
    priced({ name: 'Milk', variant: 'Skimmed', location: 'A1', createdAt: 200 }),
  ]);
  await assert.rejects(
    () => service.markInCart({ name: 'milk' }),
    /more than one row[\s\S]*Full Fat[\s\S]*Skimmed/,
  );

  // Naming the type picks exactly that one.
  const r = await service.markInCart({ name: 'Milk / Skimmed' });
  assert.match(r.text, /Skimmed[\s\S]*in the basket|in the basket/);
  assert.equal(r.data.picked.includes('Skimmed'), true);
});
