# thelist-mcp

An MCP server for The List: a voice assistant in-store reads the shared list,
says what's next and where it lives, and moves it forward through the shop
when you say "got it". It is a sync client like the apps — it joins the list
with its code, pulls ops, and pushes ops through the relay in `../server` —
so everything it does shows up on the phones within one sync cycle, and
conflicts resolve the same last-write-wins way everything else does.

No dependencies, like the relay: `node:http`/`fetch` and `node:crypto` only.

## Run

Stdio, for a local MCP client:

```bash
THE_LIST_SERVER_URL=https://thelist.ratsey.com \
THE_LIST_CODE=ABCD2345 \
npm start
```

```json
{ "mcpServers": { "thelist": {
  "command": "node",
  "args": ["C:\\Projects\\thelist\\mcp\\index.js"],
  "env": { "THE_LIST_SERVER_URL": "https://thelist.ratsey.com", "THE_LIST_CODE": "ABCD2345" }
} } }
```

HTTP, for a phone assistant in-store (the MCP process must be reachable from
the phone — host it next to the relay, behind the same HTTPS proxy):

```bash
THE_LIST_SERVER_URL=http://127.0.0.1:8080 THE_LIST_CODE=ABCD2345 \
THE_LIST_MCP_TOKEN=<required bearer for callers> \
npm run start:http            # POST /mcp on :8787, GET /health
```

Config: `THE_LIST_SERVER_URL` (relay base), `THE_LIST_CODE` (the 8-character
shared-list code), optional `THE_LIST_TOKEN` (member token — without it the
MCP joins as `THE_LIST_MEMBER_NAME`, default "Voice assistant", and remembers
its token in `.thelist-mcp-state.json`, gitignored), `THE_LIST_STATE_FILE`
to move that token file, `THE_LIST_PRICE_STALE_DAYS` (how old a saved price
must be before pick-up asks to confirm it; default 45) and
`THE_LIST_CURRENCY` (symbol spoken with prices; default "$").

## Voice flow

- "What's next?" → `get_next_item`: the next to-buy row in walking order
  (grouped by aisle, unplaced last — the app's own order), with the shop and
  aisle saved on the row and its saved price. Nothing saved for where?
  A typical Walmart layout hint, labelled as a guess.
- "Got it" → `mark_item_in_cart` with no name moves that next item into the
  basket and speaks the following one. Pass the same `store` you scoped
  "what's next" with, or it moves the next item of the whole list. If the
  row has no price, a saved price gone stale (45 days by default — see
  `THE_LIST_PRICE_STALE_DAYS`), or no shop/aisle saved, the reply asks about
  exactly those; the answers are saved with `set_item_price` /
  `set_item_location`. A row that knows its price and place asks nothing.
- "Got it, $3.49" → same, with the price saved on the row and recorded in
  the price history, as a typed price in the app is.
- "Picked up coffee" when milk was next → `mark_item_in_cart` with the name:
  coffee moves now, milk stays next. Naming an item already in the basket is
  a harmless confirmation; naming a shelf item records it bought straight
  away. Identical duplicate rows resolve to the most recently edited one;
  genuinely different types of one product (full fat vs skimmed) still ask
  which one.
- "Coffee is $3.49" / "still $3.49" → `set_item_price` (no name = the item
  just picked up): a new figure saves and records a purchase line; restating
  the saved figure confirms it and refreshes its freshness stamp.
- "Skip the milk" → `skip_item`: away on the shelf, not deleted.
- "Put that back" → `put_item_back`: basket → to buy, or shelf → to buy.
- "Where's the coffee?" → `find_item_location`.
- "Coffee is Walmart, aisle A6" → `set_item_location`: saves it on the row
  (creating the shop if needed) so it's there next trip, in the app too.
- "Add rice to my list", "I'm done" → `add_item` (a shelf/basket name revives
  its row, as in the app), `finish_shop` (the basket goes on the shelf).
- Unrecognized or colliding names clarify instead of guessing: "add milk"
  beside Milk (Full Fat) creates nothing and asks which milk — that one, a
  different type, or plain — and the answer is recorded with the `type`
  parameter (or `confirm_new` for a deliberate plain row). A new variety is
  always a type of the existing product, never an unrelated row, and an
  exact name+type already listed is reported, not duplicated. Names that
  match nothing come back with the closest rows as "did you mean…?"
  suggestions. (The tool calls it `type`; the sync payload key remains
  `variant`, frozen for installed apps.)

Tools, in app vocabulary: `get_shopping_list`, `get_next_item`,
`mark_item_in_cart`, `skip_item`, `put_item_back`, `add_item`, `remove_item`,
`find_item_location`, `set_item_location`, `set_item_price`, `finish_shop`.

## Notes

- State moves mirror `ItemRepository` exactly: picking up sets `completedAt`,
  putting away clears `onList` and leaves `completedAt` alone, finish shop
  archives the basket the same way. Payloads are the `v: 1` shapes from
  `SyncPayloads.kt`, additive fields included.
- Price freshness: rows carry an additive `priceUpdatedAt` stamp the apps
  ignore. The MCP writes it when it sets or confirms a price, and infers it
  for app-written ops (a price first seen or changed stamps at that op; moves
  don't refresh it). Freshness is the newest of that stamp and the last
  recorded purchase, so a price confirmed by the till doesn't go stale.
  Confirming the same figure refreshes the stamp without writing a second
  purchase line — the app's own rule for its price prompt.
- The MCP needs a relay that relays `store` ops (so a shop it creates reaches
  the phones). `server/index.js` does; older deployed relays dropped them.
- Every tool call pulls first, so a list edited on the phone seconds ago is
  what the assistant reads.

## Tests

```bash
node --test 'mcp/test/*.mjs' 'server/test/*.mjs'
```

The suite runs the real relay in-process and drives a full trip through the
service and over stdio MCP — next, got-it with a price, learning an aisle,
shelf revival, finish shop — asserting on the ops a phone would pull.
