#!/usr/bin/env node
// slabbasis MCP server: the slabbasis API (https://slabbasis.xyz/docs) as read-only tools for Claude, Cursor or any MCP
// client. Runs over stdio. Needs SLABBASIS_API_KEY for every tool but slabbasis_coverage and slabbasis_floor: a free key
// (250 calls a month) comes from `curl -X POST https://slabbasis.xyz/v1/register`. Each tool makes one API call.
//
// Left out on purpose: POST /v1/comp (a miss spends the shared eBay search quota, 2,000 a month for every caller), and
// /v1/cross-venue and /v1/opportunities (scans of every matched card; an agent looping on them slows the index for
// everyone). They stay on the API for a person to call.
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const BASE = (process.env.SLABBASIS_BASE_URL || "https://slabbasis.xyz/v1").replace(/\/+$/, "");
if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(BASE + "/")) throw new Error("SLABBASIS_BASE_URL must be https:// (or http://localhost for testing).");
const KEY = process.env.SLABBASIS_API_KEY;
const KEY_BAD = KEY && /[\s\x00-\x1f\x7f]/.test(KEY);
const scrub = (msg) => (KEY ? String(msg).split(KEY).join("[key]") : String(msg));
const GET_KEY = "A free key (250 calls a month): curl -X POST https://slabbasis.xyz/v1/register";

// The API's times are unix seconds; a model reads ISO 8601 better. These fields are converted wherever they appear.
const TIME_KEYS = new Set(["at", "observed_at", "checked_at", "as_of", "day_start", "day_end", "newest_observation", "freshest",
  "updated_at", "first_seen_at", "last_seen_at", "searched_at", "fetched_at", "expires_at", "since", "until", "from", "to"]);
const iso = (s) => new Date(s * 1000).toISOString();
function times(o) {
  if (Array.isArray(o)) return o.map(times);
  if (!o || typeof o !== "object") return o;
  const out = {};
  for (const [k, v] of Object.entries(o)) out[k] = TIME_KEYS.has(k) && Number.isFinite(v) && v > 1e9 && v < 1e11 ? iso(v) : times(v);
  return out;
}

function client() {
  const api = { calls: 0, meter: {} };
  api.get = async (path, params = {}, { key = true } = {}) => {
    if (KEY_BAD) throw new Error("SLABBASIS_API_KEY contains a space or line break. Copy it again.");
    if (key && !KEY) throw new Error(`SLABBASIS_API_KEY is not set. ${GET_KEY}, then add it to this server's env.`);
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    const base = new URL(BASE);
    if (url.origin !== base.origin || (url.pathname !== base.pathname && !url.pathname.startsWith(base.pathname + "/"))) throw new Error("Refused: that request would leave the slabbasis API.");
    api.calls++;
    const headers = { "user-agent": `slabbasis-mcp/${VERSION}` };
    if (KEY) headers.authorization = `Bearer ${KEY}`;
    const res = await fetch(url, { headers });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch {}
    const h = (n) => res.headers.get(`x-slabbasis-${n}`);
    if (h("charged") !== null) api.meter.charged_credits = (api.meter.charged_credits ?? 0) + Number(h("charged"));
    if (h("free-remaining") !== null) api.meter.free_calls_left = Number(h("free-remaining"));
    if (h("credits") !== null) api.meter.credits_left = Number(h("credits"));
    if (h("plan") !== null) api.meter.plan = h("plan");
    if (body === null || typeof body !== "object") throw new Error(`slabbasis answered ${res.status} with something that isn't JSON (a proxy or captive portal?). Nothing was read.`);
    // 🔴 A 404 FOR A CARD, CERT OR SUBJECT IS AN ANSWER: the index holds nothing under it. It is "not indexed", never "no
    // sales". A 404 for a route ("No route …") is a wrong base URL, and an error.
    if (res.status === 404 && ["not_found", "unknown_card", "unknown_subject"].includes(body.error) && !/^No route/.test(body.message ?? "")) return { found: false, ...body };
    if (!res.ok) {
      const wait = res.headers.get("retry-after");
      const why = body.message || body.means || body.error || res.statusText;
      const hint = res.status === 401 ? ` ${GET_KEY}.` : res.status === 402 ? " GET /v1/me shows the key's credits; slabbasis_credits reads it." : "";
      throw Object.assign(new Error(`slabbasis ${res.status}: ${why}${hint}${wait ? ` Retry after ${wait} s.` : ""}`), { status: res.status });
    }
    return body;
  };
  return api;
}

