# slabbasis-mcp

slabbasis indexes graded trading cards on the vault marketplaces Collector Crypt (Solana), Courtyard (Polygon) and
Phygitals (Solana): realised sales, asks and Courtyard's buybacks, matched card for card by year, number,
grader, grade, name and form. **slabbasis-mcp** gives that index to Claude, Cursor or any MCP client as 15 read-only
tools. Every answer carries its time, its source, how many sales stand behind each median, and what the call cost.
The guide, with worked questions from a recorded run: [slabbasis.xyz/docs/ai](https://slabbasis.xyz/docs/ai).

## Setup

A key is free: 250 calls a month, no account.

```sh
curl -X POST https://slabbasis.xyz/v1/register
```

**Claude Code**

```sh
claude mcp add slabbasis -e SLABBASIS_API_KEY=sb_... -- npx -y slabbasis-mcp
```

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS,
`%APPDATA%\Claude\claude_desktop_config.json` on Windows) and **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "slabbasis": {
      "command": "npx",
      "args": ["-y", "slabbasis-mcp"],
      "env": { "SLABBASIS_API_KEY": "sb_..." }
    }
  }
}
```

Node 20 or later. The server runs over stdio and talks only to `https://slabbasis.xyz/v1` (`SLABBASIS_BASE_URL`
overrides it). Without a key, `slabbasis_coverage` and `slabbasis_floor` still work.

## Ask it

| Ask | The agent reaches for |
|---|---|
| "What has a PSA 10 Charizard V #4 sold for?" | `slabbasis_search`, then `slabbasis_card` |
| "Which slab is cert 12345678?" | `slabbasis_cert` |
| "How do Umbreon cards sell, form by form?" | `slabbasis_subject` |
| "What sold yesterday, and what was the top sale?" | `slabbasis_daily` |
| "What graded slabs does this wallet hold?" | `slabbasis_wallet` |
| "What's the PSA 10 median for modern Pokémon?" | `slabbasis_floor` |
| "Is this card listed or sold on more than one venue?" | `slabbasis_spread` |
| "Which printed card is this slab?" | `slabbasis_printed` |

## What comes back

`slabbasis_card` for a PSA 10 Charizard V #4, from the live API's answer on 23 December 2026 (trimmed):

```json
{
  "source": "slabbasis /v1/graded/{id}: every observation of this card at this grade",
  "cost": { "free_calls_left": 236 },
  "card": { "id": "2024|4|PSA|10|charizard-v", "name": "Charizard V", "grade_name": "PSA 10",
            "set_name": "Pokemon Simplified Chinese Cs5a C-Gallant Galaxy: Charm" },
  "sold": { "n": 7, "median_usd": 52.5 },
  "asked": { "n": 0, "median_usd": null },
  "buyback": { "n": 187, "median_usd": 59.22 },
  "latest_sale": { "usd": 50.06, "at": "2026-11-27T17:17:47.000Z" },
  "history": [
    { "venue": "courtyard", "kind": "sale", "usd": 50.06, "at": "2026-11-27T17:17:47.000Z" },
    { "venue": "courtyard", "kind": "sale", "usd": 43.08, "at": "2026-11-26T00:23:57.000Z" }
  ],
  "history_note": "From the newest 60 observations of this card (all the API sends); the 54 buybacks among them are left out. sold.n, asked.n and buyback.n count every observation."
}
```

Read: it has sold seven times, at a median of $52.50, the latest for $50.06 on 27 November. No ask for it has been seen.
Courtyard bought it back 187 times at a median of $59.22; those are counted on their own, never in the sold median.

## Tools

| Tool | Returns | Credits |
|---|---|---|
| `slabbasis_search` | Graded cards by name (and number), each with its id, set, grade and its sold, asked and buyback medians | 1 |
| `slabbasis_card` | One card at one grade: each median with its n, the latest sale and ask, and its history, newest first (buybacks left out unless asked for) | 1 |
| `slabbasis_spread` | One card on each venue side by side, and the sale-to-sale basis where it sold on two | 2 |
| `slabbasis_observations` | Every observation of one card: each sale, ask or buyback with its venue, price, time, token and transaction | 2 |
| `slabbasis_subjects` | Characters and players by name, with how many cards, forms and sets | 1 |
| `slabbasis_subject` | One character or player by form (a VMAX is never averaged with the base card), with example cards and sets | 2 |
| `slabbasis_recent_sales` | The newest realised sales, by venue, category, price and window | 2 |
| `slabbasis_daily` | The latest complete UTC day: count, total, top sale, most traded, biggest rise, steepest discount | 1 |
| `slabbasis_ebay_sales` | eBay sold listings our searches found for one card, unfiltered (not a price) | 1 |
| `slabbasis_wallet` | What an address holds on Courtyard and Collector Crypt, each slab with its card's prices | 3 |
| `slabbasis_cert` | One physical slab by the cert on its label, with every observation of that copy | 0 |
| `slabbasis_printed` | Which printed card a slab is, from TCGplayer's catalog: number over set total, set, name | 0 |
| `slabbasis_credits` | Your key's free calls left, credits and any open top-up | 0 |
| `slabbasis_floor` | Pokémon PSA 10 and PSA 9 medians over 30 days by era and set, and the PSA 10 premium | no key |
| `slabbasis_coverage` | What's indexed on each venue, how fresh it is, and the graders covered | no key |

Each tool is one API call. A key's first 250 calls a month are free, whatever the tool; after that a call spends
the credits shown (1 credit = $0.001), bought in USDC: see [slabbasis.xyz/pricing](https://slabbasis.xyz/pricing).
The tools priced 0 never use a free call. Every result's `cost` says what that call used.

## Prompts

| Prompt | Asks |
|---|---|
| `price` | What has this slab sold for? Sold, asked and buyback medians with their counts |
| `wallet` | What does this wallet hold, and what did each card last sell for? |

## Good to know

- **Read-only.** The tools read the index. They can't list, buy, sign anything or move funds.
- **Three kinds of price, never mixed.** Sold is a settled sale, asked is a listing price seen at its time (asks are
  kept after a listing sells or is pulled), buyback is Courtyard's own wallet buying a slab back at a fixed price. A
  sold median never includes the other two.
- **An absence is not "no sales".** `found: false` means we hold nothing under that id or cert. Certs are recorded
  only for slabs we've re-read in full, and graders outside PSA, CGC, BGS, SGC and TAG aren't indexed.
- **A record, not a valuation.** Every figure is a public transaction or a listing seen, with its time. If an agent
  turns that into a value or a forecast, that part is the agent's.
- **Not a trade.** A gap between venues doesn't cover redeeming a slab, shipping it insured and vaulting it again.
- **Left out on purpose.** The eBay sold check (`POST /v1/comp`) shares a daily lookup budget with every caller, and
  `/v1/cross-venue` and `/v1/opportunities` scan every matched card. They're on the API for a person to call:
  [slabbasis.xyz/docs](https://slabbasis.xyz/docs).
- **Privacy.** What each call asked for is recorded without your key; a wallet address is never recorded. See
  [slabbasis.xyz/privacy](https://slabbasis.xyz/privacy).

MIT licensed. connect@slabbasis.xyz
