// Offline test: the server against a local fake slabbasis API (fake-api.mjs serves responses captured from the live
// API), so trimming, the envelope, errors and the guards are checked without a key or quota. `npm test`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startFake, KEY, CARD_ID, SUBJECT, BIG_WALLET, fx } from "./fake-api.mjs";

const SERVER = new URL("./index.js", import.meta.url).pathname;
const VERSION = JSON.parse((await import("node:fs")).readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const fake = await startFake();
const BASE = `${fake.url}/v1`;
const env = (extra) => {
  const e = { ...process.env, SLABBASIS_BASE_URL: BASE, ...extra };
  for (const k of Object.keys(extra)) if (extra[k] === undefined) delete e[k];
  return e;
};
const connect = async (extra) => {
  const c = new Client({ name: "slabbasis-mcp-offline", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: env(extra) }));
  return c;
};
const keyed = await connect({ SLABBASIS_API_KEY: KEY });
const keyless = await connect({ SLABBASIS_API_KEY: undefined });
const spaced = await connect({ SLABBASIS_API_KEY: `${KEY} \n` });

let n = 0;
const check = async (label, fn) => { await fn(); n++; console.log(`ok   ${label}`); };
const call = async (name, args = {}, client = keyed) => {
  const before = fake.hits();
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "";
  return { err: r.isError ? text : null, out: r.isError ? null : JSON.parse(text), calls: fake.hits() - before };
};
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const NAMES = ["slabbasis_coverage", "slabbasis_floor", "slabbasis_search", "slabbasis_card", "slabbasis_observations", "slabbasis_spread",
  "slabbasis_subjects", "slabbasis_subject", "slabbasis_recent_sales", "slabbasis_ebay_sales", "slabbasis_printed", "slabbasis_cert",
  "slabbasis_wallet", "slabbasis_daily", "slabbasis_credits"];
const { tools } = await keyed.listTools();

await check("15 tools, all read-only; nothing that spends the shared eBay quota or scans the index", () => {
  assert.deepEqual(tools.map((t) => t.name).sort(), [...NAMES].sort());
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
  assert.ok(!tools.some((t) => /comp|cross|opportunit|register|topup/.test(t.name)));
});
await check("two prompts: price and wallet", async () => {
  const { prompts } = await keyed.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["price", "wallet"]);
  const p = await keyed.getPrompt({ name: "price", arguments: { card: "Charizard V 4 PSA 10" } });
  assert.match(p.messages[0].content.text, /slabbasis_search/);
});

await check("coverage and floor work without a key, and send none", async () => {
  const cov = await call("slabbasis_coverage", {}, keyless);
  assert.equal(cov.err, null); assert.equal(cov.calls, 1);
  assert.equal(fake.last().auth, null);
  assert.equal(cov.out.routes, undefined);
  assert.ok(cov.out.coverage.graders.indexed.includes("PSA"));
  assert.match(cov.out.coverage.venues[0].freshest, ISO);
  const fl = await call("slabbasis_floor", {}, keyless);
  assert.equal(fl.err, null);
  assert.match(fl.out.as_of, ISO);
  assert.deepEqual(fl.out.eras.map((e) => e.id), ["vintage", "middle", "modern"]);
  const one = await call("slabbasis_floor", { era: "modern" }, keyless);
  assert.deepEqual(one.out.eras.map((e) => e.id), ["modern"]);
});
await check("a keyed tool without a key says how to get one, and makes no request", async () => {
  const r = await call("slabbasis_search", { q: "charizard" }, keyless);
  assert.equal(r.calls, 0);
  assert.match(r.err, /SLABBASIS_API_KEY is not set/);
  assert.match(r.err, /curl -X POST https:\/\/slabbasis\.xyz\/v1\/register/);
});
await check("a key with a space or line break is refused before any request", async () => {
  const r = await call("slabbasis_search", { q: "charizard" }, spaced);
  assert.equal(r.calls, 0);
  assert.match(r.err, /space or line break/);
  assert.ok(!r.err.includes(KEY));
});