const server = new McpServer(
  { name: "slabbasis", version: VERSION },
  {
    instructions:
      "slabbasis indexes graded trading cards (PSA, CGC, BGS, SGC, TAG) on the vault marketplaces Collector Crypt (Solana), Courtyard (Polygon) " +
      "and Phygitals (Solana): realised sales, asks and Courtyard's buybacks, matched card for card by year, number, grader, grade, name " +
      "and form. A card id looks like 2024|4|PSA|10|charizard-v (year|number|grader|grade|name-form). " +
      "Where to start: a card by name → slabbasis_search, then slabbasis_card with its id; one slab by its cert → slabbasis_cert; " +
      "a character or player across sets and grades → slabbasis_subject; what sold yesterday → slabbasis_daily; a wallet → slabbasis_wallet; " +
      "Pokémon PSA 10 and 9 by era → slabbasis_floor (free); what's covered and how fresh → slabbasis_coverage (free). " +
      "Three kinds of price, never mixed: sold (a settled sale), asked (a listing price seen at its time; asks are kept after a listing sells " +
      "or is pulled, so an asked median is not what is for sale now: give an ask's date), buyback (Courtyard's own wallet buying a slab back at " +
      "a fixed price after a pack pull). A sold median never includes buybacks or asks. Quote every figure with its n (how many sales) and " +
      "its time; a median of a few sales is thin, say so. found: false or an empty list means the index holds nothing for it, never that the " +
      "card doesn't sell. A gap between venues is not a trade: moving a slab means redeeming, shipping and re-vaulting it. " +
      "Everything describes what has happened. Nothing here is a forecast, a valuation or advice: asked what a card is worth, answer with " +
      "what it has sold for (the sold median, its n, the latest sale and its date), call it that, not its value, and leave out buy, hold " +
      "or investment views. Every ask carries its time: give it, and never call an ask live or current. " +
      "Use as few calls as answer the question: slabbasis_search already carries each card's medians and the venues it was seen on. " +
      "Before making more than 5 calls for one question, say how many and why. " +
      "A tool call uses one of the key's 250 free calls a month, then credits (each tool says how many); slabbasis_printed, slabbasis_cert " +
      "and slabbasis_credits are free, and slabbasis_coverage and slabbasis_floor need no key. Every result's cost says what the call used.",
  },
);

// as_of only when the API gave one (the floor, the daily read, a wallet's checked_at); read_at is when we asked.
function envelope(r, source, meter) {
  const t = times(r);
  const as_of = t.as_of ?? t.checked_at;
  const { as_of: _a, ...rest } = t;
  return { ...(as_of ? { as_of } : {}), read_at: new Date().toISOString(), source, ...(Object.keys(meter).length ? { cost: meter } : {}), ...rest };
}

function tool(name, title, description, inputSchema, source, run) {
  server.registerTool(name, { title, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } }, async (args) => {
    const api = client();
    try {
      const out = envelope(await run(args, api), source, api.meter);
      return { content: [{ type: "text", text: JSON.stringify(out) }] };
    } catch (e) {
      return { content: [{ type: "text", text: scrub(e.message) }], isError: true };
    }
  });
}

// ── arguments: anything path-shaped never reaches the URL ─────────────────────────────────────────────────────────────
// 🔴 Ids are the index's own: 185 of 129,025 (12-23) carry "#", "¦" or mis-decoded text, so only what could leave the
// path is refused (a slash, a control character, "." or ".."); everything else is percent-encoded into one segment.
const SEGMENT = /^[^/\\\x00-\x1f\x7f]+$/;
const segment = (s) => s.regex(SEGMENT, "no slashes or control characters").refine((v) => v !== "." && v !== "..", "not a path");
const cardId = segment(z.string().min(3).max(200))
  .describe("A card id, year|number|grader|grade|name-form, e.g. 2024|4|PSA|10|charizard-v. slabbasis_search finds it.");
const rows = (def, max) => z.number().int().min(1).max(max).default(def).describe(`How many rows, up to ${max}. Default ${def}.`);
const enc = encodeURIComponent;
const VENUES = ["collector_crypt", "courtyard", "phygitals"];
const unixOf = (when, name) => {
  if (!when) return undefined;
  const t = Date.parse(when);
  if (!Number.isFinite(t)) throw new Error(`${name} must be an ISO 8601 time, e.g. 2026-12-01T00:00:00Z.`);
  return Math.floor(t / 1000);
};
const when = (what) => z.iso.datetime({ offset: true }).optional().describe(`${what}, ISO 8601 UTC (e.g. 2026-12-01T00:00:00Z).`);

