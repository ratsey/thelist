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
to move that token file.

## Voice flow

- "What's next?" → `get_next_item`: the next to-buy row in walking order
  (grouped by aisle, unplaced last — the app's own order), with the shop and
  aisle saved on the row. Nothing saved? A typical Walmart layout hint,
  labelled as a guess.
- "Got it" → `mark_item_in_cart` with no name moves that next item into the
  basket and speaks the following one. Pass the same `store` you scoped
  "what's next" with, or it moves the next item of the whole list.
- "Got it, $3.49" → same, with the price recorded on the row.
- "Skip the milk" → `skip_item`: away on the shelf, not deleted.
- "Put that back" → `put_item_back`: basket → to buy, or shelf → to buy.
- "Where's the coffee?" → `find_item_location`.
- "Coffee is Walmart, aisle A6" → `set_item_location`: saves it on the row
  (creating the shop if needed) so it's there next trip, in the app too.
- "Add rice to my list", "I'm done" → `add_item` (a shelf/basket name revives
  its row, as in the app), `finish_shop` (the basket goes on the shelf).

Tools, in app vocabulary: `get_shopping_list`, `get_next_item`,
`mark_item_in_cart`, `skip_item`, `put_item_back`, `add_item`, `remove_item`,
`find_item_location`, `set_item_location`, `finish_shop`.

## Notes

- State moves mirror `ItemRepository` exactly: picking up sets `completedAt`,
  putting away clears `onList` and leaves `completedAt` alone, finish shop
  archives the basket the same way. Payloads are the `v: 1` shapes from
  `SyncPayloads.kt`, additive fields included.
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
