// The List, as a sync client: the same wire protocol the apps speak to the relay
// in ../server (join with a list code, pull ops, push ops, last-write-wins on
// updatedAt), plus the list operations a voice assistant needs in-store.
//
// Payload shapes mirror app/.../sync/SyncPayloads.kt field for field, including
// the additive-field rule: a field an older payload never wrote reads as
// null / on-list, exactly as the Kotlin readers treat it. No Android change is
// needed for anything written here to show up on the phones.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_LIST_ID = 'groceries';
export const PAYLOAD_VERSION = 1;
const MAX_OPS_PER_PUSH = 200; // frozen relay contract, see server/README.md
const MAX_PULL = 500;

// ---------------------------------------------------------------------------
// Names: mirror ItemNames.kt. A product is its name AND its type ("Milk /
// Full Fat" is a different row from "Milk / Skimmed"), compared on case,
// padding and repeated spaces only.
// ---------------------------------------------------------------------------

export function nameKey(raw) {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** "Milk / Full Fat" -> { name: "Milk", type: "Full Fat" }. First slash only. */
export function parseNameType(raw) {
  const trimmed = String(raw ?? '').trim();
  const sep = /\s*\/\s*/.exec(trimmed);
  if (sep) {
    const type = trimmed.slice(sep.index + sep[0].length).trim();
    if (type) return { name: trimmed.slice(0, sep.index).trim(), type };
  }
  return { name: trimmed, type: null };
}

export function productKey(name, type) {
  const parsed = parseNameType(name);
  return `${nameKey(parsed.name)}\u0000${nameKey(type ?? parsed.type ?? '')}`;
}

export function productKeyOfRaw(raw) {
  const parsed = parseNameType(raw);
  return productKey(parsed.name, parsed.type);
}

/**
 * The type a row says it is: the field, or a slash still inside an old name.
 * The payload field is still called "variant" on the wire (frozen for
 * installed apps); "type" is the human name for it everywhere else.
 */
export function effectiveType(item) {
  return item.variant ?? parseNameType(item.name).type;
}

// ---------------------------------------------------------------------------
// Payloads: mirror SyncPayloads.itemJson / storeJson and their readers.
// ---------------------------------------------------------------------------

function strOrNull(value) {
  if (value === null || value === undefined) return null;
  const s = String(value);
  return s.length > 0 ? s : null;
}

function numOrNull(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function itemFromPayload(payload) {
  const json = typeof payload === 'string' ? JSON.parse(payload) : payload;
  return {
    id: String(json.id),
    listId: json.listId ? String(json.listId) : DEFAULT_LIST_ID,
    name: json.name ? String(json.name) : '',
    createdAt: Number(json.createdAt ?? 0) || 0,
    completedAt: numOrNull(json.completedAt),
    updatedAt: Number(json.updatedAt ?? 0) || 0,
    deletedAt: numOrNull(json.deletedAt),
    onList: json.onList === undefined ? true : Boolean(json.onList),
    storeId: strOrNull(json.storeId),
    location: strOrNull(json.location),
    amount: strOrNull(json.amount),
    price: numOrNull(json.price),
    priceUnit: strOrNull(json.priceUnit),
    // Additive, like onList: app payloads have no such key (the app ignores it
    // too). Absent means "not stamped here" — applyOp infers the stamp then.
    priceUpdatedAt: numOrNull(json.priceUpdatedAt),
    variant: strOrNull(json.variant),
  };
}

export function receiptFromPayload(payload) {
  const json = typeof payload === 'string' ? JSON.parse(payload) : payload;
  return {
    id: String(json.id),
    listId: json.listId ? String(json.listId) : DEFAULT_LIST_ID,
    storeName: json.storeName ? String(json.storeName) : '',
    purchasedAt: Number(json.purchasedAt ?? 0) || 0,
    total: numOrNull(json.total),
    currency: json.currency ? String(json.currency) : '$',
    photoPath: strOrNull(json.photoPath),
    createdAt: Number(json.createdAt ?? 0) || 0,
    updatedAt: Number(json.updatedAt ?? 0) || 0,
    deletedAt: numOrNull(json.deletedAt),
  };
}

export function lineFromPayload(payload) {
  const json = typeof payload === 'string' ? JSON.parse(payload) : payload;
  return {
    id: String(json.id),
    listId: json.listId ? String(json.listId) : DEFAULT_LIST_ID,
    receiptId: String(json.receiptId ?? ''),
    productKey: json.productKey ? String(json.productKey) : '',
    displayName: json.displayName ? String(json.displayName) : '',
    sourceText: strOrNull(json.sourceText),
    quantity: Number(json.quantity ?? 1),
    unitPrice: Number(json.unitPrice ?? 0) || 0,
    lineTotal: Number(json.lineTotal ?? 0) || 0,
    variant: strOrNull(json.variant),
    priceUnit: strOrNull(json.priceUnit),
    matchedItemId: strOrNull(json.matchedItemId),
    createdAt: Number(json.createdAt ?? 0) || 0,
    updatedAt: Number(json.updatedAt ?? 0) || 0,
    deletedAt: numOrNull(json.deletedAt),
  };
}

export function storeFromPayload(payload) {
  const json = typeof payload === 'string' ? JSON.parse(payload) : payload;
  return {
    id: String(json.id),
    listId: json.listId ? String(json.listId) : DEFAULT_LIST_ID,
    name: json.name ? String(json.name) : '',
    createdAt: Number(json.createdAt ?? 0) || 0,
    updatedAt: Number(json.updatedAt ?? 0) || 0,
    deletedAt: numOrNull(json.deletedAt),
  };
}

export function itemPayload(item) {
  return {
    v: PAYLOAD_VERSION,
    id: item.id,
    listId: item.listId ?? DEFAULT_LIST_ID,
    name: item.name,
    createdAt: item.createdAt,
    completedAt: item.completedAt ?? null,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt ?? null,
    onList: Boolean(item.onList),
    storeId: item.storeId ?? null,
    location: item.location ?? null,
    amount: item.amount ?? null,
    price: item.price ?? null,
    priceUnit: item.priceUnit ?? null,
    priceUpdatedAt: item.priceUpdatedAt ?? null,
    variant: item.variant ?? null,
  };
}

export function receiptPayload(receipt) {
  return {
    v: PAYLOAD_VERSION,
    id: receipt.id,
    listId: receipt.listId ?? DEFAULT_LIST_ID,
    storeName: receipt.storeName ?? '',
    purchasedAt: receipt.purchasedAt,
    total: receipt.total ?? null,
    currency: receipt.currency ?? '$',
    photoPath: receipt.photoPath ?? null,
    createdAt: receipt.createdAt,
    updatedAt: receipt.updatedAt,
    deletedAt: receipt.deletedAt ?? null,
  };
}

export function linePayload(line) {
  return {
    v: PAYLOAD_VERSION,
    id: line.id,
    listId: line.listId ?? DEFAULT_LIST_ID,
    receiptId: line.receiptId,
    productKey: line.productKey,
    displayName: line.displayName,
    sourceText: line.sourceText ?? null,
    quantity: line.quantity ?? 1,
    unitPrice: line.unitPrice,
    lineTotal: line.lineTotal,
    variant: line.variant ?? null,
    priceUnit: line.priceUnit ?? null,
    matchedItemId: line.matchedItemId ?? null,
    createdAt: line.createdAt,
    updatedAt: line.updatedAt,
    deletedAt: line.deletedAt ?? null,
  };
}

export function storePayload(store) {
  return {
    v: PAYLOAD_VERSION,
    id: store.id,
    listId: store.listId ?? DEFAULT_LIST_ID,
    name: store.name,
    createdAt: store.createdAt,
    updatedAt: store.updatedAt,
    deletedAt: store.deletedAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Materialised state: ops applied last-write-wins per entity, ties to the
// incoming op (SyncPayloads.shouldApply), tombstones kept so a stale op for a
// deleted row cannot resurrect it.
// ---------------------------------------------------------------------------

export function emptyState() {
  return { seq: 0, items: new Map(), stores: new Map(), receipts: new Map(), lines: new Map() };
}

export function applyOp(state, op) {
  let row;
  let map;
  try {
    if (op.entity === 'item') { row = itemFromPayload(op.payload); map = state.items; }
    else if (op.entity === 'store') { row = storeFromPayload(op.payload); map = state.stores; }
    else if (op.entity === 'receipt') { row = receiptFromPayload(op.payload); map = state.receipts; }
    else if (op.entity === 'line') { row = lineFromPayload(op.payload); map = state.lines; }
    else return false;
  } catch {
    return false;
  }
  const local = map.get(row.id);
  if (op.entity === 'item') {
    if (row.price == null) {
      row.priceUpdatedAt = null;
    } else if (row.priceUpdatedAt == null) {
      // App payloads carry no stamp, and moves bump updatedAt without touching
      // the price — so infer: a price first seen or changed stamps at that op,
      // an unchanged price keeps its stamp across any number of moves.
      row.priceUpdatedAt = local && local.price === row.price ? local.priceUpdatedAt : row.updatedAt;
    }
  }
  if (!local || row.updatedAt >= local.updatedAt) {
    map.set(row.id, row);
    return true;
  }
  return false;
}

export function materialize(ops, state = emptyState()) {
  for (const op of ops) applyOp(state, op);
  return state;
}

// ---------------------------------------------------------------------------
// Relay client: join (or reuse a member token), pull, push.
// ---------------------------------------------------------------------------

export class RelayClient {
  constructor({ baseUrl, code, token = null, memberName = 'Voice assistant', stateFile = null, fetchImpl = fetch }) {
    if (!baseUrl) throw new Error('THE_LIST_SERVER_URL is not set (the sync relay address, e.g. https://lists.example.com).');
    if (!code) throw new Error('THE_LIST_CODE is not set (the 8-character shared-list code from the app).');
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.code = String(code).trim().toUpperCase();
    this.memberName = memberName;
    this.stateFile = stateFile;
    this.fetchImpl = fetchImpl;
    this.state = emptyState();

    let saved = null;
    if (stateFile && existsSync(stateFile)) {
      try { saved = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { saved = null; }
    }
    this.token = token || (saved && saved.code === this.code ? saved.token : null) || null;
    this.deviceId = (saved && saved.code === this.code && saved.deviceId) || `mcp-${randomUUID()}`;
  }

  persist() {
    if (!this.stateFile || !this.token) return;
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true });
      writeFileSync(this.stateFile, JSON.stringify({ code: this.code, token: this.token, deviceId: this.deviceId }, null, 2) + '\n', { mode: 0o600 });
    } catch { /* a token we cannot persist just means joining again next start */ }
  }

  async request(method, path, { token = null, body = null } = {}) {
    const res = await this.fetchImpl(this.baseUrl + path, {
      method,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TheList-MCP',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text().catch(() => '');
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(json.error ? `sync relay: ${json.error} (HTTP ${res.status})` : `sync relay returned HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  async authenticate() {
    if (this.token) return;
    const joined = await this.request('POST', `/v1/lists/${this.code}/join`, {
      body: { memberName: this.memberName },
    });
    this.token = joined.token;
    this.persist();
  }

  async withTokenRetry(fn) {
    await this.authenticate();
    try {
      return await fn(this.token);
    } catch (err) {
      if (err.status !== 401) throw err;
      this.token = null; // revoked or rotated: join afresh with the list code
      await this.authenticate();
      return fn(this.token);
    }
  }

  async refresh() {
    await this.withTokenRetry(async (token) => {
      for (;;) {
        const page = await this.request('GET', `/v1/lists/${this.code}/ops?since=${this.state.seq}`, { token });
        for (const op of page.ops ?? []) applyOp(this.state, op);
        this.state.seq = Number(page.seq ?? this.state.seq) || 0;
        if (!page.ops || page.ops.length < MAX_PULL) return;
      }
    });
    return this.state;
  }

  async push(ops) {
    if (!ops.length) return;
    await this.withTokenRetry(async (token) => {
      for (let i = 0; i < ops.length; i += MAX_OPS_PER_PUSH) {
        const chunk = ops.slice(i, i + MAX_OPS_PER_PUSH);
        const res = await this.request('POST', `/v1/lists/${this.code}/ops`, {
          token,
          body: { deviceId: this.deviceId, ops: chunk },
        });
        this.state.seq = Number(res.seq ?? this.state.seq) || this.state.seq;
        for (const op of chunk) applyOp(this.state, op);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Views over the materialised state, in the app's own vocabulary:
// to buy (on list, not picked up), basket (picked up), shelf (put away).
// ---------------------------------------------------------------------------

export const isActive = (item) => Boolean(item.onList) && !item.completedAt;
export const isBasket = (item) => Boolean(item.onList) && Boolean(item.completedAt);
export const isShelf = (item) => !item.onList;

export function liveItems(state) {
  return [...state.items.values()].filter((i) => !i.deletedAt && i.listId === DEFAULT_LIST_ID);
}

export function liveStores(state) {
  return [...state.stores.values()].filter((s) => !s.deletedAt && s.listId === DEFAULT_LIST_ID);
}

/**
 * The order you walk a shop in, mirroring groupByLocation in the app: groups by
 * the aisle each row lives in (case-insensitive label order), rows with no
 * aisle last, createdAt order inside a group (the DAO's active-list order).
 */
export function walkOrder(items) {
  const byLocation = new Map();
  for (const item of items) {
    const label = item.location?.trim() ? item.location.trim() : null;
    if (!byLocation.has(label)) byLocation.set(label, []);
    byLocation.get(label).push(item);
  }
  const named = [...byLocation.keys()].filter((k) => k !== null).sort((a, b) => {
    const x = a.toLowerCase(); const y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
  });
  const out = [];
  for (const label of named) out.push(...byLocation.get(label));
  out.push(...(byLocation.get(null) ?? []));
  return out;
}

// ---------------------------------------------------------------------------
// Typical-layout hints, only for rows that carry no shop/aisle yet. Once a row
// says where it lives, that is the answer; this is a guess labelled as one,
// the same trade the first standalone MCP made.
// ---------------------------------------------------------------------------

const LOCATION_RULES = [
  { label: 'Produce — front of the store', keywords: ['banana', 'apple', 'orange', 'grape', 'strawberr', 'blueberr', 'raspberr', 'avocado', 'lettuce', 'spinach', 'kale', 'tomato', 'cucumber', 'bell pepper', 'onion', 'potato', 'carrot', 'celery', 'cilantro', 'parsley', 'lemon', 'lime', 'eggplant', 'zucchini', 'mushroom', 'melon', 'peach', 'pear', 'mango', 'pineapple'] },
  { label: 'Bakery — front/side of the store near the entrance', keywords: ['bread', 'bagel', 'croissant', 'muffin', 'cake', 'buns', 'tortilla', 'bakery', 'donut'] },
  { label: 'Meat & Seafood — back wall, usually next to Dairy', keywords: ['chicken', 'ground beef', 'beef', 'steak', 'pork', 'bacon', 'sausage', 'salmon', 'shrimp', 'seafood', 'tilapia', 'meatball'] },
  { label: 'Dairy — back wall of the store', keywords: ['milk', 'egg', 'cheese', 'yogurt', 'butter', 'cream', 'cottage cheese', 'sour cream', 'half and half'] },
  { label: 'Frozen Foods — freezer cases along the back/side wall near Dairy', keywords: ['frozen', 'ice cream', 'gelato', 'popsicle', 'pizza roll'] },
  { label: 'Breakfast / Cereal aisle', keywords: ['cereal', 'oatmeal', 'pancake', 'granola'] },
  { label: 'Pantry — Pasta, Rice & Canned Foods aisle', keywords: ['pasta', 'spaghetti', 'macaroni', 'rice', 'canned', 'soup'] },
  { label: 'Pantry — Condiments, Spices & Baking aisle', keywords: ['ketchup', 'mustard', 'mayo', 'salsa', 'sauce', 'dressing', 'peanut butter', 'jelly', 'jam', 'honey', 'syrup', 'olive oil', 'vinegar', 'flour', 'sugar', 'spice', 'seasoning'] },
  { label: 'Snacks aisle', keywords: ['chips', 'cracker', 'pretzel', 'popcorn', 'trail mix'] },
  { label: 'Beverages aisle', keywords: ['coffee', 'juice', 'soda', 'cola', 'sparkling water', 'lemonade', 'beer', 'wine'] },
  { label: 'Household — Cleaning & Paper Goods aisle', keywords: ['detergent', 'laundry', 'dish soap', 'dishwasher', 'trash bag', 'paper towel', 'toilet paper', 'cleaner', 'bleach', 'sponge', 'aluminum foil'] },
  { label: 'Health & Beauty / Personal Care aisle', keywords: ['shampoo', 'soap', 'toothpaste', 'toothbrush', 'deodorant', 'lotion', 'sunscreen'] },
  { label: 'Pharmacy / Vitamins — near the front, by Health & Beauty', keywords: ['pharmacy', 'prescription', 'vitamin', 'ibuprofen', 'allergy', 'medicine', 'bandage'] },
];

export function inferLocation(name) {
  const lower = ` ${String(name).toLowerCase()} `;
  let best = null;
  for (const rule of LOCATION_RULES) {
    for (const kw of rule.keywords) {
      if (lower.includes(kw) && (!best || kw.length > best.kw.length)) best = { kw, rule };
    }
  }
  return best ? best.rule.label : null;
}

// ---------------------------------------------------------------------------
// Price history identity: ItemMatcher.productKey + Pricing.historyKey,
// ported so "last paid" rolls up the same way the app rolls it up.
// ---------------------------------------------------------------------------

const HISTORY_NOISE = new Set([
  'the', 'fresh', 'large', 'small', 'medium', 'each', 'organic', 'pack', 'tin',
  'bottle', 'bag', 'box', 'of', 'and', 'free', 'range', 'finest', 'own', 'brand',
  'value', 'family', 'size', 'kg', 'g', 'ml', 'l', 'pk', 'x', 'ea', 'single',
  'double', 'premium', 'classic', 'original', 'new',
]);

export function itemMatcherProductKey(name) {
  const tokens = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !HISTORY_NOISE.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t));
  const distinct = [...new Set(tokens)].sort();
  return distinct.length ? distinct.join('-') : String(name ?? '').toLowerCase().trim();
}

export function historyKeyOf(productKey, variant) {
  const trimmed = (variant ?? '').trim().toLowerCase();
  return trimmed ? `${productKey}|${trimmed}` : productKey;
}

/**
 * The most recent priced purchase for a row, from receipt lines: matched to
 * the row directly, or rolling up under the same history identity the app
 * uses (product key + type). Newest purchase wins, as in the price summary.
 */
export function lastPurchaseFor(state, item) {
  const wanted = historyKeyOf(itemMatcherProductKey(item.name), effectiveType(item));
  let best = null;
  for (const line of state.lines.values()) {
    if (line.deletedAt || line.listId !== DEFAULT_LIST_ID) continue;
    const matches = line.matchedItemId === item.id
      || historyKeyOf(line.productKey, line.variant) === wanted;
    if (!matches) continue;
    const receipt = state.receipts.get(line.receiptId);
    if (!receipt || receipt.deletedAt) continue;
    const candidate = {
      price: line.unitPrice,
      unit: line.priceUnit,
      at: receipt.purchasedAt,
      store: receipt.storeName || null,
      lineUpdatedAt: line.updatedAt,
    };
    if (!best || candidate.at > best.at || (candidate.at === best.at && candidate.lineUpdatedAt > best.lineUpdatedAt)) {
      best = candidate;
    }
  }
  if (!best) return null;
  const { lineUpdatedAt, ...rest } = best;
  return rest;
}
