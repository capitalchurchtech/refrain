/**
 * Slides drawn by macOS's own text system (mac/helpers/refrain-slides.swift), kept on disk.
 *
 * A picture is named by a hash of everything that goes into it (the slide's scene, the size, the
 * drawing tool and each media file's size and time), so an unchanged slide is never drawn twice and
 * a changed one can't show an old picture. Reads only; writes only its own cache under ./data.
 * On a computer without the tool the page keeps its browser drawing.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { INSTALLED_MAC_APP } from "./mac-app.js";

const HELPER_MS = 3 * 60_000;

/**
 * The drawing tool: REFRAIN_SLIDES_HELPER (a test build), this copy's own build, else the one in the
 * installed Refrain.app. null when there is none, or this isn't a Mac.
 */
export function slidesHelper({ root = process.cwd(), platform = process.platform, env = process.env } = {}) {
  if (platform !== "darwin") return null;
  const places = [env.REFRAIN_SLIDES_HELPER, path.join(root, "build", "mac", "refrain-slides"), path.join(INSTALLED_MAC_APP, "Contents", "Helpers", "refrain-slides")];
  return places.find((p) => p && existsSync(p)) ?? null;
}

const stamp = (file) => {
  try {
    const s = statSync(file);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "gone";
  }
};

/** The media files a scene reads. */
function filesOf(scene) {
  const found = [];
  for (const layer of scene.layers) {
    if (layer.path) found.push(layer.path);
    if (layer.picture?.path) found.push(layer.picture.path);
  }
  return found;
}

export function sceneKey(scene, scale, tool = "") {
  return createHash("sha256").update(JSON.stringify([scene, scale, tool, filesOf(scene).map(stamp)])).digest("hex");
}

/** Runs the tool over `jobs`, answering one result per line it prints. */
function runHelper(helper, jobs) {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, [], { stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill(), HELPER_MS);
    let out = "";
    child.stdout.setEncoding("utf8"); // a character may arrive in two pieces
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean));
    });
    child.stdin.on("error", () => { /* the tool stopped early: what it printed is what there is */ });
    child.stdin.end(jobs.map((j) => JSON.stringify(j)).join("\n") + "\n");
  });
}

/**
 * @param {{ dir: string, helper?: () => string | null, run?: typeof runHelper }} o
 */
export function createSlideRenderer({ dir, helper = slidesHelper, run = runHelper }) {
  // One batch at a time: the machine drawing may also be the one running the service.
  let queue = Promise.resolve();

  async function draw(scenes, scale) {
    const tool = helper();
    if (!tool) return null;
    await mkdir(dir, { recursive: true });
    const version = stamp(tool);
    const slides = scenes.map((scene) => {
      const key = sceneKey(scene, scale, version);
      return { scene, key, file: path.join(dir, `${key}.jpg`), report: path.join(dir, `${key}.json`) };
    });
    const todo = [...new Map(slides.filter((s) => !existsSync(s.file) || !existsSync(s.report)).map((s) => [s.key, s])).values()];
    if (todo.length) {
      const results = await run(tool, todo.map((s) => ({ out: s.file, scale, slide: s.scene })));
      const byOut = new Map(results.map((r) => [r.out, r]));
      for (const s of todo) {
        const r = byOut.get(s.file);
        if (!r?.ok) continue;
        const temp = `${s.report}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify({ overflow: r.overflow ?? [], missingFonts: r.missingFonts ?? [], missingMedia: r.missingMedia ?? [], texts: r.texts, pictures: r.pictures ?? [], missingGlyphs: r.missingGlyphs ?? [] }));
        await rename(temp, s.report);
      }
    }
    return Promise.all(slides.map(async (s) => {
      const report = await readFile(s.report, "utf8").then(JSON.parse).catch(() => null);
      return report && existsSync(s.file) ? { key: s.key, file: s.file, width: s.scene.width, ...report } : null;
    }));
  }

  return {
    /**
     * Each scene's picture: [{ key, file, overflow, missingFonts, missingMedia } | null], or null
     * when this computer has no drawing tool.
     */
    draw(scenes, { scale = 0.5 } = {}) {
      const next = queue.then(() => draw(scenes, scale));
      queue = next.catch(() => {});
      return next;
    },
  };
}
