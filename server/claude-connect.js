/**
 * Connecting Refrain's MCP server to Claude on this computer: one entry, `mcpServers.refrain`, in
 * Claude Code's settings (~/.claude.json) or the Claude desktop app's config. Written only when a
 * person presses Connect. Every other key is kept as it was; the file as it was is kept beside it;
 * the write is a temp file and a rename; a file that isn't readable JSON is left alone.
 *
 * The entry points at this copy of Refrain, so the assistant and this screen use the same drafts.
 */
import { copyFile, readFile, realpath, rename, stat, unlink, writeFile, mkdir } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

export const SERVER_NAME = "refrain";
export const CLIENTS = {
  code: { name: "Claude Code" },
  desktop: { name: "Claude desktop app" },
};

/** Where each keeps its servers, and whether it looks installed. */
export function clientFile(client, { home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  if (client === "code") {
    const file = path.join(home, ".claude.json");
    return { file, installed: existsSync(file) || existsSync(path.join(home, ".claude")) };
  }
  if (client === "desktop") {
    const dir = platform === "darwin" ? path.join(home, "Library", "Application Support", "Claude")
      : platform === "win32" ? path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Claude")
        : path.join(home, ".config", "Claude");
    return { file: path.join(dir, "claude_desktop_config.json"), installed: existsSync(dir) };
  }
  throw new Error("Unknown assistant.");
}

/** A path to Node that survives an update: the usual symlink when it is this same Node. */
export function nodeCommand(execPath = process.execPath, links = ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
  let real;
  try { real = realpathSync(execPath); } catch { return execPath; }
  return links.find((l) => { try { return realpathSync(l) === real; } catch { return false; } }) ?? execPath;
}

export function serverEntry(root, node = nodeCommand()) {
  return { command: node, args: [path.join(root, "server", "mcp", "index.js")] };
}

const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** The same connection by hand. */
export function manualSteps(root, node) {
  const e = serverEntry(root, node);
  return {
    code: `claude mcp add --scope user ${SERVER_NAME} -- ${[e.command, ...e.args].map(quote).join(" ")}`,
    desktop: JSON.stringify({ mcpServers: { [SERVER_NAME]: e } }, null, 2),
  };
}

async function readConfig(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { json: {}, exists: false };
    throw err;
  }
  if (!text.trim()) return { json: {}, exists: true };
  const json = JSON.parse(text);
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new SyntaxError("not a JSON object");
  return { json, exists: true };
}

const samePath = async (a, b) => {
  const real = (p) => realpath(p).catch(() => path.resolve(p));
  return (await real(a)) === (await real(b));
};

/**
 * @returns {Promise<{ state: "connected"|"elsewhere"|"off"|"unreadable"|"missing", file: string, at?: string }>}
 */
export async function connectionStatus(client, root, opts = {}) {
  const { file, installed } = clientFile(client, opts);
  if (!installed) return { state: "missing", file };
  let json;
  try {
    ({ json } = await readConfig(file));
  } catch {
    return { state: "unreadable", file };
  }
  const entry = json.mcpServers?.[SERVER_NAME];
  if (!entry) return { state: "off", file };
  const script = entry.args?.find((a) => typeof a === "string" && a.endsWith(".js"));
  if (script && (await samePath(script, path.join(root, "server", "mcp", "index.js")))) return { state: "connected", file };
  return { state: "elsewhere", file, at: script ?? entry.command ?? "" };
}

/** Writes the entry. Tried again if the file changes under it (the assistant rewrites it too). */
export async function connect(client, root, { node, ...opts } = {}) {
  const { file: given, installed } = clientFile(client, opts);
  if (!installed) throw new Error(`${CLIENTS[client].name} isn't installed for this account.`);
  // A settings file that is a link stays a link: what it leads to is rewritten.
  const file = await realpath(given).catch(() => given);
  const stamp = async () => stat(file).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "none");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = await stamp();
    let read;
    try {
      read = await readConfig(file);
    } catch {
      throw new Error(`${file} isn't readable JSON, so Refrain left it alone. Fix it, or add Refrain by hand.`);
    }
    const { json, exists } = read;
    const had = Boolean(json.mcpServers?.[SERVER_NAME]);
    const entry = serverEntry(root, node);
    json.mcpServers = { ...json.mcpServers, [SERVER_NAME]: client === "code" ? { type: "stdio", ...entry, env: {} } : entry };
    const mode = exists ? (await stat(file)).mode & 0o777 : 0o600;
    // Kept from before Refrain's entry was first added: connecting again doesn't write over it.
    if (!exists) await mkdir(path.dirname(file), { recursive: true });
    else if (!had || !existsSync(`${file}.before-refrain`)) await copyFile(file, `${file}.before-refrain`);
    const temp = `${file}.refrain-${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(json, null, 2)}\n`, { mode });
    if ((await stamp()) !== before) { await unlink(temp); continue; }
    await rename(temp, file);
    return connectionStatus(client, root, opts);
  }
  throw new Error(`${path.basename(file)} kept changing while Refrain tried to write it. Quit ${CLIENTS[client].name} and try again.`);
}

/** Starts the server as an assistant would and counts its tools. */
export async function testServer(root, { node = nodeCommand(), ms = 20_000 } = {}) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const entry = serverEntry(root, node);
  const client = new Client({ name: "refrain-test", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: entry.command, args: entry.args, stderr: "ignore" });
  try {
    await client.connect(transport, { timeout: ms });
    const { tools } = await client.listTools(undefined, { timeout: ms });
    return { ok: true, tools: tools.length };
  } finally {
    await client.close().catch(() => {});
  }
}

export function claudeConnectRouter({ appRoot = process.cwd(), ...opts } = {}) {
  const router = express.Router();
  const all = async () => Object.fromEntries(await Promise.all(Object.entries(CLIENTS).map(async ([id, c]) => [id, { name: c.name, ...(await connectionStatus(id, appRoot, opts)) }])));

  router.get("/connections", async (_req, res) => {
    res.json({ clients: await all(), manual: manualSteps(appRoot) });
  });

  router.post("/connect", async (req, res) => {
    const id = req.body?.client;
    if (!Object.hasOwn(CLIENTS, id ?? "")) return res.status(400).json({ error: "Unknown assistant." });
    try {
      await connect(id, appRoot, opts);
      res.json({ clients: await all() });
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  });

  router.post("/test", async (_req, res) => {
    try {
      res.json(await testServer(appRoot));
    } catch (err) {
      res.status(500).json({ error: `The server didn't start: ${err.message}` });
    }
  });

  return router;
}