await check("search: sends the key, the words, the number and the limit; reports free calls left", async () => {
  const r = await call("slabbasis_search", { q: "charizard", number: "4", limit: 5 });
  assert.equal(r.err, null); assert.equal(r.calls, 1);
  const s = fake.last();
  assert.equal(s.path, "/v1/graded");
  assert.deepEqual(s.query, { q: "charizard", number: "4", limit: "5" });
  assert.equal(s.auth, `Bearer ${KEY}`);
  assert.equal(s.ua, `slabbasis-mcp/${VERSION}`);
  assert.equal(r.out.cost.free_calls_left, 237);
  assert.ok(r.out.read_at && r.out.source && r.out.cards.length);
});
await check("card: history newest 20 with buybacks left out (their median and n kept), times in ISO", async () => {
  const raw = fx("card");
  const kept = raw.history.filter((h) => h.kind !== "buyback");
  const r = await call("slabbasis_card", { id: CARD_ID });
  assert.equal(r.err, null);
  assert.equal(fake.last().path, `/v1/graded/${CARD_ID}`);
  assert.ok(r.out.history.every((h) => h.kind !== "buyback"));
  assert.equal(r.out.history.length, Math.min(20, kept.length));
  assert.equal(r.out.history_shown, r.out.history.length);
  assert.equal(r.out.history_note, `From the newest 60 observations of this card (all the API sends); the ${raw.history.length - kept.length} buybacks among them are left out. sold.n, asked.n and buyback.n count every observation.`);
  assert.deepEqual(r.out.buyback, raw.buyback);
  assert.match(r.out.latest_sale.at, ISO);
  if (r.out.history[0]) assert.match(r.out.history[0].at, ISO);
  const all = await call("slabbasis_card", { id: CARD_ID, buybacks: true, history: 60 });
  assert.equal(all.out.history.length, raw.history.length);
  assert.ok(all.out.history.some((h) => h.kind === "buyback"));
  assert.doesNotMatch(all.out.history_note, /left out/);
});
await check("card: an id the index doesn't hold is an answer (found: false), not an error", async () => {
  const r = await call("slabbasis_card", { id: "1999|4|PSA|1|nosuchcard" });
  assert.equal(r.err, null);
  assert.equal(r.out.found, false);
  assert.match(r.out.means, /No card with that identity/);
});
await check("a 404 for a route (a wrong base URL) is an error, not found: false", async () => {
  fake.next({ status: 404, body: { error: "not_found", message: "No route /v2/graded/x. See /v1 for the index." } });
  const r = await call("slabbasis_card", { id: CARD_ID });
  assert.match(r.err, /^slabbasis 404: No route/);
});
await check("path-shaped ids are refused before any request; odd real ids go through as one segment", async () => {
  for (const id of ["../me", "a/b|c", "..", "x\\y|z", "abc\u0000d"]) {
    const r = await call("slabbasis_card", { id });
    assert.equal(r.calls, 0, id); assert.ok(r.err, id);
  }
  const odd = "1999|10¦|CGC|9|marill";
  const r = await call("slabbasis_card", { id: odd });
  assert.equal(r.calls, 1);
  assert.equal(fake.last().path, `/v1/graded/${odd}`);
  assert.equal(r.out.found, false);
  const hash = await call("slabbasis_card", { id: "1997|#10|PSA|9|poison-type" });
  assert.equal(hash.calls, 1);
  assert.equal(fake.last().path, "/v1/graded/1997|#10|PSA|9|poison-type");
});
await check("observations: card_id, kind, venue, days → last_days; the index's working fields left out", async () => {
  const r = await call("slabbasis_observations", { card_id: CARD_ID, kind: "sale", venue: "courtyard", days: 90, limit: 5 });
  assert.equal(r.err, null);
  assert.deepEqual(fake.last().query, { card_id: CARD_ID, kind: "sale", venue: "courtyard", last_days: "90", limit: "5" });
  for (const o of r.out.observations) {
    assert.ok(!Object.keys(o).some((k) => /^label_|^phash$|^attrs_json$|^variant_id$/.test(k)));
    assert.match(o.observed_at, ISO);
  }
});
await check("recent sales: ISO since/until go out as unix seconds", async () => {
  const r = await call("slabbasis_recent_sales", { category: "Pokemon", since: "2026-12-01T00:00:00Z", until: "2026-12-02T00:00:00Z", limit: 3 });
  assert.equal(r.err, null);
  assert.deepEqual(fake.last().query, { category: "Pokemon", since: "1796083200", until: "1796169600", limit: "3" });
  assert.ok(r.out.sales.every((s) => !("phash" in s)));
  const bad = await call("slabbasis_recent_sales", { since: "last tuesday" });
  assert.equal(bad.calls, 0); assert.ok(bad.err);
});
await check("subject: examples and sets trimmed; an unknown subject is found: false", async () => {
  const r = await call("slabbasis_subject", { name: SUBJECT.toUpperCase() });
  assert.equal(r.err, null);
  assert.equal(fake.last().path, `/v1/subject/${SUBJECT}`);
  assert.ok(r.out.by_form.every((f) => f.examples.length <= 3));
  assert.ok(r.out.by_set.length <= 12);
  assert.ok(JSON.stringify(r.out).length < 20000);
  for (const name of ["..", "a/b"]) assert.equal((await call("slabbasis_subject", { name })).calls, 0, name);
  const none = await call("slabbasis_subject", { name: "nobody at all" });
  assert.equal(none.err, null); assert.equal(none.out.found, false);
});
await check("spread and cert: an unknown card or cert is found: false", async () => {
  const sp = await call("slabbasis_spread", { id: "2020|1|PSA|10|nobody" });
  assert.equal(sp.out.found, false);
  const ok = await call("slabbasis_spread", { id: CARD_ID });
  assert.equal(ok.err, null); assert.ok(ok.out.card);
  const c = await call("slabbasis_cert", { cert: "1" });
  assert.equal(c.err, null); assert.equal(c.out.found, false); assert.match(c.out.means, /re-read/);
  const bad = await call("slabbasis_cert", { cert: "../me" });
  assert.equal(bad.calls, 0);
});
await check("wallet: holdings capped with a note, address checked, checked_at is the as_of", async () => {
  const r = await call("slabbasis_wallet", { address: BIG_WALLET });
  assert.equal(r.err, null);
  assert.equal(r.out.holdings.length, 50);
  assert.equal(r.out.holdings_note, "Showing 50 of 75.");
  assert.match(r.out.as_of, ISO);
  const small = await call("slabbasis_wallet", { address: "0x000000000000000000000000000000000000dEaD" });
  assert.equal(small.out.holdings_note, undefined);
  const bad = await call("slabbasis_wallet", { address: "0x123" });
  assert.equal(bad.calls, 0);
});
await check("subjects, eBay sales, printed, daily and credits each make one call with the right query", async () => {
  await call("slabbasis_subjects", { search: "umbreon", both_venues: true, limit: 5 });
  assert.deepEqual(fake.last().query, { search: "umbreon", both_venues: "true", limit: "5" });
  await call("slabbasis_subjects", { search: "umbreon" });
  assert.equal(fake.last().query.both_venues, undefined);
  const e = await call("slabbasis_ebay_sales", { card_key: CARD_ID, limit: 3 });
  assert.equal(e.err, null); assert.deepEqual(fake.last().query, { card_key: CARD_ID, limit: "3" });
  const p = await call("slabbasis_printed", { name: "Magmar", number: "37", year: 2000 });
  assert.equal(p.err, null); assert.deepEqual(fake.last().query, { name: "Magmar", number: "37", year: "2000" });
  const d = await call("slabbasis_daily");
  assert.equal(d.err, null); assert.match(d.out.day_start, ISO);
  const m = await call("slabbasis_credits");
  assert.equal(m.err, null); assert.equal(m.calls, 1); assert.equal(fake.last().path, "/v1/me");
});

