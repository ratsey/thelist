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
  const dir = mkdtempSync(join(tmpdir(), 'thelist-mcp-clarify-'));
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
  await pushOps(relay.base, created.code, created.token, seedItems.map((i) => opFor('item', i)));
  const service = new ShoppingListService(new RelayClient({
    baseUrl: relay.base, code: created.code, token: created.token, stateFile: join(relay.dir, 'state.json'),
  }));
  return { relay, created, service };
}

const milks = (state) => [...state.items.values()].filter((i) => i.name.toLowerCase() === 'milk');

test('"add milk" beside typed milk asks first, and creates nothing until answered', async (t) => {
  const { relay, created, service } = await setup(t, [
    phoneItem({ name: 'Milk', variant: 'Full Fat', createdAt: 100, updatedAt: 100 }),
  ]);

  let r = await service.addItem({ name: 'Milk' });
  assert.equal(r.data.clarification_needed, true);
  assert.match(r.text, /Full Fat/);
  assert.match(r.text, /different type/);
  assert.equal((await pullState(relay.base, created.code, created.token)).items.size, 1, 'nothing may be created before the answer');

  // Answered as a new type: recorded as a type of Milk, not a new product.
  r = await service.addItem({ name: 'Milk', type: 'Skimmed' });
  assert.equal(r.data.outcome, 'added');
  let state = await pullState(relay.base, created.code, created.token);
  assert.equal(milks(state).length, 2);
  assert.ok(milks(state).some((i) => i.variant === 'Skimmed'));

  // Answered as the existing type: already listed, no duplicate row.
  r = await service.addItem({ name: 'Milk', type: 'Full Fat' });
  assert.equal(r.data.outcome, 'already_listed');
  state = await pullState(relay.base, created.code, created.token);
  assert.equal(milks(state).length, 2);

  // Answered as plain: confirm_new creates the untyped row deliberately.
  r = await service.addItem({ name: 'Milk', confirmNew: true });
  assert.equal(r.data.outcome, 'added');
  state = await pullState(relay.base, created.code, created.token);
  assert.equal(milks(state).length, 3);
  assert.ok(milks(state).some((i) => i.variant == null));
});

test('a near-name already on the list also clarifies instead of doubling', async (t) => {
  const { relay, created, service } = await setup(t, [
    phoneItem({ name: 'Milkshake', createdAt: 100, updatedAt: 100 }),
  ]);
  const r = await service.addItem({ name: 'Milk' });
  assert.equal(r.data.clarification_needed, true);
  assert.match(r.text, /Milkshake/);
  const state = await pullState(relay.base, created.code, created.token);
  assert.equal(state.items.size, 1);
});

test('unmatched names come back with the closest rows as suggestions', async (t) => {
  const { service } = await setup(t, [
    phoneItem({ name: 'Milk', variant: 'Full Fat', createdAt: 100, updatedAt: 100 }),
    phoneItem({ name: 'Coffee', createdAt: 200, updatedAt: 200 }),
  ]);

  await assert.rejects(
    () => service.skipItem({ name: 'milksk' }),
    /did you mean[\s\S]*Milk \(Full Fat\)/,
  );
  await assert.rejects(
    () => service.markInCart({ name: 'milksk' }),
    /isn't on the list[\s\S]*did you mean[\s\S]*Milk \(Full Fat\)/,
  );
  await assert.rejects(
    () => service.findLocation({ name: 'milksk' }),
    /did you mean[\s\S]*Milk \(Full Fat\)/,
  );
});

test('the type parameter is the human name for the payload variant field', async (t) => {
  const { relay, created, service } = await setup(t, []);
  const r = await service.addItem({ name: 'Eggs', type: 'Free Range' });
  assert.equal(r.data.outcome, 'added');
  const state = await pullState(relay.base, created.code, created.token);
  const eggs = [...state.items.values()].find((i) => i.name === 'Eggs');
  assert.equal(eggs.variant, 'Free Range', 'wire key stays variant; the tool calls it type');
  assert.match(r.data.item, /Free Range/);
});
