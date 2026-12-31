// List operations behind the MCP tools, in the app's own vocabulary:
// to buy -> basket ("got it") -> shelf (put away / finish shop), with a
// shop and an aisle on each row saying where it lives. Every mutation is a
// full-entity op pushed through the relay, so the phones converge on it
// within one sync cycle; conflicts stay last-write-wins on updatedAt.
//
// State moves mirror ItemRepository: complete() sets completedAt, putAway()
// clears onList and leaves completedAt alone, clearBasket() (finish shop)
// does the same for the whole basket, bringBack() revives a shelf row.

import { randomUUID } from 'node:crypto';
import {
  DEFAULT_LIST_ID, effectiveType, inferLocation, isActive, isBasket, isShelf,
  itemMatcherProductKey, itemPayload, lastPurchaseFor, linePayload, liveItems,
  liveStores, nameKey, parseNameType, productKey, productKeyOfRaw,
  receiptPayload, storePayload, walkOrder,
} from './client.js';

const DAY_MS = 86_400_000;

function itemLabel(item) {
  const type = effectiveType(item);
  return `${item.amount ? `${item.amount} ` : ''}${item.name}${type ? ` (${type})` : ''}`;
}

function resolveWhere(item, storesById) {
  const store = item.storeId ? storesById.get(item.storeId) : null;
  if (store && item.location) {
    return { speech: `${store.name}, ${item.location}`, data: { store: store.name, aisle: item.location, source: 'saved' } };
  }
  if (store) {
    return { speech: `${store.name} (no aisle saved yet)`, data: { store: store.name, aisle: null, source: 'saved' } };
  }
  if (item.location) {
    return { speech: item.location, data: { store: null, aisle: item.location, source: 'saved' } };
  }
  const hint = inferLocation(item.name);
  if (hint) {
    return { speech: `${hint} (typical Walmart layout — nothing saved on this row yet)`, data: { store: null, aisle: null, hint, source: 'typical' } };
  }
  return { speech: null, data: { store: null, aisle: null, source: null } };
}

function nextSpeech(item, storesById, service, state) {
  const where = resolveWhere(item, storesById);
  const find = where.speech
    ? ` Find it: ${where.speech}.`
    : " I don't know where that is yet — tell me where you find it (\"aisle 14\", \"dairy at the back\") and I'll save it on the row.";
  const price = service ? ` ${service.priceAdviceText(item, state, { forNext: true })}` : '';
  return `Next: ${itemLabel(item)}.${find}${price} Say 'got it' when it's in the cart.`;
}

function ageText(ageDays) {
  if (ageDays == null) return null;
  if (ageDays < 1) return 'today';
  if (ageDays < 14) return `${ageDays} day${ageDays === 1 ? '' : 's'} ago`;
  if (ageDays < 35) {
    const weeks = Math.round(ageDays / 7);
    return `${weeks} week${weeks === 1 ? '' : 's'} ago`;
  }
  const months = Math.max(1, Math.round(ageDays / 30));
  return `${months} month${months === 1 ? '' : 's'} ago`;
}

function findItem(items, query) {
  if (!query) return { item: null, ambiguous: [] };
  const wanted = productKeyOfRaw(query);
  const exact = items.filter((i) => productKey(i.name, i.variant) === wanted);
  if (exact.length === 1) return { item: exact[0], ambiguous: [] };
  if (exact.length > 1) {
    const sorted = [...exact].sort((a, b) => b.updatedAt - a.updatedAt);
    // Rows that read identically can't be told apart by voice — asking would
    // stall the shop for nothing, so the most recently edited one answers,
    // the same tiebreak the app's add uses. Genuinely different rows (types,
    // amounts) stay ambiguous and get asked about.
    if (sorted.every((i) => itemLabel(i) === itemLabel(sorted[0]))) {
      return { item: sorted[0], ambiguous: [] };
    }
    return { item: null, ambiguous: sorted };
  }
  const q = nameKey(query);
  const scored = items.map((item) => {
    const name = nameKey(item.name);
    const variant = nameKey(effectiveType(item) ?? '');
    const whole = `${name} ${variant}`.trim();
    let score = -1;
    if (whole === q) score = 100;
    else if (name === q) score = 90;
    else if (name.startsWith(q)) score = 70;
    else if (whole.includes(q) || q.includes(whole)) score = 60;
    else {
      const qt = new Set(q.split(' '));
      const overlap = whole.split(' ').filter((t) => t && qt.has(t)).length;
      if (overlap > 0) score = overlap * 10;
    }
    return { item, score };
  }).filter((s) => s.score >= 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return { item: null, ambiguous: [] };
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    const tied = scored.filter((s) => s.score === scored[0].score).map((s) => s.item)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (tied.every((i) => itemLabel(i) === itemLabel(tied[0]))) {
      return { item: tied[0], ambiguous: [] };
    }
    return { item: null, ambiguous: tied };
  }
  return { item: scored[0].item, ambiguous: [] };
}

