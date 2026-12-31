#!/usr/bin/env node
/**
 * The List MCP server: a voice assistant in-store reads and moves the same
 * shared list the Android app uses, through the sync relay (see ../server).
 *
 *   node index.js             stdio transport (local MCP clients)
 *   node index.js --http      HTTP transport on POST /mcp (phone assistants)
 *                             PORT=8787, optional THE_LIST_MCP_TOKEN bearer
 *
 * Config (env):
 *   THE_LIST_SERVER_URL   relay address, e.g. https://lists.example.com
 *   THE_LIST_CODE         the shared list's 8-character code
 *   THE_LIST_TOKEN        member token (optional: joins with the code and
 *                         remembers the token in THE_LIST_STATE_FILE)
 *   THE_LIST_STATE_FILE   where the joined token is kept (gitignored)
 *   THE_LIST_MEMBER_NAME  name the MCP joins as (default "Voice assistant")
 *   THE_LIST_PRICE_STALE_DAYS  days before a saved price is worth re-confirming (default 45)
 *   THE_LIST_CURRENCY     symbol spoken with prices (default "$")
 */

import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { RelayClient } from './client.js';
import { ShoppingListService } from './service.js';

const HERE = dirname(fileURLToPath(import.meta.url));

function makeService() {
  const client = new RelayClient({
    baseUrl: process.env.THE_LIST_SERVER_URL,
    code: process.env.THE_LIST_CODE,
    token: process.env.THE_LIST_TOKEN || null,
    memberName: process.env.THE_LIST_MEMBER_NAME || 'Voice assistant',
    stateFile: process.env.THE_LIST_STATE_FILE || join(HERE, '.thelist-mcp-state.json'),
  });
  const staleDays = Number.parseInt(process.env.THE_LIST_PRICE_STALE_DAYS || '', 10);
  const service = new ShoppingListService(client, {
    priceStaleDays: Number.isFinite(staleDays) && staleDays > 0 ? staleDays : 45,
    currency: process.env.THE_LIST_CURRENCY || '$',
  });
  return { client, service };
}