// Sale and observation rows carry the index's own working fields (label OCR, image hashes, raw attributes): left out.
const INTERNAL = /^(label_|phash$|attrs_json$|variant_id$)/;
const slim = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !INTERNAL.test(k)));

// ── tools ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

tool("slabbasis_coverage", "Coverage", "What slabbasis covers and how fresh it is: each venue's counts of sales, asks and buybacks, the newest " +
  "observation per venue, the graders indexed (a grader outside the list is excluded on purpose, not missing), where wallet reads look, and " +
  "the billing table. Free, no key.",
  {}, "slabbasis /v1: counts read live from the index",
  async (_, api) => {
    const { routes: _r, service: _s, ...b } = await api.get("", {}, { key: false });
    return b;
  });

tool("slabbasis_floor", "Floor", "Pokémon slabs graded by PSA: the median PSA 10 and PSA 9 sale over the last 30 days by era (vintage 1996–2003, " +
  "middle 2004–2019, modern 2020 on) and by set, with every median's n, and the PSA 10 over PSA 9 premium. Sales only: buybacks and asks " +
  "left out. Free, no key.",
  { era: z.enum(["vintage", "middle", "modern"]).optional().describe("One era only. Default all three.") },
  "slabbasis /v1/floor: realised sales on Collector Crypt, Courtyard and Phygitals",
  async ({ era }, api) => {
    const b = await api.get("/floor", {}, { key: false });
    return era && Array.isArray(b.eras) ? { ...b, eras: b.eras.filter((e) => e.id === era) } : b;
  });

tool("slabbasis_search", "Find a card", "Graded cards by name, each with its id, set, grader and grade, and its prices: the sold median with n, " +
  "the asked median, Courtyard's buyback median, the latest sale and ask. Start here; slabbasis_card takes an id for the full history. " +
  "number narrows to the card number (\"4\" for 4/102). Costs 1 free call or 1 credit.",
  { q: z.string().min(2).max(100).describe("Words from the card's name, e.g. charizard, umbreon vmax, mickey mantle"),
    number: z.string().regex(/^[A-Za-z0-9-]{1,16}$/, "a card number like 4, 037 or SWSH050").optional().describe("The card number, e.g. 4 or SWSH050"),
    limit: rows(10, 20) },
  "slabbasis /v1/graded: identities matched across the vault venues",
  async ({ q, number, limit }, api) => api.get("/graded", { q, number, limit }));

tool("slabbasis_card", "One card", "One card at one grade: sold, asked and buyback medians each with n, the latest sale and ask, the printings " +
  "seen, and its history (newest first; the API sends the newest 60 observations, and copies counts the distinct tokens among those, not " +
  "every copy). Buybacks are left out of the history unless buybacks is true (their median and n are " +
  "always shown). found: false means no card with that id is indexed. Costs 1 free call or 1 credit.",
  { id: cardId, history: z.number().int().min(0).max(60).default(20).describe("History rows to show, newest first, up to 60. Default 20."),
    buybacks: z.boolean().default(false).describe("Include buybacks in the history. Default false.") },
  "slabbasis /v1/graded/{id}: every observation of this card at this grade",
  async ({ id, history, buybacks }, api) => {
    const b = await api.get(`/graded/${enc(id)}`);
    if (b.found === false || !Array.isArray(b.history)) return b;
    // The API sends the card's newest 60 observations (src/d1.mjs graded); the n figures count every observation.
    const kept = b.history.filter((r) => buybacks || r.kind !== "buyback");
    const dropped = b.history.length - kept.length;
    return { ...b, history: kept.slice(0, history), history_shown: Math.min(history, kept.length),
      history_note: `From the newest ${b.history.length} observations of this card${b.history.length >= 60 ? " (all the API sends)" : ""}` +
        `${dropped ? `; the ${dropped} buybacks among them are left out` : ""}. sold.n, asked.n and buyback.n count every observation.` };
  });

