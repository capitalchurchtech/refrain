/**
 * A church's conventions: how it names and arranges its own files, as JSON another tool exports and a
 * person pastes into Settings. Kept as conventions.json in the church folder, never in the code. The
 * MCP hands it to Claude, and the MCP screen uses its groups to find a slide's twin.
 *
 * Every value in it is data. Only the keys named here are read; others are kept in the file and ignored.
 */
import express from "express";
import { mkdir, readFile, rename, stat, unlink, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";

export const MAX_BYTES = 256 * 1024;
export const FILE = "conventions.json";

const text = (v, max = 2000) => (typeof v === "string" ? v.replace(/[^\P{Cc}\n\t]/gu, "").slice(0, max) : undefined);
const list = (v, each) => (Array.isArray(v) ? v.slice(0, 500).map(each).filter((x) => x !== undefined) : undefined);
const object = (v, shape) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = {};
  for (const [key, read] of Object.entries(shape)) {
    const got = read(Object.hasOwn(v, key) ? v[key] : undefined);
    if (got !== undefined) out[key] = got;
  }
  return out;
};
const num = (v) => (Number.isFinite(v) ? v : undefined);
const of = (shape) => (v) => object(v, shape);
const many = (each) => (v) => list(v, each);
const strings = many((v) => text(v)); // not text itself: map would pass the index as its length
const macros = many(of({ slide: text, macros: many(of({ collection: text, name: text })) }));
const TYPE = of({
  key: text,
  groups: many(of({ name: text, look: text, section: text, color: text, arrangement: text })),
  arrangements: many(of({ name: text, groups: strings })),
  macros,
  naming: text,
  images: many(of({ use: text, width: num, height: num })),
  layouts: many(of({ slide: text, boxes: many(of({ font: text, size: num, x: num, y: num, width: num, height: num })) })),
  narratorColor: text,
  shows: many(of({ key: text, name: text, showArrangement: text, speakerColors: strings, macros })),
});

/** The known parts of a pasted conventions file, or an error a person can act on. */
export function parseConventions(source) {
  if (typeof source !== "string" || !source.trim()) throw new Error("Paste the conventions first.");
  if (Buffer.byteLength(source) > MAX_BYTES) throw new Error(`That is over ${MAX_BYTES / 1024} KB, too big to be a conventions file.`);
  let json;
  try {
    json = JSON.parse(source);
  } catch {
    throw new Error("That isn't readable JSON. Copy the whole export again.");
  }
  if (json?.format !== "refrain-conventions") throw new Error('That isn\'t a conventions export: its "format" should be "refrain-conventions".');
  if (json.version !== 1) throw new Error("These conventions are a version this Refrain doesn't read. Update Refrain.");
  if (!Array.isArray(json.types)) throw new Error('The conventions have no "types" list.');
  return { format: "refrain-conventions", version: 1, source: text(json.source, 200) ?? "", rules: strings(json.rules) ?? [], fonts: strings(json.fonts) ?? [], requiredMacros: strings(json.requiredMacros) ?? [], types: list(json.types, TYPE) ?? [] };
}

/** What is saved: `{ data, stamp }`, `{ data: null, stamp: "" }` with none, or an `error` too. */
export async function loadConventions(dir) {
  const file = path.join(dir, FILE);
  let stamp = "";
  try {
    const st = await stat(file);
    stamp = `${st.mtimeMs}-${st.size}`;
    return { data: parseConventions(await readFile(file, "utf8")), stamp };
  } catch (err) {
    return { data: null, stamp, ...(err.code === "ENOENT" ? {} : { error: err.message }) };
  }
}

/** Saved as pasted, once it reads. The file before it is kept as conventions.previous.json. */
export async function saveConventions(dir, source) {
  const data = parseConventions(source);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, FILE);
  await copyFile(file, path.join(dir, "conventions.previous.json")).catch((err) => { if (err.code !== "ENOENT") throw err; });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, source);
  await rename(temp, file);
  return data;
}

/** Set aside, not deleted. */
export async function removeConventions(dir) {
  const kept = path.join(dir, "conventions.removed.json");
  await unlink(kept).catch(() => {});
  await rename(path.join(dir, FILE), kept).catch((err) => { if (err.code !== "ENOENT") throw err; });
}

const summary = ({ data, error }) => ({
  loaded: data ? { source: data.source, rules: data.rules.length, types: data.types.map((t) => t.key).filter(Boolean) } : null,
  ...(error ? { error } : {}),
});

/** @param {() => string} dir the church folder */
export function conventionsRouter(dir) {
  const router = express.Router();
  // A type of its own: the app's JSON limit doesn't apply, and another site can't post it without asking first.
  const body = express.text({ type: "application/x-refrain-conventions", limit: MAX_BYTES });
  router.get("/conventions", async (_req, res) => res.json(summary(await loadConventions(dir()))));
  router.post("/conventions", body, async (req, res) => {
    try {
      await saveConventions(dir(), req.body);
      res.json(summary(await loadConventions(dir())));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  router.delete("/conventions", async (_req, res) => {
    try {
      await removeConventions(dir());
      res.json({ loaded: null });
    } catch (err) {
      res.status(500).json({ error: `Couldn't remove it: ${err.message}` });
    }
  });
  return router;
}