const str = { type: 'string' };
const TOOLS = [
  {
    name: 'get_shopping_list',
    description: "Read the shared shopping list in The List app. Use when the user asks what's on the list, what remains, or what's in the basket. Items come in walking order (grouped by aisle, unplaced last), each with where it lives.",
    inputSchema: { type: 'object', properties: { include_done: { type: 'boolean', description: 'Also list basket and shelf items.' } } },
  },
  {
    name: 'get_next_item',
    description: "Get the next item to buy, with where to find it (shop and aisle saved on the row, or a typical Walmart layout hint when nothing is saved) and its saved price with how fresh that price is. Use when the user asks what's next or where to go. Keep the reply short and spoken-friendly. This is a walking-order suggestion only: the user may pick up any item by name at any time (see mark_item_in_cart), and the skipped-over next item stays next.",
    inputSchema: { type: 'object', properties: { store: { ...str, description: 'Only consider items saved under this shop, e.g. "Walmart".' } } },
  },
  {
    name: 'mark_item_in_cart',
    description: "Move an item into the basket (picked up). Call when the user says 'got it', 'picked it up', or 'in the cart', or names what they just picked. Omit name to move the current next item — pass the same store you scoped get_next_item with, or it moves the next item of the whole list. IMPORTANT: whenever the user NAMES the item ('picked up coffee'), pass that name even if it is not next — out-of-sequence pick-ups are normal; the named row moves and the skipped-over next item stays next. Naming an item already in the basket is a harmless no-op confirmation; naming a shelf item records it bought. This is the main in-store voice flow. Only pass price/price_unit if the user actually stated a price; never ask for one unprompted. The reply asks about a missing price, a stale saved price to confirm, and a missing shop/aisle when the row lacks them — relay those questions to the user, then save their answers with set_item_price / set_item_location. Returns the next item.",
    inputSchema: { type: 'object', properties: { name: str, store: str, price: { type: 'number' }, price_unit: str } },
  },
  {
    name: 'skip_item',
    description: "Put the next item (or a named one) away on the shelf for this trip — 'skip the milk', 'they're out of eggs'. It stays on the shelf in the app, not deleted. Omit name to skip whatever is next.",
    inputSchema: { type: 'object', properties: { name: str, store: str } },
  },
  {
    name: 'put_item_back',
    description: "Undo a pick-up or a skip: move a basket item back to to-buy, or a shelf item back onto the list. Omit name to undo the most recent move ('put that back').",
    inputSchema: { type: 'object', properties: { name: str } },
  },
  {
    name: 'add_item',
    description: "Add an item to the to-buy list, optionally with its type ('Full Fat' — a type of the product, not a separate item), amount ('2 L'), shop ('Walmart'), aisle ('A6'), and expected price. A name already on the shelf or in the basket revives that row, as the app does, and an exact name+type already to buy is reported, never duplicated. If a bare name could collide with typed rows already kept (e.g. 'Milk' beside 'Milk (Full Fat)'), nothing is created: the reply asks which it is — relay that question, then call again with the type the user names, or with confirm_new=true for a deliberate plain row. A new variety is added by passing its type, never as an unrelated new item.",
    inputSchema: { type: 'object', required: ['name'], properties: { name: str, type: str, amount: str, store: str, aisle: str, price: { type: 'number' }, price_unit: str, confirm_new: { type: 'boolean', description: 'Create a plain row beside typed ones, after clarification confirmed that is what the user wants.' } } },
  },
  {
    name: 'remove_item',
    description: 'Delete an item row for good (tombstone; syncs to the phones). For merely skipping this trip, use skip_item instead.',
    inputSchema: { type: 'object', required: ['name'], properties: { name: str } },
  },
  {
    name: 'find_item_location',
    description: "Look up where an item lives ('where's the coffee?', 'where do I find eggs?'): the shop and aisle saved on its row, or a typical Walmart layout hint when nothing is saved.",
    inputSchema: { type: 'object', required: ['name'], properties: { name: str } },
  },
  {
    name: 'set_item_price',
    description: "Save what an item costs ('milk is $4.29', 'coffee $3.49 each'). With no name, it prices the most recently picked-up item — the answer to the question mark_item_in_cart asks at pick-up. Restating the saved price confirms it and refreshes how fresh it is; a new figure is also recorded in the app's price history. clear=true removes the price.",
    inputSchema: { type: 'object', properties: { name: str, price: { type: 'number' }, price_unit: str, clear: { type: 'boolean' } } },
  },
  {
    name: 'set_item_location',
    description: "Save where an item actually is ('coffee is Walmart, aisle A6'). Creates the shop if it doesn't exist yet. Saved locations are kept on the row and sync to the app.",
    inputSchema: { type: 'object', required: ['name'], properties: { name: str, store: str, aisle: str } },
  },
  {
    name: 'finish_shop',
    description: "End the trip the way the app's Finish shop does: everything in the basket goes back on the shelf for next time. Use when the user says they're done shopping.",
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(service, name, args = {}) {
  switch (name) {
    case 'get_shopping_list': return service.getList({ includeDone: !!args.include_done });
    case 'get_next_item': return service.getNext({ store: args.store });
    case 'mark_item_in_cart': return service.markInCart({ name: args.name, store: args.store, price: args.price, priceUnit: args.price_unit });
    case 'skip_item': return service.skipItem({ name: args.name, store: args.store });
    case 'put_item_back': return service.putBack({ name: args.name });
    case 'add_item': return service.addItem({ name: args.name, type: args.type, amount: args.amount, store: args.store, aisle: args.aisle, price: args.price, priceUnit: args.price_unit, confirmNew: !!args.confirm_new });
    case 'remove_item': return service.removeItem({ name: args.name });
    case 'find_item_location': return service.findLocation({ name: args.name });
    case 'set_item_price': return service.setItemPrice({ name: args.name, price: args.price, priceUnit: args.price_unit, clear: !!args.clear });
    case 'set_item_location': return service.setLocation({ name: args.name, store: args.store, aisle: args.aisle });
    case 'finish_shop': return service.finishShop();
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

let servicePromise = null;
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}
function getService() {
  if (!servicePromise) {
    servicePromise = Promise.resolve().then(makeService).catch((err) => { servicePromise = null; throw err; });
  }
  return servicePromise;
}

async function handleMessage(msg) {
  const { id, method, params } = msg ?? {};
  const isNotification = id === undefined || id === null;
  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'thelist-shopping', version: '1.0.0' },
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    if (method === 'tools/call') {
      try {
        const { service } = await getService();
        const { text, data } = await enqueue(() => callTool(service, params?.name, params?.arguments ?? {}));
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], structuredContent: data, isError: false } };
      } catch (err) {
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true } };
      }
    }
    if (isNotification) return null;
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    if (isNotification) return null;
    return { jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message ?? err) } };
  }
}

const httpMode = process.argv.includes('--http') || process.env.MCP_HTTP === '1';

if (!httpMode) {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const res = await handleMessage(msg);
    if (res) process.stdout.write(JSON.stringify(res) + '\n');
  });
} else {
  const portArg = process.argv.find((a) => a.startsWith('--port='));
  const port = Number(portArg?.split('=')[1] || process.env.PORT || 8787);
  const mcpToken = process.env.THE_LIST_MCP_TOKEN || '';
  const server = createServer((req, res) => {
    const sendJson = (status, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    if (req.url === '/health' && req.method === 'GET') return sendJson(200, { ok: true, service: 'thelist-mcp' });
    if (req.url !== '/mcp') return sendJson(404, { error: 'not_found' });
    if (mcpToken) {
      const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-mcp-token'] || '';
      const a = Buffer.from(String(given)); const b = Buffer.from(mcpToken);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return sendJson(401, { error: 'unauthorized' });
    }
    if (req.method !== 'POST') return sendJson(405, { error: 'POST JSON-RPC to /mcp' });
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1_000_000) req.destroy(); });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return sendJson(400, { error: 'invalid_json' }); }
      if (Array.isArray(msg)) {
        const results = [];
        for (const m of msg) { const r = await handleMessage(m); if (r) results.push(r); }
        return sendJson(200, results);
      }
      const result = await handleMessage(msg);
      if (!result) { res.writeHead(202); return res.end(); }
      return sendJson(200, result);
    });
  });
  server.listen(port, () => {
    process.stderr.write(`thelist-mcp (http) on http://127.0.0.1:${port}/mcp\n`);
  });
}