/**
 * The nearest rows to what was said, for "did you mean…?" — scored on shared
 * name/type tokens and prefix overlap, the loose end of the same matching
 * findItem uses strictly. Labels only; deduped, best first.
 */
function suggestionsFor(items, query, limit = 3) {
  const q = nameKey(query);
  const qTokens = new Set(q.split(' ').filter(Boolean));
  const scored = items.map((item) => {
    const name = nameKey(item.name);
    const whole = `${name} ${nameKey(effectiveType(item) ?? '')}`.trim();
    let score = 0;
    if (name.startsWith(q) || q.startsWith(name)) score += 2;
    if (whole.includes(q)) score += 2;
    score += whole.split(' ').filter((t) => t && qTokens.has(t)).length;
    return { item, score };
  }).filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt);
  const labels = [];
  for (const { item } of scored) {
    const label = itemLabel(item);
    if (!labels.includes(label)) labels.push(label);
    if (labels.length >= limit) break;
  }
  return labels;
}

function statusText(item) {
  return isActive(item) ? 'still to buy' : isBasket(item) ? 'in the basket' : 'on the shelf';
}

/**
 * Rows a bare add might be colliding with: the same product under any type,
 * or a near-identical name. Ranked to-buy first, then most recently edited.
 */
function clarificationCandidates(items, baseName) {
  const baseKey = nameKey(baseName);
  const rank = (i) => (isActive(i) ? 0 : isBasket(i) ? 1 : 2);
  const sameBase = items.filter((i) => nameKey(parseNameType(i.name).name) === baseKey);
  const nearName = items.filter((i) => {
    if (sameBase.includes(i)) return false;
    const nk = nameKey(i.name);
    return nk.startsWith(baseKey) || baseKey.startsWith(nk);
  });
  return [...sameBase, ...nearName]
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
    .slice(0, 4);
}

function requireItem(items, query, stateLabel) {
  const { item, ambiguous } = findItem(items, query);
  if (ambiguous.length) {
    throw new Error(`"${query}" matches more than one row: ${ambiguous.map((i) => itemLabel(i)).join(', ')}. Say which one (with its type if it has one).`);
  }
  if (!item) {
    const suggestions = suggestionsFor(items, query);
    throw new Error(suggestions.length
      ? `No ${stateLabel}row matching "${query}" — did you mean ${suggestions.join(' or ')}? Say the full name, with its type if it has one.`
      : `No ${stateLabel}row matching "${query}", and nothing similar on the list. Check the name, or add it first with add_item.`);
  }
  return item;
}

export class ShoppingListService {
  constructor(client, { priceStaleDays = 45, currency = '$' } = {}) {
    this.client = client;
    this.priceStaleDays = priceStaleDays;
    this.currency = currency;
  }

  async snapshot() {
    const state = await this.client.refresh();
    const stores = liveStores(state);
    return {
      state,
      items: liveItems(state),
      stores,
      storesById: new Map(stores.map((s) => [s.id, s])),
    };
  }

  fmtPrice(price, unit) {
    return `${this.currency}${Number(price).toFixed(2)}${unit ? ` per ${unit}` : ''}`;
  }

