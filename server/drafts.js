/**
 * Claude's drafts: the MCP's working copies (data/probundle-staging/copies/<id>, changed in place as
 * the assistant works) and the bundles it built (data/probundle-staging/built). Named by id, never a
 * path; read only here. `version` is the file's modified time, which a page checks to redraw.
 */
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

const DRAFT_ID = /^(copy|built):([a-f0-9-]{36}|[^/\\]{1,200}\.(?:pro|probundle))$/;

/** Where a working copy keeps the file as it was copied, for marking what changed since. */
export const baselineName = (file) => `.baseline${path.extname(file)}`;

export async function draftFile(staging, id) {
  const m = DRAFT_ID.exec(String(id ?? ""));
  if (!m) return null;
  try {
    if (m[1] === "copy") {
      const dir = path.join(staging, "copies", m[2]);
      const meta = JSON.parse(await readFile(path.join(dir, "copy.json"), "utf8"));
      const file = path.join(dir, path.basename(String(meta.file ?? "")));
      if (!/\.(pro|probundle)$/i.test(file)) return null;
      const st = await stat(file);
      const baseline = path.join(dir, baselineName(file));
      return { id, file, baseline: existsSync(baseline) ? baseline : null, name: path.basename(file).replace(/\.(pro|probundle)$/i, ""), version: st.mtimeMs, note: meta.note ?? null, changed: meta.changed ?? meta.made ?? null, from: "Claude's working copy", source: typeof meta.source === "string" ? meta.source : null, inside: typeof meta.inside === "string" ? meta.inside : null };
    }
    if (m[2].startsWith(".")) return null;
    const file = path.join(staging, "built", m[2]);
    const st = await stat(file);
    return { id, file, baseline: null, name: m[2].replace(/\.(pro|probundle)$/i, ""), version: st.mtimeMs, note: null, changed: new Date(st.mtimeMs).toISOString(), from: "Built by Claude", source: null, inside: null };
  } catch {
    return null;
  }
}

/** The newest drafts first, without their paths. */
export async function listDrafts(staging, limit = 20) {
  const ids = [];
  for (const [kind, dir] of [["copy", "copies"], ["built", "built"]]) {
    const names = await readdir(path.join(staging, dir)).catch(() => []);
    for (const n of names) ids.push(`${kind}:${n}`);
  }
  const drafts = (await Promise.all(ids.map((id) => draftFile(staging, id)))).filter(Boolean);
  drafts.sort((a, b) => b.version - a.version);
  return drafts.slice(0, limit).map(({ file: _f, baseline: _b, source: _s, inside: _i, ...d }) => d);
}
