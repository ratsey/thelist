import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../server/index.js';
import {
  RelayClient, applyOp, emptyState, itemFromPayload, itemPayload, materialize,
} from '../client.js';
import { ShoppingListService } from '../service.js';

const DAY = 86_400_000;

async function startRelay() {
  const dir = mkdtempSync(join(tmpdir(), 'thelist-mcp-prices-'));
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

function itemOp(row, { stripStamp = false } = {}) {
  const payload = itemPayload(row);
  if (stripStamp) delete payload.priceUpdatedAt; // an app-written payload`
  return {
    id: randomUUID(),
    entity: 'item',
    entityId: row.id,
    payload: JSON.stringify(payload),
    updatedAt: row.updatedAt,
  };
}

async function pushOps(base, code, token, ops) {
  const res = await fetch(`${base}/v1/lists/${code}/ops`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ deviceId: 'test-phone', ops }),
  }).then((r) => r.json());
  assert.equal(res.accepted, ops.length, JSON.stringify(ops.map((o) => o.entity)));
  return res;
}

async function pullState(base, code, token) {
  const page = await fetch(`${base}/v1/lists/${code}/ops?since=0`, {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => r.json());
  return materialize(page.ops);
}

test('price stamp: inferred from app ops, preserved across moves, refreshed by an explicit stamp', () => {
  const t0 = 1_700_000_000_000;
  const state = emptyState();
  const milk = (over) => phoneItem({ id: 'milk-1', name: 'Milk', ...over });

  // The app writes no priceUpdatedAt: first sight of a price stamps it then.
  applyOp(state, itemOp(milk({ price: 3.49, priceUnit: 'each', createdAt: t0, updatedAt: t0 }), { stripStamp: true }));
  assert.equal(state.items.get('milk-1').priceUpdatedAt, t0);

  // Picking it up bumps updatedAt but must not make the price look fresh.
  applyOp(state, itemOp(milk({
    price: 3.49, priceUnit: 'each', priceUpdatedAt: t0,
    completedAt: t0 + 90 * DAY, createdAt: t0, updatedAt: t0 + 90 * DAY,
  }), { stripStamp: true }));
  assert.equal(state.items.get('milk-1').priceUpdatedAt, t0);

  // A changed price re-stamps at the op that changed it.
  applyOp(state, itemOp(milk({
    price: 3.79, priceUnit: 'each', priceUpdatedAt: t0,
    completedAt: t0 + 90 * DAY, createdAt: t0, updatedAt: t0 + 100 * DAY,
  }), { stripStamp: true }));
  assert.equal(state.items.get('milk-1').priceUpdatedAt, t0 + 100 * DAY);

  // An explicit stamp (the MCP confirming the same price) wins.
  applyOp(state, itemOp(milk({
    price: 3.79, priceUnit: 'each', priceUpdatedAt: t0 + 120 * DAY,
    completedAt: t0 + 90 * DAY, createdAt: t0, updatedAt: t0 + 120 * DAY,
  })));
  assert.equal(state.items.get('milk-1').priceUpdatedAt, t0 + 120 * DAY);

  // Clearing the price clears the stamp; the payload round-trips the field.
  applyOp(state, itemOp(milk({
    price: null, priceUnit: null, priceUpdatedAt: t0 + 120 * DAY,
    createdAt: t0, updatedAt: t0 + 130 * DAY,
  })));
  assert.equal(state.items.get('milk-1').priceUpdatedAt, null);
  assert.equal(itemFromPayload(itemPayload(milk({ price: 1.5, priceUpdatedAt: 42 }))).priceUpdatedAt, 42);
});

test('asks at pick-up: confirm a stale price, price an unpriced row, save where it was found', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const created = await createList(relay.base);
  const now = Date.now();

  const walmart = { id: randomUUID(), listId: 'groceries', name: 'Walmart', createdAt: 10, updatedAt: 10, deletedAt: null };
  const coffee = phoneItem({
    name: 'Coffee', storeId: walmart.id, location: 'A1',
    price: 3.49, priceUnit: 'each', priceUpdatedAt: now - 90 * DAY,
    createdAt: 100, updatedAt: now - 90 * DAY,
  });
  const eggs = phoneItem({
    name: 'Eggs', storeId: walmart.id, location: 'A2',
    price: 2.99, priceUnit: 'each', priceUpdatedAt: now - 3 * DAY,
    createdAt: 200, updatedAt: now - 3 * DAY,
  });
  const milk = phoneItem({ name: 'Milk', amount: '1 gallon', createdAt: 300, updatedAt: 300 });
  await pushOps(relay.base, created.code, created.token, [
    { id: randomUUID(), entity: 'store', entityId: walmart.id, payload: JSON.stringify({ v: 1, ...walmart }), updatedAt: 10 },
    itemOp(coffee), itemOp(eggs), itemOp(milk),
  ]);

  const service = new ShoppingListService(new RelayClient({
    baseUrl: relay.base, code: created.code, token: created.token, stateFile: join(relay.dir, 'state.json'),
  }));

  // Advice: next item speaks its saved price and how old it is.
  let r = await service.getNext({ store: 'Walmart' });
  assert.match(r.text, /Next: Coffee/);
  assert.match(r.text, /\$3\.49/);
  assert.match(r.text, /3 months ago/);
  assert.match(r.text, /worth confirming/);
  assert.equal(r.data.next.stale, true);

  // "Got it" on a stale price asks to confirm it (and not where it lives: saved).
  r = await service.markInCart({ store: 'Walmart' });
  assert.match(r.text, /Coffee is in the basket/);
  assert.match(r.text, /\$3\.49/);
  assert.match(r.text, /still right/);
  assert.doesNotMatch(r.text, /where was it/);

  // Confirming the same price refreshes the stamp and writes no purchase line.
  const confirmedAt = Date.now();
  r = await service.setItemPrice({ price: 3.49 });
  assert.match(r.text, /confirm/i);
  let state = await pullState(relay.base, created.code, created.token);
  assert.ok(state.items.get(coffee.id).priceUpdatedAt >= confirmedAt - 1000);
  assert.equal([...state.lines.values()].filter((l) => l.matchedItemId === coffee.id).length, 0);

  // A fresh price with a saved location asks nothing.
  r = await service.markInCart({ name: 'Eggs' });
  assert.match(r.text, /Eggs is in the basket/);
  assert.doesNotMatch(r.text, /still right|what did it cost|where was it/);

  // No price and no location: both are asked in one breath at pick-up.
  r = await service.markInCart({ name: 'Milk' });
  assert.match(r.text, /what did it cost/);
  assert.match(r.text, /where was it/);

  // Answering with a price saves it and records the purchase in the history,
  // exactly as the app's typed-price flow does.
  r = await service.setItemPrice({ name: 'Milk', price: 4.29, priceUnit: 'each' });
  assert.match(r.text, /\$4\.29/);
  state = await pullState(relay.base, created.code, created.token);
  assert.equal(state.items.get(milk.id).price, 4.29);
  const milkLines = [...state.lines.values()].filter((l) => l.matchedItemId === milk.id);
  assert.equal(milkLines.length, 1);
  assert.equal(milkLines[0].unitPrice, 4.29);
  assert.equal(milkLines[0].productKey, 'milk');
  const receipt = state.receipts.get(milkLines[0].receiptId);
  assert.ok(receipt && receipt.purchasedAt >= confirmedAt);

  // Where it was found is saved on the row; advice now speaks both, and the
  // structured data carries the price's age and last-paid line.
  await service.setLocation({ name: 'Milk', store: 'Walmart', aisle: 'A9' });
  r = await service.findLocation({ name: 'milk' });
  assert.match(r.text, /Walmart, A9/);
  assert.match(r.text, /\$4\.29/);
  assert.equal(r.data.price.price, 4.29);
  assert.equal(r.data.price.stale, false);
  assert.equal(r.data.price.last_paid.price, 4.29);
});