  /**
   * What is known about a row's price and how fresh it is. Freshness is the
   * newest of the row's own price stamp (explicit or inferred in applyOp)
   * and its last recorded purchase — a price the shopper keeps paying is a
   * price being confirmed by the till, not one going stale.
   */
  priceInfo(item, state, now = Date.now()) {
    const lastPaid = state ? lastPurchaseFor(state, item) : null;
    const stamps = [item.priceUpdatedAt, lastPaid?.at].filter((v) => typeof v === 'number' && v > 0);
    const updatedAt = stamps.length ? Math.max(...stamps) : null;
    const ageDays = updatedAt ? Math.max(0, Math.floor((now - updatedAt) / DAY_MS)) : null;
    return {
      price: item.price ?? null,
      unit: item.priceUnit ?? null,
      updated_at: updatedAt,
      age_days: ageDays,
      stale: item.price != null && (ageDays == null || ageDays > this.priceStaleDays),
      last_paid: lastPaid,
    };
  }

  priceAdviceText(item, state, { forNext = false } = {}) {
    const info = this.priceInfo(item, state);
    if (info.price != null) {
      if (info.stale) {
        const age = ageText(info.age_days);
        return `Saved price ${this.fmtPrice(info.price, info.unit)}${age ? `, last updated ${age}` : ''} — worth confirming${forNext ? ' when you pick it up' : ''}.`;
      }
      return `Saved price ${this.fmtPrice(info.price, info.unit)}.`;
    }
    if (info.last_paid) {
      const age = ageText(info.age_days);
      return `No price saved yet — last paid ${this.fmtPrice(info.last_paid.price, info.last_paid.unit)}${age ? ` ${age}` : ''}${info.last_paid.store ? ` at ${info.last_paid.store}` : ''}.`;
    }
    return forNext ? 'No price saved yet.' : 'No price saved yet.';
  }

  /**
   * The questions a pick-up earns, in one breath: a missing price, a stale
   * one to confirm (the app asks at every swipe; the MCP asks when the saved
   * figure is old enough to be a guess), and wherever the row doesn't yet
   * say. Null when the row knows its price and its place.
   */
  pickupQuestions(item, state, storesById, { priceJustGiven = false } = {}) {
    const parts = [];
    const info = this.priceInfo(item, state);
    if (!priceJustGiven && item.price == null) {
      parts.push(info.last_paid
        ? `what did it cost (last paid ${this.fmtPrice(info.last_paid.price, info.last_paid.unit)})?`
        : 'what did it cost?');
    } else if (!priceJustGiven && info.stale) {
      const age = ageText(info.age_days);
      parts.push(`its saved price is ${this.fmtPrice(info.price, info.unit)}${age ? ` from ${age}` : ''} — still right?`);
    }
    const store = item.storeId ? storesById?.get(item.storeId) : null;
    if (!item.storeId && !item.location) {
      parts.push('where was it — which shop and aisle?');
    } else if (!item.location) {
      parts.push(`which aisle was it in${store ? ` at ${store.name}` : ''}?`);
    } else if (!item.storeId) {
      parts.push('which shop was that in?');
    }
    if (!parts.length) return null;
    return `Quick one${parts.length > 1 ? 's' : ''}: ${parts.join(' ')} I'll save what you tell me.`;
  }

