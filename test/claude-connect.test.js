import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect, connectionStatus, manualSteps, testServer } from "../server/claude-connect.js";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const appRoot = path.resolve(".");

test("Connect adds only its own entry, keeps the rest, and keeps the file as it was", async () => {
  const home = tmp("refrain-home-");
  const file = path.join(home, ".claude.json");
  const before = { theme: "dark", mcpServers: { other: { command: "x" } }, projects: { "/a": { n: 1 } } };
  fs.writeFileSync(file, JSON.stringify(before), { mode: 0o600 });
  assert.equal((await connectionStatus("code", appRoot, { home })).state, "off");
  const after = await connect("code", appRoot, { home });
  assert.equal(after.state, "connected");
  const written = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual({ ...written, mcpServers: { other: written.mcpServers.other } }, before);
  assert.deepEqual(written.mcpServers.refrain.args, [path.join(appRoot, "server", "mcp", "index.js")]);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.before-refrain`, "utf8")), before);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a settings file that isn't JSON is left alone", async () => {
  const home = tmp("refrain-home-");
  const file = path.join(home, ".claude.json");
  fs.writeFileSync(file, "{ not json");
  assert.equal((await connectionStatus("code", appRoot, { home })).state, "unreadable");
  await assert.rejects(connect("code", appRoot, { home }), /left it alone/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
});

test("an assistant that isn't installed says so, and another copy of Refrain is told apart", async () => {
  const home = tmp("refrain-home-");
  assert.equal((await connectionStatus("desktop", appRoot, { home, platform: "darwin" })).state, "missing");
  const dir = path.join(home, "Library", "Application Support", "Claude");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "claude_desktop_config.json"), JSON.stringify({ mcpServers: { refrain: { command: "node", args: ["/elsewhere/server/mcp/index.js"] } } }));
  const s = await connectionStatus("desktop", appRoot, { home, platform: "darwin" });
  assert.equal(s.state, "elsewhere");
  assert.equal(s.at, "/elsewhere/server/mcp/index.js");
  assert.equal((await connect("desktop", appRoot, { home, platform: "darwin" })).state, "connected");
});

test("the command by hand quotes a folder with spaces", () => {
  assert.match(manualSteps("/Users/x/My Refrain", "/usr/bin/node").code, /'\/Users\/x\/My Refrain\/server\/mcp\/index\.js'/);
});

test("the test button starts the real server and counts its tools", async () => {
  const r = await testServer(appRoot, { node: process.execPath });
  assert.equal(r.ok, true);
  assert.ok(r.tools > 15);
});