test('a changed price stated to set_item_price records a line; staleness follows the configured threshold', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const created = await createList(relay.base);
  const now = Date.now();
  const bread = phoneItem({
    name: 'Bread', price: 2.5, priceUnit: 'each', priceUpdatedAt: now - 40 * DAY,
    createdAt: 100, updatedAt: now - 40 * DAY,
  });
  await pushOps(relay.base, created.code, created.token, [itemOp(bread)]);

  const mkService = (priceStaleDays) => new ShoppingListService(new RelayClient({
    baseUrl: relay.base, code: created.code, token: created.token, stateFile: join(relay.dir, `state-${priceStaleDays}.json`),
  }), { priceStaleDays });

  // 40 days old: fresh under the 45-day default, stale under 30.
  let r = await mkService(45).getNext();
  assert.doesNotMatch(r.text, /worth confirming/);
  r = await mkService(30).getNext();
  assert.match(r.text, /worth confirming/);

  r = await mkService(45).setItemPrice({ name: 'Bread', price: 2.75 });
  assert.match(r.text, /\$2\.75/);
  const state = await pullState(relay.base, created.code, created.token);
  assert.equal(state.items.get(bread.id).price, 2.75);
  const lines = [...state.lines.values()].filter((l) => l.matchedItemId === bread.id);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].unitPrice, 2.75);
});
