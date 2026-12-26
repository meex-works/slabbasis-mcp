// A local fake of the slabbasis API for the offline test. It serves responses captured from the live API on
// 2026-12-23 (fixtures/*.json, real shapes and real rows), answers 401 without a key and 404 for an id it doesn't
// hold, and records every request so the test can count calls and read what was sent.
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";

export const KEY = "sb_offline_test_key_7f3a9c";
const DIR = new URL("./fixtures/", import.meta.url);
const FX = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith(".json"))
  .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(new URL(f, DIR), "utf8"))]));
export const fx = (name) => structuredClone(FX[name].body);
export const CARD_ID = FX.card.body.card.id;
export const SUBJECT = FX.subject.body.subject;
export const BIG_WALLET = "0x1111111111111111111111111111111111111111";

export async function startFake() {
  const seen = [];
  const queue = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://fake");
    const p = url.pathname.replace(/\/+$/, "") || "/";
    seen.push({ path: decodeURIComponent(p), raw: p, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization ?? null, ua: req.headers["user-agent"] ?? null });
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const serve = (name, extra = {}) => send(FX[name].status, fx(name), { ...FX[name].headers, ...extra });

    const forced = queue.shift();
    if (forced) return forced.raw !== undefined ? (res.writeHead(forced.status, { "content-type": "text/html" }), res.end(forced.raw))
      : forced.fixture ? serve(forced.fixture, forced.headers) : send(forced.status, forced.body, forced.headers);

    const noRoute = () => send(404, { error: "not_found", message: `No route ${p}. See /v1 for the index.` });
    if (!p.startsWith("/v1")) return noRoute();
    if (p === "/v1") return serve("index");
    if (p === "/v1/floor") return serve("floor");
    const auth = req.headers.authorization;
    if (!auth) return serve("nokey");
    if (auth !== `Bearer ${KEY}`) return send(401, { error: "bad_key", message: "Unknown API key." });

    const tail = (prefix) => (p.startsWith(prefix) && p.length > prefix.length ? decodeURIComponent(p.slice(prefix.length)) : null);
    let id;
    if (p === "/v1/graded") return serve("search");
    if ((id = tail("/v1/graded/")) !== null) return id === CARD_ID ? serve("card") : send(404, { error: "not_found", id, means: "No card with that identity is indexed." });
    if ((id = tail("/v1/spread/")) !== null) return id === CARD_ID ? serve("spread") : send(404, { error: "unknown_card", message: "No card with that id." });
    if ((id = tail("/v1/subject/")) !== null) return id === SUBJECT ? serve("subject")
      : send(404, { error: "unknown_subject", message: `Nothing indexed under '${id}'. Try /v1/subjects?search=${encodeURIComponent(id)}.` });
    if (tail("/v1/cert/") !== null) return serve("cert404");
    if ((id = tail("/v1/wallet/")) !== null) {
      if (id !== BIG_WALLET) return serve("wallet");
      const b = fx("wallet");
      b.address = id;
      b.holdings = Array.from({ length: 75 }, (_, i) => ({ venue: "courtyard", chain: "polygon", token: `t${i}`, card: { id: CARD_ID } }));
      return send(200, b);
    }
    const flat = { "/v1/observations": "observations", "/v1/subjects": "subjects", "/v1/sales": "sales", "/v1/ebay/sales": "ebay",
      "/v1/printed": "printed", "/v1/daily": "daily", "/v1/me": "me" };
    return flat[p] ? serve(flat[p]) : noRoute();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    seen,
    hits: () => seen.length,
    last: () => seen.at(-1),
    // the next response, whatever is asked: {status, body, headers} | {fixture, headers} | {status, raw}
    next: (r) => queue.push(r),
    close: () => new Promise((r) => server.close(r)),
  };
}
