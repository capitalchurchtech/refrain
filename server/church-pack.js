/**
 * A church pack: one zip that sets up a computer for Claude, holding conventions.json and skills with
 * their example files, laid out as the church folder is. Imported from Settings.
 *
 * The zip is untrusted. Only the names below are accepted, and anything else refuses the whole pack
 * before a byte is written. Nothing is destroyed: a file that would change keeps the one before it
 * under a .history folder.
 */
import express from "express";
import { execFile } from "node:child_process";
import { copyFile, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseConventions, loadConventions, MAX_BYTES as CONVENTIONS_BYTES } from "./conventions.js";
import { findWorkspaces } from "./mcp/context-tools.js";
import { forbiddenReason } from "./mcp/paths.js";

export const LIMITS = { zip: 250 * 1024 * 1024, entry: 150 * 1024 * 1024, total: 500 * 1024 * 1024, entries: 300, text: 200 * 1024 };
const SKILL = "[a-z0-9][a-z0-9-]{0,40}";
const SKILL_MD = new RegExp(`^skills/(${SKILL})/SKILL\\.md$`);
const EXAMPLE = new RegExp(`^skills/(${SKILL})/files/([^/\\\\\\p{Cc}]{1,180})$`, "u");
const EXAMPLE_TYPES = [".probundle", ".pro", ".md", ".txt", ".json", ".png", ".jpg", ".jpeg"];
const FOLDER = new RegExp(`^skills/(?:${SKILL}/(?:files/)?)?$`);

/** Every file of the zip, or an error. Sizes are held to the limits while inflating, not just as stated. */
function unzip(buf) {
  if (buf.length > LIMITS.zip) throw new Error("That file is too big to be a church pack.");
  const out = [];
  let total = 0;
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const flags = buf.readUInt16LE(p + 6);
    const method = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 18);
    const nameLength = buf.readUInt16LE(p + 26);
    const extra = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLength).toString("utf8");
    const start = p + 30 + nameLength + extra;
    if (flags & 0x09 || size === 0xffffffff || start + size > buf.length || ![0, 8].includes(method)) throw new Error("That zip is of a kind Refrain doesn't unpack. Download the pack again.");
    if (out.length >= LIMITS.entries) throw new Error("That zip holds too many files to be a church pack.");
    const room = Math.min(LIMITS.entry, LIMITS.total - total);
    let data = buf.subarray(start, start + size);
    if (method === 8) {
      try { data = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, room) }); } catch { throw new Error(`${name} in that zip is damaged or too big.`); }
    }
    if (data.length > room) throw new Error("That zip unpacks to more than a church pack can hold.");
    total += data.length;
    out.push({ name, data });
    p = start + size;
  }
  if (!out.length) throw new Error("That isn't a zip file.");
  // The index at the end is where a zip says an entry is a link.
  for (; p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32)) {
    if (buf[p + 5] === 3 && ((buf.readUInt32LE(p + 38) >>> 16) & 0o170000) === 0o120000) throw new Error("That zip holds a link, which a church pack never does.");
  }
  return out;
}

/** The pack's files, checked: `{ files: [{ name, data }], info }`. */
export function readPack(buf) {
  const files = [];
  const seen = new Set();
  let info = null;
  let conventions = false;
  for (const { name, data } of unzip(buf)) {
    if (name.endsWith("/")) {
      if (data.length || !FOLDER.test(name)) throw new Error(`Not imported: a church pack has no folder "${name}".`);
      continue;
    }
    const example = EXAMPLE.exec(name);
    const ok = name === "pack.json" || name === "conventions.json" || SKILL_MD.test(name)
      || (example && !example[2].startsWith(".") && EXAMPLE_TYPES.includes(path.extname(example[2]).toLowerCase()));
    if (!ok) throw new Error(`Not imported: a church pack has no file "${name}".`);
    if (seen.has(name.toLowerCase())) throw new Error(`Not imported: "${name}" is in the zip twice.`);
    seen.add(name.toLowerCase());
    const limit = name === "conventions.json" ? CONVENTIONS_BYTES : !example ? LIMITS.text : LIMITS.entry;
    if (data.length > limit) throw new Error(`Not imported: ${name} is too big.`);
    if (name === "pack.json") {
      try { info = JSON.parse(data.toString("utf8")); } catch { info = null; }
      if (info?.format !== "refrain-church-pack" || info.version !== 1) throw new Error("Not imported: its pack.json isn't a church pack this Refrain reads.");
    }
    if (name === "conventions.json") { parseConventions(data.toString("utf8")); conventions = true; }
    files.push({ name, data });
  }
  if (!info) throw new Error("Not imported: there is no pack.json, so this isn't a church pack.");
  if (!conventions && !files.some((f) => SKILL_MD.test(f.name))) throw new Error("Not imported: the pack holds no conventions and no skills.");
  return { files, info };
}