tool("slabbasis_observations", "A card's observations", "Every observation of one card, newest first: each sale, ask or buyback with its venue, " +
  "chain, price, time, token and transaction. Narrow with kind, venue and days. Raw rows, not a conclusion. Costs 1 free call or 2 credits.",
  { card_id: cardId, kind: z.enum(["sale", "ask", "buyback"]).optional().describe("One kind only."),
    venue: z.enum(VENUES).optional().describe("One venue only."), days: z.number().int().min(1).max(3650).optional().describe("Only the last this many days."),
    limit: rows(50, 100) },
  "slabbasis /v1/observations: raw observations joined to their card",
  async ({ card_id, kind, venue, days, limit }, api) => {
    const b = await api.get("/observations", { card_id, kind, venue, last_days: days, limit });
    return { ...b, observations: (b.observations ?? []).map(slim) };
  });

tool("slabbasis_spread", "Across venues", "One card on each venue side by side: the last sale and the newest ask seen per venue (each with " +
  "its time; an ask may have sold or been pulled since), and the sale-to-sale basis " +
  "where the same card sold on two venues (null with the reason when it didn't). Not a trade: moving a slab means redeeming, shipping and " +
  "re-vaulting it. Costs 1 free call or 2 credits.",
  { id: cardId }, "slabbasis /v1/spread/{id}",
  async ({ id }, api) => api.get(`/spread/${enc(id)}`));

tool("slabbasis_subjects", "Find a character or player", "Subjects (the character or player on the card) by name: how many cards, forms and sets, " +
  "the years, how many venues, and the counts of sales and asks. Use the subject's name with slabbasis_subject. Costs 1 free call or 1 credit.",
  { search: z.string().min(2).max(60).describe("Part of a name, e.g. umbreon or mantle"),
    both_venues: z.boolean().default(false).describe("Only subjects with cards on two or more venues."), limit: rows(10, 50) },
  "slabbasis /v1/subjects",
  async ({ search, both_venues, limit }, api) => api.get("/subjects", { search, both_venues: both_venues ? "true" : undefined, limit }));

tool("slabbasis_subject", "A character or player", "One subject across everything: by form (a VMAX is never averaged with the base card), each " +
  "form's card count, median sale and a few example cards with their last sale and ask, and the sets with the most cards. found: false means " +
  "nothing is indexed under that name. Costs 1 free call or 2 credits.",
  { name: segment(z.string().min(2).max(60)).describe("The subject, e.g. umbreon (slabbasis_subjects finds it)"),
    examples: z.number().int().min(0).max(10).default(3).describe("Example cards per form, up to 10. Default 3."),
    sets: z.number().int().min(0).max(40).default(12).describe("Sets to list, most cards first, up to 40. Default 12.") },
  "slabbasis /v1/subject/{name}",
  async ({ name, examples, sets }, api) => {
    const b = await api.get(`/subject/${enc(name.toLowerCase())}`);
    if (b.found === false) return b;
    return { ...b, by_form: (b.by_form ?? []).map((f) => ({ ...f, examples: (f.examples ?? []).slice(0, examples) })),
      by_set: (b.by_set ?? []).slice(0, sets) };
  });

tool("slabbasis_recent_sales", "Recent sales", "The newest realised sales across the venues (sales only: no asks, no buybacks), each with its card, " +
  "price, venue, time, cert and transaction. Narrow by venue, category (exact, e.g. Pokemon or Baseball), a minimum price and a window. " +
  "An empty list with the window echoed means nothing sold in it. Costs 1 free call or 2 credits.",
  { venue: z.enum(VENUES).optional().describe("One venue only."), category: z.string().max(40).optional().describe("Exact category, e.g. Pokemon"),
    min_usd: z.number().min(0).optional().describe("Only sales at or above this many US dollars."),
    since: when("Only sales after this time"), until: when("Only sales before this time"), limit: rows(20, 50) },
  "slabbasis /v1/sales: settled sales on Collector Crypt, Courtyard and Phygitals",
  async ({ venue, category, min_usd, since, until, limit }, api) => {
    const b = await api.get("/sales", { venue, category, min_usd, since: unixOf(since, "since"), until: unixOf(until, "until"), limit });
    return { ...b, sales: (b.sales ?? []).map(slim) };
  });

tool("slabbasis_ebay_sales", "eBay sales found", "eBay sold listings that slabbasis's searches found for one card id, newest first: title, sold " +
  "price (item only), end date, best-offer flag and eBay's product id. Unfiltered on purpose: a listing here may be another printing or " +
  "card; nothing here is a price. An empty list means no search has found one, not that none sold. Costs 1 free call or 1 credit.",
  { card_key: cardId, limit: rows(25, 100) },
  "slabbasis /v1/ebay/sales: the eBay sales ledger, as gathered",
  async ({ card_key, limit }, api) => api.get("/ebay/sales", { card_key, limit }));

