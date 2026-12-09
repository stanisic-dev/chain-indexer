import type { Metrics, Store } from "@chain-indexer/indexer";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ResponseCache, etagOf } from "./cache.js";
import { GraphqlEndpoint } from "./graphql.js";
import { BadRequest, NotFound, ReadService } from "./service.js";

export interface ApiOptions {
  store: Store;
  metrics?: Metrics;
  cacheSize?: number;
  /** Extra metrics text appended to /metrics (e.g. the indexer's registry when both run in one process). */
  extraMetrics?: () => string;
}

type Handler = (q: URLSearchParams, p: string[]) => Promise<unknown>;

/** Creates the request handler. Plain `node:http`, no framework: the surface is small and read-only. */
export function createApi(opts: ApiOptions) {
  const svc = new ReadService(opts.store);
  const gql = new GraphqlEndpoint(svc);
  const cache = new ResponseCache(opts.cacheSize ?? 500);
  const routes: [RegExp, Handler][] = [
    [/^\/api\/v1\/status$/, () => svc.status()],
    [/^\/api\/v1\/pools$/, () => svc.pools()],
    [/^\/api\/v1\/pools\/([^/]+)$/, (_q, p) => svc.pool(p[0]!)],
    [/^\/api\/v1\/pools\/([^/]+)\/swaps$/, (q, p) => svc.swaps(p[0]!, q.get("limit") ?? undefined, q.get("cursor"))],
    [/^\/api\/v1\/pools\/([^/]+)\/ohlc$/, (q, p) => svc.candles(p[0]!, Number(q.get("interval") ?? 3600))],
    [/^\/api\/v1\/pools\/([^/]+)\/top-traders$/, (q, p) => svc.topTraders(p[0]!, q.get("limit") ?? undefined)],
    [
      /^\/api\/v1\/pools\/([^/]+)\/whales$/,
      (q, p) => svc.whales(p[0]!, q.get("min") ?? undefined, q.get("limit") ?? undefined),
    ],
    [
      /^\/api\/v1\/tokens\/([^/]+)\/holders$/,
      (q, p) => svc.holders(p[0]!, q.get("limit") ?? undefined, q.get("cursor")),
    ],
    [/^\/api\/v1\/tokens\/([^/]+)\/distribution$/, (_q, p) => svc.distribution(p[0]!)],
    [/^\/api\/v1\/tokens\/([^/]+)\/graph$/, (q, p) => svc.graph(p[0]!, q.get("nodes") ?? undefined)],
    [
      /^\/api\/v1\/tokens\/([^/]+)\/transfers$/,
      (q, p) => svc.transfers(p[0]!, q.get("limit") ?? undefined, q.get("cursor")),
    ],
    [
      /^\/api\/v1\/addresses\/([^/]+)\/activity$/,
      (q, p) => svc.activity(p[0]!, q.get("limit") ?? undefined, q.get("cursor")),
    ],
    [/^\/api\/v1\/reorgs$/, (q) => svc.reorgs(q.get("limit") ?? undefined)],
    [/^\/api\/v1\/blocks$/, (q) => svc.blocks(q.get("limit") ?? undefined)],
  ];

  const send = (res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      ...headers,
    });
    res.end(body);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://local");
    const started = performance.now();
    opts.metrics?.inc("api_requests_total", 1, { method: req.method ?? "GET" });
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": "content-type",
        });
        return res.end();
      }
      if (url.pathname === "/health") return send(res, 200, JSON.stringify({ ok: true }));
      if (url.pathname === "/metrics") {
        opts.metrics?.set("api_cache_entries", cache.size);
        opts.metrics?.set("api_cache_hits", cache.hits);
        opts.metrics?.set("api_cache_misses", cache.misses);
        const text = (opts.metrics?.render() ?? "") + (opts.extraMetrics?.() ?? "");
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        return res.end(text);
      }
      if (url.pathname === "/graphql") {
        let query: unknown = url.searchParams.get("query");
        let variables: unknown;
        if (req.method === "POST") {
          const raw = await readBody(req, 16_000);
          const json = JSON.parse(raw || "{}") as { query?: unknown; variables?: unknown };
          query = json.query;
          variables = json.variables;
        } else if (url.searchParams.get("variables")) variables = JSON.parse(url.searchParams.get("variables")!);
        const r = await gql.execute(query, variables);
        return send(res, r.status, JSON.stringify(r.body));
      }
      if (req.method !== "GET") return send(res, 405, JSON.stringify({ error: "method not allowed" }));
      for (const [re, h] of routes) {
        const m = re.exec(url.pathname);
        if (!m) continue;
        const gen = await svc.generation();
        const key = `${gen}|${url.pathname}?${[...url.searchParams]
          .sort()
          .map(([k, v]) => `${k}=${v}`)
          .join("&")}`;
        let hit = cache.get(key);
        if (!hit) {
          const body = JSON.stringify(await h(url.searchParams, m.slice(1)));
          hit = { body, etag: etagOf(`${gen}:${body}`) };
          cache.set(key, hit.body, hit.etag);
        }
        if (req.headers["if-none-match"] === hit.etag) {
          res.writeHead(304, { etag: hit.etag, "access-control-allow-origin": "*" });
          return res.end();
        }
        return send(res, 200, hit.body, {
          etag: hit.etag,
          "cache-control": "public, max-age=2",
          "x-data-generation": gen,
        });
      }
      return send(res, 404, JSON.stringify({ error: "not found" }));
    } catch (e) {
      if (e instanceof BadRequest || e instanceof NotFound)
        return send(res, e.status, JSON.stringify({ error: e.message }));
      if (e instanceof SyntaxError) return send(res, 400, JSON.stringify({ error: "invalid JSON" }));
      opts.metrics?.inc("api_errors_total");
      console.error(e);
      return send(res, 500, JSON.stringify({ error: "internal error" }));
    } finally {
      opts.metrics?.inc("api_latency_ms_sum", performance.now() - started);
    }
  };
  return { handle, service: svc, cache };
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new BadRequest("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
