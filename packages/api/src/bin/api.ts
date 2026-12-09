#!/usr/bin/env tsx
/** Read API over an indexer database. Env: DATABASE_URL (default sqlite:./chain-indexer.db), PORT (default 8787). */
import { Metrics, openDb, Store } from "@chain-indexer/indexer";
import { createServer } from "node:http";
import { createApi } from "../server.js";

const dbUrl = process.env.DATABASE_URL ?? "sqlite:./chain-indexer.db";
const port = Number(process.env.PORT ?? 8787);
const store = new Store(await openDb(dbUrl));
await store.init();
const metrics = new Metrics();
const api = createApi({ store, metrics });
const server = createServer((req, res) => void api.handle(req, res));
server.listen(port, () => console.log(JSON.stringify({ msg: "api listening", port })));
const stop = () => server.close(() => store.close().then(() => process.exit(0)));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