/** A folder on the way that is a link would send the write somewhere else. */
async function noLinks(root, name) {
  let at = root;
  for (const part of name.split("/")) {
    at = path.join(at, part);
    const st = await lstat(at).catch((err) => { if (err.code === "ENOENT") return null; throw err; });
    if (!st) return;
    if (st.isSymbolicLink()) throw new Error(`Not imported: ${path.relative(root, at)} in the church folder is a link. Replace it with a real folder or file first.`);
  }
}

/** Unpacks into the church folder. @returns what arrived */
export async function importPack(dir, buf, { now = new Date() } = {}) {
  const { files, info } = readPack(buf);
  for (const f of files) await noLinks(dir, f.name);
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const done = [];
  for (const { name, data } of files) {
    const to = path.join(dir, ...name.split("/"));
    const old = await readFile(to).catch((err) => { if (err.code === "ENOENT") return null; throw err; });
    if (old?.equals(data)) { done.push({ name, what: "unchanged" }); continue; }
    await mkdir(path.dirname(to), { recursive: true });
    if (old) {
      // Beside the file, out of the way of the skill's own list: files/.history, skills/<name>/.history.
      const history = path.join(path.dirname(to), ".history");
      await mkdir(history, { recursive: true });
      const ext = path.extname(to);
      await copyFile(to, path.join(history, `${path.basename(to, ext)}-${stamp}${ext}`));
    }
    const temp = `${to}.${process.pid}.tmp`;
    await writeFile(temp, data);
    await rename(temp, to);
    done.push({ name, what: old ? "replaced" : "new" });
  }
  return { source: typeof info.source === "string" ? info.source.slice(0, 200) : "", files: done };
}

const FONT_SCRIPT = 'ObjC.import("AppKit"); function run(a) { return JSON.stringify(a.filter((n) => $.NSFont.fontWithNameSize(n, 12).isNil())); }';

/** The fonts of `names` this Mac doesn't have, or null where it can't be asked. Names go as arguments, after "--", so none can be read as more script. */
export function missingFonts(names) {
  if (process.platform !== "darwin") return Promise.resolve(null);
  if (!names.length) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", FONT_SCRIPT, "--", ...names], { timeout: 20_000 }, (err, stdout) => {
      try { resolve(err ? null : JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

/** The required macros ("Collection > Macro") ProPresenter here doesn't have, or null with no workspace to read. */
export async function missingMacros(required, env) {
  if (!required.length) return [];
  const [workspace] = findWorkspaces(env);
  if (!workspace) return null;
  try {
    const lib = await import("propresenter-bundle");
    const file = realpathSync(path.join(workspace.folder, lib.WORKSPACE_PARTS.macros));
    if (forbiddenReason(file)) return null;
    const { macros, collections } = lib.readWorkspacePart("macros", readFileSync(file));
    const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const have = new Set([...macros.map((m) => norm(m.name)), ...collections.flatMap((c) => c.macros.map((m) => norm(`${c.name} > ${m}`)))]);
    return required.filter((r) => !have.has(norm(r)));
  } catch {
    return null;
  }
}

/** What is installed, and what the conventions ask for that this computer lacks. */
export async function packStatus(env, dir) {
  const { data } = await loadConventions(dir);
  const skills = existsSync(path.join(dir, "skills")) ? (await import("./mcp/context-tools.js")).listSkills(env) : [];
  return {
    skills: skills.map((s) => ({ skill: s.skill, examples: s.files.length })),
    fonts: { required: data?.fonts.length ?? 0, missing: await missingFonts(data?.fonts ?? []) },
    macros: { required: data?.requiredMacros.length ?? 0, missing: await missingMacros(data?.requiredMacros ?? [], env) },
  };
}

/** @param {() => { config: object, root: string }} env @param {() => string} dir the church folder */
export function packRouter(env, dir) {
  const router = express.Router();
  // A type of its own, so another site can't post one here without asking first.
  const body = express.raw({ type: "application/x-refrain-pack", limit: LIMITS.zip });
  router.get("/pack", async (_req, res) => res.json(await packStatus(env(), dir())));
  router.post("/pack", body, async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error("Choose a church pack first.");
      const arrived = await importPack(dir(), req.body);
      res.json({ arrived, ...(await packStatus(env(), dir())) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  return router;
}
