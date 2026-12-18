// scripts/lib/port-guard.mjs と run-dev.mjs の二重起動の防止の試験 (#1557 の 95)。node --test scripts/lib/port-guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { busyPortMessage, guardPort, isPortInUse } from "./port-guard.mjs";

const RUN_DEV = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dev", "run-dev.mjs");

function listen() {
  return new Promise((resolve) => {
    const server = net.createServer((s) => s.destroy());
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}
const close = (server) => new Promise((resolve) => server.close(resolve));

/** 空いている口 (listen して閉じた口) */
async function freePort() {
  const { server, port } = await listen();
  await close(server);
  return port;
}

test("口が空いていれば、使われていない。待ち受けがあれば、使われている", async () => {
  const port = await freePort();
  assert.equal(await isPortInUse(port), false);
  const { server, port: busy } = await listen();
  try {
    assert.equal(await isPortInUse(busy), true);
  } finally {
    await close(server);
  }
});

test("口が空いていれば、案内を出さずに起動へ進む (true)", async () => {
  const logs = [];
  assert.equal(await guardPort("backend", await freePort(), { log: (m) => logs.push(m) }), true);
  assert.deepEqual(logs, []);
});

test("口が使われていれば、日本語で案内して止まる (false)。案内に、口・npm run kill・環境の値がある", async () => {
  const { server, port } = await listen();
  try {
    const logs = [];
    assert.equal(await guardPort("backend", port, { log: (m) => logs.push(m) }), false);
    assert.equal(logs.length, 1);
    assert.match(logs[0], new RegExp(`口 ${port} は、すでに使われています`));
    assert.match(logs[0], /npm run kill/);
    assert.match(logs[0], /DESIGNER_MCP_PORT/);
    assert.match(busyPortMessage("frontend", 5173), /VITE_PORT/);
  } finally {
    await close(server);
  }
});

for (const which of ["backend", "frontend"]) {
  test(`run-dev.mjs ${which}: 環境の値で指定した口が使われていれば、起動せずに案内して終了コード 1 で止まる`, async () => {
    const { server, port } = await listen();
    try {
      const envName = which === "backend" ? "DESIGNER_MCP_PORT" : "VITE_PORT";
      const r = await new Promise((resolve) => {
        // 同じプロセスの event loop を塞がないよう、非同期で起動する (待ち受けの server が応えられるように)
        const child = spawn(process.execPath, [RUN_DEV, which], { env: { ...process.env, [envName]: String(port) } });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        child.on("exit", (status) => resolve({ status, out }));
      });
      assert.equal(r.status, 1);
      assert.match(r.out, new RegExp(`口 ${port} は、すでに使われています`));
      assert.match(r.out, /npm run kill/);
    } finally {
      await close(server);
    }
  });
}