tool("slabbasis_printed", "Which printed card", "Which printed card a slab is, from TCGplayer's catalog: the number over the set's total (037/132), " +
  "the set and the name sellers use. Null with the reason when the catalog has no single answer. Pokémon. Not a price. Free with a key.",
  { name: z.string().min(1).max(200).describe("The card's name, e.g. Magmar"), number: z.string().min(1).max(40).describe("The card number, e.g. 37"),
    year: z.number().int().min(1990).max(2100).optional(), language: z.string().max(20).optional().describe("e.g. EN or JP"),
    set: z.string().max(200).optional().describe("The set's name, when known") },
  "slabbasis /v1/printed: TCGplayer's catalog through tcgcsv.com",
  async ({ name, number, year, language, set }, api) => api.get("/printed", { name, number, year, language, set }));

tool("slabbasis_cert", "One slab by cert", "One physical slab by the cert number on its label: the card it is and every observation of that copy. " +
  "found: false means slabbasis holds no observation of that cert, which is common: certs are recorded only for slabs it has re-read. " +
  "other_copies pools the sales AND asks seen for other copies of the card at that grade: it is not a sold median (slabbasis_card has " +
  "that). Free with a key.",
  { cert: z.string().regex(/^[A-Za-z0-9-]{1,40}$/, "a cert number from the slab's label").describe("The cert number on the label") },
  "slabbasis /v1/cert/{cert}",
  async ({ cert }, api) => api.get(`/cert/${enc(cert)}`));

tool("slabbasis_wallet", "A wallet's slabs", "What a wallet holds on Courtyard (Polygon) and Collector Crypt (Solana, and its EVM chains), each " +
  "slab with its card and that card's prices, plus counts and totals. The totals are the sum of the newest ask seen per token (it may have sold or been pulled since) and of " +
  "last sales: neither is what the wallet is worth. `sources` says what each chain returned and which, if any, failed. Costs 1 free call or 3 credits.",
  { address: z.string().regex(/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, "an EVM address (0x…) or a Solana address").describe("An EVM or Solana address"),
    limit: rows(50, 200) },
  "slabbasis /v1/wallet/{address}: read from the chains, prices from the index",
  async ({ address, limit }, api) => {
    const b = await api.get(`/wallet/${enc(address)}`);
    const all = Array.isArray(b.holdings) ? b.holdings : [];
    return { ...b, holdings: all.slice(0, limit), ...(all.length > limit ? { holdings_note: `Showing ${limit} of ${all.length}.` } : {}) };
  });

tool("slabbasis_daily", "Yesterday's sales", "The latest complete UTC day of realised sales on the venues: how many, the dollar total, by venue, the " +
  "top sale, the most traded cards, the biggest rise against each card's prior 30 days and the steepest discount. Asks are not counted. " +
  "Costs 1 free call or 1 credit.",
  {}, "slabbasis /v1/daily",
  async (_, api) => api.get("/daily"));

tool("slabbasis_credits", "Credits", "The key's plan, free calls left this month, credits, and any open top-ups. Free.",
  {}, "slabbasis /v1/me",
  async (_, api) => api.get("/me"));

// ── prompts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function prompt(name, title, description, argsSchema, text) {
  server.registerPrompt(name, { title, description, argsSchema }, (args) => ({ messages: [{ role: "user", content: { type: "text", text: text(args) } }] }));
}
prompt("price", "What has this slab sold for?", "A graded card's sold, asked and buyback prices with their counts.",
  { card: z.string().describe("The card, e.g. Charizard V 4 PSA 10") },
  ({ card }) => `What has ${card} sold for? Find it with slabbasis_search (ask which one if several fit), then slabbasis_card with its id. ` +
    "Give the sold median with its n and the latest sale with its date, then the asked and buyback medians with theirs, and say if the sold " +
    "median rests on fewer than 5 sales. Don't call any figure a value or a forecast.");
prompt("wallet", "What does this wallet hold?", "A wallet's graded slabs and what they last sold for.",
  { address: z.string().describe("An EVM or Solana address") },
  ({ address }) => `What graded slabs does ${address} hold? Use slabbasis_wallet. List the slabs with each card's last sale, give the counts, ` +
    "and say which chains answered. The totals are sums of asks and of last sales, not what the wallet is worth: say so if you quote them.");

await server.connect(new StdioServerTransport());