  /**
   * One typed price as the app records it (ReceiptRepository.recordPrices):
   * a receipt at this shop now, one line for the item. Only called for a
   * price that is new or changed — confirming the same figure is not a
   * second purchase, in the app's history or here.
   */
  purchaseOps(item, price, priceUnit, storeName, now) {
    const receipt = {
      id: randomUUID(),
      listId: DEFAULT_LIST_ID,
      storeName: (storeName ?? '').trim(),
      purchasedAt: now,
      total: null,
      currency: this.currency,
      photoPath: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    const line = {
      id: randomUUID(),
      listId: DEFAULT_LIST_ID,
      receiptId: receipt.id,
      productKey: itemMatcherProductKey(item.name),
      displayName: item.name,
      sourceText: null,
      quantity: 1,
      unitPrice: price,
      lineTotal: price,
      variant: effectiveType(item),
      priceUnit: priceUnit ?? null,
      matchedItemId: item.id,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    return { receipt, line };
  }

  storeNameOf(item, storesById) {
    const store = item.storeId ? storesById?.get(item.storeId) : null;
    return store ? store.name : null;
  }

  activeInWalkOrder(items, storeName) {
    const active = items.filter(isActive).sort((a, b) => a.createdAt - b.createdAt);
    const scoped = storeName
      ? active.filter((i) => {
          const store = i.storeId ? this._storesById?.get(i.storeId) : null;
          return store && nameKey(store.name) === nameKey(storeName);
        })
      : active;
    return walkOrder(scoped);
  }

  // snapshot() stashes the store map where activeInWalkOrder can scope by name.
  async scopedSnapshot(storeName) {
    const snap = await this.snapshot();
    this._storesById = snap.storesById;
    snap.active = this.activeInWalkOrder(snap.items, storeName);
    return snap;
  }

  async commit({ items = [], stores = [], receipts = [], lines = [] }) {
    const ops = [];
    for (const store of stores) {
      ops.push({ id: randomUUID(), entity: 'store', entityId: store.id, payload: JSON.stringify(storePayload(store)), updatedAt: store.updatedAt });
    }
    for (const receipt of receipts) {
      ops.push({ id: randomUUID(), entity: 'receipt', entityId: receipt.id, payload: JSON.stringify(receiptPayload(receipt)), updatedAt: receipt.updatedAt });
    }
    for (const line of lines) {
      ops.push({ id: randomUUID(), entity: 'line', entityId: line.id, payload: JSON.stringify(linePayload(line)), updatedAt: line.updatedAt });
    }
    for (const item of items) {
      ops.push({ id: randomUUID(), entity: 'item', entityId: item.id, payload: JSON.stringify(itemPayload(item)), updatedAt: item.updatedAt });
    }
    if (ops.length) await this.client.push(ops);
  }

  /** Existing shop by name (case/space-insensitive, like StoreDao.findByName), or a new one to push. */
  resolveStore(stores, name, now) {
    const trimmed = String(name).trim();
    if (!trimmed) return { store: null, created: null };
    const existing = stores.find((s) => nameKey(s.name) === nameKey(trimmed));
    if (existing) return { store: existing, created: null };
    const created = { id: randomUUID(), listId: DEFAULT_LIST_ID, name: trimmed, createdAt: now, updatedAt: now, deletedAt: null };
    return { store: created, created };
  }

  withDetails(item, { amount, aisle, storeRow }, now) {
    const updated = { ...item, updatedAt: now };
    if (amount !== undefined) updated.amount = amount?.trim() ? String(amount).trim() : null;
    if (aisle !== undefined) updated.location = aisle?.trim() ? String(aisle).trim() : null;
    if (storeRow !== undefined) updated.storeId = storeRow ? storeRow.id : null;
    return updated;
  }

  summarize(items) {
    const toBuy = items.filter(isActive).length;
    const basket = items.filter(isBasket).length;
    const shelf = items.filter(isShelf).length;
    return `${toBuy} to buy, ${basket} in the basket, ${shelf} on the shelf.`;
  }

  async getList({ includeDone = false } = {}) {
    const snap = await this.scopedSnapshot(undefined);
    const toBuy = snap.active;
    const lines = toBuy.length
      ? toBuy.map((item, idx) => {
          const where = resolveWhere(item, snap.storesById).speech;
          const info = this.priceInfo(item, snap.state);
          const priceBit = info.price != null
            ? `${this.fmtPrice(info.price, info.unit)}${info.stale ? ` (saved ${ageText(info.age_days) ?? 'a while ago'})` : ''}`
            : info.last_paid
              ? `last paid ${this.fmtPrice(info.last_paid.price, info.last_paid.unit)}`
              : '';
          return `${idx + 1}. ${itemLabel(item)}${where ? ` — ${where}` : ''}${priceBit ? ` · ${priceBit}` : ''}`;
        })
      : ['Nothing left to buy.'];
    let text = `To buy (${this.summarize(snap.items)})\n${lines.join('\n')}`;
    if (includeDone) {
      const basket = snap.items.filter(isBasket).sort((a, b) => b.completedAt - a.completedAt);
      if (basket.length) text += `\n\nBasket:\n${basket.map((i) => `- ${itemLabel(i)}`).join('\n')}`;
      const shelf = snap.items.filter(isShelf);
      if (shelf.length) text += `\n\nShelf (say a name to put it back on the list):\n${shelf.map((i) => `- ${itemLabel(i)}`).join('\n')}`;
    }
    if (snap.stores.length) text += `\n\nShops: ${snap.stores.map((s) => s.name).join(', ')}`;
    return {
      text,
      data: {
        to_buy: toBuy.map((i) => {
          const info = this.priceInfo(i, snap.state);
          return {
            name: i.name, type: effectiveType(i), amount: i.amount,
            ...resolveWhere(i, snap.storesById).data,
            price: info.price, unit: info.unit, price_updated_at: info.updated_at,
            age_days: info.age_days, stale: info.stale, last_paid: info.last_paid,
          };
        }),
        basket: snap.items.filter(isBasket).map((i) => i.name),
        shelf: snap.items.filter(isShelf).map((i) => i.name),
        stores: snap.stores.map((s) => s.name),
      },
    };
  }

  async getNext({ store } = {}) {
    const snap = await this.scopedSnapshot(store);
    const [next] = snap.active;
    if (!next) {
      const scope = store ? ` for ${store}` : '';
      return { text: `That's everything${scope}. ${this.summarize(snap.items)}`, data: { next: null } };
    }
    const info = this.priceInfo(next, snap.state);
    return {
      text: nextSpeech(next, snap.storesById, this, snap.state),
      data: {
        next: {
          name: next.name, type: effectiveType(next), amount: next.amount,
          ...resolveWhere(next, snap.storesById).data,
          price: info.price, unit: info.unit, price_updated_at: info.updated_at,
          age_days: info.age_days, stale: info.stale, last_paid: info.last_paid,
        },
      },
    };
  }

  async markInCart({ name, store, price, priceUnit } = {}) {
    const snap = await this.scopedSnapshot(store);
    const active = snap.active;
    let item = null;
    let fromShelf = false;
    if (name) {
      // A named pick-up is taken wherever the row lives and in whatever order:
      // the shopper is holding the thing, so its turn in the walk order is
      // irrelevant, and the item it jumped ahead of simply stays next. The
      // search spans every shop — a name said aloud beats a scope param.
      const { item: found, ambiguous } = findItem(snap.items, name);
      if (ambiguous.length) {
        throw new Error(`"${name}" matches more than one row: ${ambiguous.map((i) => itemLabel(i)).join(', ')}. Say which one (with its type if it has one).`);
      }
      if (!found) {
        const suggestions = suggestionsFor(snap.items, name);
        throw new Error(`"${name}" isn't on the list or the shelf${suggestions.length ? ` — did you mean ${suggestions.join(' or ')}?` : ''} I can't pick up what the list doesn't know. Say "add ${name} to the list" first if it's genuinely new.`);
      }
      if (isBasket(found)) {
        const [next] = active;
        const nextText = next ? ` ${nextSpeech(next, snap.storesById, this, snap.state)}` : " That's everything.";
        return {
          text: `${itemLabel(found)} is already in the basket.${nextText} ${this.summarize(snap.items)}`,
          data: { picked: null, already: true, next: next ? next.name : null },
        };
      }
      item = found;
      fromShelf = isShelf(found);
    } else {
      item = active[0];
    }
    if (!item) return { text: `Nothing left to pick up. ${this.summarize(snap.items)}`, data: { picked: null, next: null } };
    const now = Date.now();
    const updated = { ...item, onList: true, completedAt: now, updatedAt: now };
    const priceJustGiven = price !== undefined && price !== null;
    let purchase = null;
    if (priceJustGiven) {
      updated.price = Number(price);
      updated.priceUpdatedAt = now;
      if (priceUnit !== undefined) updated.priceUnit = priceUnit ? String(priceUnit) : null;
      // A stated price that differs from the saved one is a price paid: record
      // it in the history, as the app's price prompt does. Restating the saved
      // figure is a confirmation, not another purchase.
      if (item.price == null || Number(price) !== item.price) {
        purchase = this.purchaseOps(item, Number(price), updated.priceUnit, this.storeNameOf(item, snap.storesById), now);
      }
    }
    await this.commit({
      items: [updated],
      receipts: purchase ? [purchase.receipt] : [],
      lines: purchase ? [purchase.line] : [],
    });
    item.completedAt = now; // keep the snapshot honest for the summary below
    item.onList = true;
    const questions = this.pickupQuestions(item, snap.state, snap.storesById, { priceJustGiven });
    const remaining = active.filter((i) => i.id !== item.id);
    const [next] = remaining;
    const head = `Got it — ${itemLabel(updated)} is in the basket.${fromShelf ? ' It was on the shelf — bought now.' : ''}${questions ? ` ${questions}` : ''}`;
    const text = next
      ? `${head} ${nextSpeech(next, snap.storesById, this, snap.state)} ${this.summarize(snap.items)}`
      : `${head} That's everything. ${this.summarize(snap.items)}`;
    return { text, data: { picked: itemLabel(updated), price: updated.price ?? null, from_shelf: fromShelf, next: next ? next.name : null } };
  }

  async skipItem({ name, store } = {}) {
    const snap = await this.scopedSnapshot(store);
    const item = name ? requireItem(snap.active, name, 'to-buy ') : snap.active[0];
    if (!item) return { text: `Nothing left to skip. ${this.summarize(snap.items)}`, data: { skipped: null, next: null } };
    const now = Date.now();
    const updated = { ...item, onList: false, updatedAt: now };
    await this.commit({ items: [updated] });
    // putAway leaves completedAt alone; an active row has none, so this is just the shelf move.
    const [next] = snap.active.filter((i) => i.id !== item.id);
    const text = next
      ? `Put ${itemLabel(item)} away on the shelf. ${nextSpeech(next, snap.storesById, this, snap.state)}`
      : `Put ${itemLabel(item)} away on the shelf. That's everything to buy. ${this.summarize(snap.items)}`;
    return { text, data: { skipped: itemLabel(item), next: next ? next.name : null } };
  }

  async putBack({ name } = {}) {
    const snap = await this.scopedSnapshot(undefined);
    const parked = snap.items.filter((i) => isBasket(i) || isShelf(i));
    let item;
    if (name) {
      item = requireItem(parked, name, 'basket or shelf ');
    } else {
      item = [...parked].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!item) throw new Error('Nothing is in the basket or on the shelf to put back.');
    }
    const wasShelf = isShelf(item);
    const now = Date.now();
    const updated = { ...item, onList: true, completedAt: null, updatedAt: now };
    await this.commit({ items: [updated] });
    return {
      text: `${itemLabel(item)} is back on the list${wasShelf ? ' (from the shelf)' : ''}. ${nextSpeech(updated, snap.storesById, this, snap.state)}`,
      data: { restored: itemLabel(item) },
    };
  }

  async addItem({ name, type, amount, store, aisle, price, priceUnit, confirmNew } = {}) {
    if (!name || !String(name).trim()) throw new Error('add_item needs a name.');
    const snap = await this.scopedSnapshot(undefined);
    const now = Date.now();
    const parsed = parseNameType(name);
    const finalType = type !== undefined ? (type?.trim() ? String(type).trim() : null) : parsed.type;

    // Same identity rule as ItemRepository.add: name + type together, most
    // recently edited live row answers for the product.
    const wanted = productKey(parsed.name, finalType);
    const existing = snap.items
      .filter((i) => productKey(i.name, i.variant) === wanted)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];

    const wantsDetails = amount !== undefined || aisle !== undefined || store !== undefined || price !== undefined;
    let storeRow;
    let createdStore = null;
    if (store) {
      ({ store: storeRow, created: createdStore } = this.resolveStore(snap.stores, store, now));
    }

    if (existing && isActive(existing)) {
      if (!wantsDetails) {
        return { text: `${itemLabel(existing)} is already on the list.`, data: { outcome: 'already_listed', item: itemLabel(existing) } };
      }
      const updated = this.withDetails(existing, { amount, aisle, storeRow }, now);
      if (price !== undefined && price !== null) {
        updated.price = Number(price);
        updated.priceUpdatedAt = now;
        if (priceUnit !== undefined) updated.priceUnit = priceUnit ? String(priceUnit) : null;
      }
      await this.commit({ items: [updated], stores: createdStore ? [createdStore] : [] });
      return { text: `Already on the list: ${itemLabel(updated)} — details updated.`, data: { outcome: 'already_listed', item: itemLabel(updated) } };
    }

    if (existing) {
      const revived = this.withDetails(
        { ...existing, onList: true, completedAt: null },
        { amount, aisle, storeRow },
        now,
      );
      if (price !== undefined && price !== null) {
        revived.price = Number(price);
        revived.priceUpdatedAt = now;
      }
      await this.commit({ items: [revived], stores: createdStore ? [createdStore] : [] });
      const where = resolveWhere(revived, snap.storesById).speech;
      return {
        text: `${itemLabel(revived)} is back on the list.${where ? ` ${where}.` : ''}`,
        data: { outcome: 'readded', item: itemLabel(revived) },
      };
    }

    // Nothing exact answers for this add. If the list already holds this
    // product under a type (or a near-identical name), a bare add would
    // silently double it — ask first, and create nothing until answered.
    // An explicit type (param or "Name / Type") already answered, as does
    // confirmNew for a deliberate plain row beside typed ones.
    if (finalType == null && !confirmNew) {
      const candidates = clarificationCandidates(snap.items, parsed.name);
      if (candidates.length) {
        const describe = candidates.map((i) => `${itemLabel(i)} — ${statusText(i)}`).join('; ');
        return {
          text: `Before I add "${parsed.name}": the list already has ${describe}. Is this one of those, a different type of ${parsed.name}, or plain ${parsed.name} with no type? Tell me the type, or say "add plain ${parsed.name}", and I'll record it accurately.`,
          data: {
            clarification_needed: true,
            name: parsed.name,
            candidates: candidates.map((i) => ({ label: itemLabel(i), status: statusText(i) })),
          },
        };
      }
    }

    const item = {
      id: randomUUID(),
      listId: DEFAULT_LIST_ID,
      name: parsed.name,
      variant: finalType,
      amount: amount?.trim() ? String(amount).trim() : null,
      storeId: storeRow ? storeRow.id : null,
      location: aisle?.trim() ? String(aisle).trim() : null,
      price: price !== undefined && price !== null ? Number(price) : null,
      priceUnit: priceUnit ? String(priceUnit) : null,
      // An expected price typed at add time is a fresh claim, not a purchase:
      // it stamps now but records no line.
      priceUpdatedAt: price !== undefined && price !== null ? now : null,
      onList: true,
      completedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.commit({ items: [item], stores: createdStore ? [createdStore] : [] });
    snap.storesById.set(item.storeId, storeRow);
    const where = resolveWhere(item, snap.storesById);
    const pos = walkOrder([...snap.items.filter(isActive), item]).findIndex((i) => i.id === item.id) + 1;
    return {
      text: `Added ${itemLabel(item)} to the list.${where.speech ? ` ${where.speech}.` : ''} It's ${pos} of ${snap.items.filter(isActive).length + 1} to buy.`,
      data: { outcome: 'added', item: itemLabel(item) },
    };
  }

  async removeItem({ name } = {}) {
    const snap = await this.scopedSnapshot(undefined);
    const item = requireItem(snap.items, name, '');
    const now = Date.now();
    await this.commit({ items: [{ ...item, deletedAt: now, updatedAt: now }] });
    return { text: `Removed ${itemLabel(item)} from the list for good. ${this.summarize(snap.items)}`, data: { removed: itemLabel(item) } };
  }

  async findLocation({ name } = {}) {
    const snap = await this.scopedSnapshot(undefined);
    const item = requireItem(snap.items, name, '');
    const where = resolveWhere(item, snap.storesById);
    const info = this.priceInfo(item, snap.state);
    const state = isActive(item) ? 'still to buy' : isBasket(item) ? 'in the basket' : 'on the shelf';
    const priceText = this.priceAdviceText(item, snap.state);
    if (!where.speech) {
      return {
        text: `I don't have a shop or aisle saved for ${itemLabel(item)}, and it's not a typical Walmart item I recognise. Tell me where you find it (for example "coffee, Walmart, aisle A6") and I'll save it on the row. ${priceText} It's ${state}.`,
        data: { item: itemLabel(item), where: where.data, status: state, price: info },
      };
    }
    return {
      text: `${itemLabel(item)}: ${where.speech}. ${priceText} It's ${state}.`,
      data: { item: itemLabel(item), where: where.data, status: state, price: info },
    };
  }

  /**
   * Save (or confirm, or clear) what a row costs. With no name, the price
   * belongs to the most recently picked-up row — the answer to the question
   * mark_item_in_cart asks at pick-up. A new figure is recorded in the price
   * history like the app's typed prices; confirming the saved figure only
   * refreshes its stamp, so the stale-price prompt backs off for a while.
   */
  async setItemPrice({ name, price, priceUnit, clear } = {}) {
    const snap = await this.scopedSnapshot(undefined);
    let item;
    if (name) {
      item = requireItem(snap.items, name, '');
    } else {
      item = snap.items.filter(isBasket).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!item) throw new Error('Nothing is in the basket to price — say which item the price is for.');
    }
    const now = Date.now();
    if (clear) {
      await this.commit({ items: [{ ...item, price: null, priceUnit: null, priceUpdatedAt: null, updatedAt: now }] });
      return { text: `Cleared the price for ${itemLabel(item)}.`, data: { item: itemLabel(item), price: null } };
    }
    const value = Number(price);
    if (price === undefined || price === null || !Number.isFinite(value) || value < 0) {
      throw new Error('set_item_price needs a price (or clear: true).');
    }
    const unit = priceUnit !== undefined ? (priceUnit ? String(priceUnit) : null) : (item.priceUnit ?? null);
    const confirmed = item.price != null && value === item.price;
    const updated = { ...item, price: value, priceUnit: unit, priceUpdatedAt: now, updatedAt: now };
    const purchase = confirmed
      ? null
      : this.purchaseOps(item, value, unit, this.storeNameOf(item, snap.storesById), now);
    await this.commit({
      items: [updated],
      receipts: purchase ? [purchase.receipt] : [],
      lines: purchase ? [purchase.line] : [],
    });
    const weeks = Math.max(1, Math.round(this.priceStaleDays / 7));
    let text = confirmed
      ? `Confirmed — ${this.fmtPrice(value, unit)} for ${itemLabel(item)} stays. I'll check again in about ${weeks} weeks.`
      : `Saved ${this.fmtPrice(value, unit)} for ${itemLabel(item)}.`;
    if (isBasket(updated)) {
      const [next] = snap.active.filter((i) => i.id !== item.id);
      if (next) text += ` ${nextSpeech(next, snap.storesById, this, snap.state)}`;
    }
    return {
      text,
      data: {
        item: itemLabel(item),
        price: { price: value, unit, updated_at: now, age_days: 0, stale: false, last_paid: this.priceInfo(item, snap.state).last_paid },
        confirmed,
        recorded: Boolean(purchase),
      },
    };
  }