await check("instructions: worth = what it sold for, asks carry their time, few calls", () => {
  const text = keyed.getInstructions();
  assert.match(text, /answer with what it has sold for/);
  assert.match(text, /never call an ask live or current/);
  assert.match(text, /Before making more than 5 calls/);
});
await check("a cert's duplicate-check window comes back in ISO (shape from the live run 12-24, cert 168367216)", async () => {
  fake.next({ status: 200, body: { cert: "168367216", card: { id: "2025|94|PSA|9|gengar" }, history: [],
    duplicate_check: [{ grader: "PSA", conflict: false, conflicts: [], coverage: { sightings: 1, tokens: 1, venues: ["collector_crypt"], from: 1798028150, to: 1798028150 } }],
    other_copies: { n: 71, median_usd: 54.15, means: "Prices seen for OTHER copies of the same card at the same grade." } } });
  const r = await call("slabbasis_cert", { cert: "168367216" });
  assert.equal(r.out.duplicate_check[0].coverage.from, "2026-12-23T12:15:50.000Z");
  assert.equal(r.out.duplicate_check[0].coverage.to, "2026-12-23T12:15:50.000Z");
  assert.equal(r.out.other_copies.n, 71);
  assert.match(tools.find((t) => t.name === "slabbasis_cert").description, /not a sold median/);
});
await check("credits meter: charged and credits left are reported", async () => {
  // a paid call's headers (handler.mjs meter: charged + credits, no free-remaining once the free calls are used)
  fake.next({ status: 200, body: fx("card"), headers: { "x-slabbasis-charged": "1", "x-slabbasis-credits": "4999" } });
  const r = await call("slabbasis_card", { id: CARD_ID });
  assert.deepEqual(r.out.cost, { charged_credits: 1, credits_left: 4999 });
});
await check("402 says how to see credits; 429 says when to retry", async () => {
  fake.next({ status: 402, body: { error: "insufficient_credits", message: "This key has used its 250 free calls this month and has 0 credits; this call costs 2." } });
  const a = await call("slabbasis_subject", { name: SUBJECT });
  assert.match(a.err, /^slabbasis 402: This key has used its 250 free calls/);
  assert.match(a.err, /slabbasis_credits/);
  // the handler's own 429 (authorise, heavy routes): /v1/observations is the one heavy route the MCP calls
  fake.next({ status: 429, body: { error: "slow_down", message: "At most 60 calls a minute per key on /v1/observations. Nothing was charged; retry in a minute." }, headers: { "retry-after": "60" } });
  const b = await call("slabbasis_observations", { card_id: CARD_ID });
  assert.match(b.err, /Retry after 60 s\.$/);
});
await check("an answer that isn't JSON is refused", async () => {
  fake.next({ status: 200, raw: "<html>captive portal</html>" });
  const r = await call("slabbasis_daily");
  assert.match(r.err, /isn't JSON/);
});
await check("the key never appears in an error", async () => {
  fake.next({ status: 500, body: { error: "failed", message: `upstream said ${KEY}` } });
  const r = await call("slabbasis_daily");
  assert.ok(!r.err.includes(KEY));
  assert.match(r.err, /\[key\]/);
});
await check("a base URL that isn't https (or localhost) stops the server at start", () => {
  const r = spawnSync(process.execPath, [SERVER], { env: env({ SLABBASIS_BASE_URL: "http://example.com/v1" }), input: "", timeout: 10000, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /must be https/);
});

await keyed.close(); await keyless.close(); await spaced.close(); await fake.close();
console.log(`\n${n} checks passed`);
