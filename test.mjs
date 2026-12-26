// Live smoke test: every tool once against the real API. Needs SLABBASIS_API_KEY (a free key will do; this uses
// about 12 of its 250 monthly calls). `npm run test:live`.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

if (!process.env.SLABBASIS_API_KEY) { console.error("Set SLABBASIS_API_KEY (curl -X POST https://slabbasis.xyz/v1/register)."); process.exit(2); }
const client = new Client({ name: "slabbasis-mcp-live", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("./index.js", import.meta.url).pathname], env: process.env }));

const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "";
  assert.ok(!r.isError, `${name}: ${text}`);
  const out = JSON.parse(text);
  console.log(`ok   ${name.padEnd(24)} ${text.length.toString().padStart(6)} chars  cost ${JSON.stringify(out.cost ?? {})}`);
  return out;
};

const cov = await call("slabbasis_coverage");
assert.ok(cov.coverage.venues.length >= 3);
const floor = await call("slabbasis_floor", { era: "modern" });
assert.equal(floor.eras.length, 1);
const found = await call("slabbasis_search", { q: "charizard", limit: 5 });
assert.ok(found.cards.length > 0);
const id = found.cards[0].id;
const card = await call("slabbasis_card", { id });
assert.equal(card.card.id, id);
await call("slabbasis_observations", { card_id: id, limit: 5 });
await call("slabbasis_spread", { id });
await call("slabbasis_subjects", { search: "umbreon", limit: 3 });
const subj = await call("slabbasis_subject", { name: "umbreon" });
assert.ok(subj.by_form.length > 0);
await call("slabbasis_recent_sales", { limit: 3 });
await call("slabbasis_ebay_sales", { card_key: id, limit: 3 });
await call("slabbasis_printed", { name: "Magmar", number: "37", year: 2000 });
const cert = await call("slabbasis_cert", { cert: "1" });
assert.equal(cert.found, false);
await call("slabbasis_wallet", { address: "0x000000000000000000000000000000000000dEaD" });
await call("slabbasis_daily");
await call("slabbasis_credits");
const none = await call("slabbasis_card", { id: "1999|4|PSA|1|nosuchcard" });
assert.equal(none.found, false);
await client.close();
console.log("\nlive: every tool answered");