  async setLocation({ name, store, aisle } = {}) {
    if (store === undefined && aisle === undefined) throw new Error('set_item_location needs a store and/or an aisle.');
    const snap = await this.scopedSnapshot(undefined);
    const item = requireItem(snap.items, name, '');
    const now = Date.now();
    let storeRow = undefined;
    let createdStore = null;
    if (store !== undefined) {
      if (store === null || !String(store).trim()) storeRow = null;
      else ({ store: storeRow, created: createdStore } = this.resolveStore(snap.stores, store, now));
    }
    const updated = this.withDetails(item, { aisle, storeRow }, now);
    await this.commit({ items: [updated], stores: createdStore ? [createdStore] : [] });
    if (createdStore) snap.storesById.set(createdStore.id, createdStore);
    const where = resolveWhere(updated, snap.storesById).speech;
    return {
      text: `Saved: ${itemLabel(updated)} lives at ${where}. That's where I'll send you next time.`,
      data: { item: itemLabel(updated), where: resolveWhere(updated, snap.storesById).data, store_created: Boolean(createdStore) },
    };
  }

  /** Finish shop, as the app's ⋮ menu does it: the whole basket goes back on the shelf. */
  async finishShop() {
    const snap = await this.scopedSnapshot(undefined);
    const basket = snap.items.filter(isBasket);
    if (!basket.length) {
      return { text: `The basket is empty — nothing to put away. ${this.summarize(snap.items)}`, data: { finished: 0 } };
    }
    const now = Date.now();
    await this.commit({ items: basket.map((i) => ({ ...i, onList: false, updatedAt: now })) });
    const stillToBuy = snap.items.filter(isActive).length;
    return {
      text: `Shop finished — ${basket.length} item(s) put away on the shelf for next time.${stillToBuy ? ` ${stillToBuy} still to buy.` : ''}`,
      data: { finished: basket.length },
    };
  }
}
