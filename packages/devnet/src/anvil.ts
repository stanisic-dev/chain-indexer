import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";

export interface Anvil {
  url: string;
  port: number;
  stop(): Promise<void>;
}

/** A free TCP port on 127.0.0.1. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/** Starts a local anvil and waits until it answers. Always pair with `stop()`. */
export async function startAnvil(
  opts: { port?: number; bin?: string; blockTime?: number; host?: string } = {},
): Promise<Anvil> {
  const port = opts.port ?? (await freePort());
  const host = opts.host ?? "127.0.0.1";
  const args = ["--port", String(port), "--host", host, "--silent", "--chain-id", "31337"];
  if (opts.blockTime) args.push("--block-time", String(opts.blockTime));
  const proc: ChildProcess = spawn(opts.bin ?? process.env.ANVIL_BIN ?? "anvil", args, { stdio: "ignore" });
  const url = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  let exited = false;
  proc.on("exit", () => (exited = true));
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error("anvil exited during startup (is Foundry installed?)");
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
      });
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    url,
    port,
    stop: () =>
      new Promise<void>((resolve) => {
        if (exited) return resolve();
        proc.once("exit", () => resolve());
        proc.kill("SIGTERM");
        setTimeout(() => proc.kill("SIGKILL"), 2_000).unref();
      }),
  };
}
