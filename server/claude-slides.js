/**
 * The MCP screen's slides: the drafts an assistant is changing through the MCP server, drawn by
 * macOS's text system (server/slide-render.js) or, without that tool, by the browser drawing.
 *
 * Needs only the propresenter-bundle package: not Bundles, not ProPresenter. Reads drafts, never
 * changes one; writes only picture caches under ./data. Drawing waits while something is on the
 * screens or performance mode is on, as Bundles' reads do.
 */
import express from "express";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { draftFile, listDrafts } from "./drafts.js";
import { openablePath } from "./mcp/paths.js";
import { churchFolder } from "./mcp/context-tools.js";
import { conventionsRouter, loadConventions } from "./conventions.js";
import { packRouter } from "./church-pack.js";
import { deckFindings, glyphRuleFindings, loadChecks, slideFindings } from "./typography.js";
import { MAX_PICKS, clearSelection, pickOf, writeSelection } from "./selection.js";
import { runWorker } from "./run-worker.js";
import { createSlideRenderer, slidesHelper } from "./slide-render.js";
import { localWorkspace, pictureSource, pruneCache, shownCopy, USER_WORKSPACES } from "./slide-pictures.js";

const READ_MS = 60_000;
const ENTRY_BYTES = 300 * 1024 * 1024;
const KEPT = 4; // decks kept drawn, so switching between drafts and polling cost nothing

export function claudeSlidesRouter({ busyReason = () => null, appRoot = process.cwd(), userWorkspaces, helper, renderer, getConfig = () => ({}) } = {}) {
  const router = express.Router();
  const church = () => churchFolder(getConfig(), appRoot);
  router.use(conventionsRouter(church));
  router.use(packRouter(() => ({ config: getConfig(), root: appRoot }), church));
  const staging = path.resolve(appRoot, "data", "probundle-staging");
  const cacheDir = path.join(staging, "pictures");
  const drawnDir = path.join(staging, "slides");
  const findHelper = helper ?? (() => slidesHelper({ root: appRoot }));
  const render = renderer ?? createSlideRenderer({ dir: drawnDir, helper: findHelper });
  pruneCache(cacheDir);
  pruneCache(drawnDir);

  const decks = new Map(); // `${id}\0${version}\0${engine}` -> Promise of the deck
  const pictures = new Map(); // deck key -> { list, workspace }, for the browser drawing

  const lists = new Map(); // `${source}\0${mtime}\0${draft ids}` -> Promise of the playlist
  const single = (d, note) => ({ name: "", note, current: 0, items: [{ n: 0, kind: "presentation", name: d.name, color: null, arrangement: null, arrangementName: "", available: true, draft: d.id, entry: null }] });

  /** The playlist behind a draft. A draft not copied from a playlist is listed on its own. */
  async function playlistOf(d) {
    if (!/\.proplaylist$/i.test(d.source ?? "")) return single(d);
    let source;
    let mtime;
    try {
      source = openablePath(d.source);
      mtime = (await stat(source)).mtimeMs;
    } catch {
      return single(d, "The playlist it was copied from can't be opened any more.");
    }
    const drafts = (await Promise.all((await listDrafts(staging)).map((x) => draftFile(staging, x.id)))).filter((x) => x?.source === d.source);
    if (!drafts.some((x) => x.id === d.id)) drafts.push(d);
    const key = `${source}\0${mtime}\0${d.id}\0${drafts.map((x) => x.id).join()}`;
    let list = lists.get(key);
    if (!list) {
      list = runWorker(new URL("./claude-slides-worker.js", import.meta.url), {
        workerData: { list: { source, id: d.id, maxEntryBytes: ENTRY_BYTES, drafts: drafts.map(({ id, file, baseline, inside }) => ({ id, file, baseline, inside })) } },
        ms: READ_MS,
        tooLong: "Reading the playlist took too long and was stopped.",
      }).then(({ name, items, current }) => ({ name, items, current, source }));
      lists.set(key, list);
      list.catch(() => lists.delete(key));
      while (lists.size > KEPT * 3) lists.delete(lists.keys().next().value);
    }
    return list.catch((err) => single(d, `Couldn't read the playlist: ${err.message}`));
  }

  /** What to draw for a draft, or for another presentation in its playlist (`n`), which is only read. */
  async function target(d, n) {
    const list = await playlistOf(d);
    const item = list.items[n ?? list.current] ?? null;
    if (n === undefined || item?.draft === d.id) return { ...d, item: item?.n ?? null, arrangement: item?.arrangement ?? null, listed: list.source ?? null };
    if (!item?.available || item.draft) return null;
    return { id: d.id, file: list.source, listed: list.source, inside: item.entry, baseline: null, name: item.name, version: d.version, note: null, changed: null, from: "From the playlist, not changed", item: item.n, arrangement: item.arrangement };
  }

  async function build(d, engine) {
    const workspace = localWorkspace(path.resolve(userWorkspaces ?? USER_WORKSPACES));
    const checks = loadChecks(church());
    const out = await runWorker(new URL("./claude-slides-worker.js", import.meta.url), {
      workerData: { twinOnly: checks.twinOnly, follow: checks.follow, conventions: d.conventions.data, file: d.file, inside: d.inside && d.file.endsWith(".proplaylist") ? d.inside : null, baseline: d.baseline, cacheDir, workspace, maxEntryBytes: ENTRY_BYTES, html: engine === "browser" },
      ms: READ_MS,
      tooLong: "Reading the draft took too long and was stopped.",
    });
    const deck = { id: d.id, name: d.name, from: d.from, version: d.version, note: d.note, changed: d.changed, engine, removed: out.removed, comparable: Boolean(d.baseline) };
    const { groups, arrangements, selected } = out.structure;
    Object.assign(deck, { item: d.item, readOnly: Boolean(d.inside && d.file.endsWith(".proplaylist")), groups, arrangements, lanes: out.lanes, conventions: rulesStamp(d.conventions) });
    // The order that plays: the playlist item's arrangement, else the one the file has selected. A
    // file with twins opens on every slide, so both of a pair are on screen.
    deck.order = out.lanes.length ? "" : [d.arrangement, selected].find((id) => id && arrangements.some((a) => a.id === id)) ?? "";
    const meta = ({ scene: _s, before: _b, mark: _m, group: _g, groupColor: _c, ...s }, i) => ({ ...s, n: i + 1, width: _s.width, height: _s.height });
    if (engine === "browser") {
      const lib = await import("propresenter-bundle");
      const key = createHash("sha256").update(`${d.id}\0${d.version}\0${d.item}`).digest("hex");
      pictures.set(key, { list: out.pictures, workspace });
      while (pictures.size > KEPT) pictures.delete(pictures.keys().next().value);
      const byId = new Map(out.drawn.map((x) => [x.id, x]));
      deck.css = lib.DRAW_CSS;
      deck.fontCss = lib.fontFaces(out.drawn.flatMap((x) => x.fonts));
      deck.slides = out.slides.map((s, i) => ({ ...meta(s, i), html: byId.get(s.id)?.html.replaceAll("__DECK__", key) ?? "", overflow: [], missingFonts: [], missingMedia: [] }));
      return deck;
    }
    const drawn = await render.draw(out.slides.map((s) => s.scene));
    const changed = out.slides.filter((s) => s.before);
    const were = changed.length ? await render.draw(changed.map((s) => s.before)) : [];
    const originals = new Map(changed.map((s, i) => [s.id, were?.[i]]));
    const url = (r) => (r ? `/api/claude/image/${r.key}` : null);
    deck.slides = out.slides.map((s, i) => ({
      ...meta(s, i),
      image: url(drawn?.[i]),
      original: url(originals.get(s.id)),
      overflow: drawn?.[i]?.overflow ?? [],
      missingFonts: drawn?.[i]?.missingFonts ?? [],
      missingMedia: drawn?.[i]?.missingMedia ?? [],
      layout: [...(drawn?.[i] ? slideFindings({ ...drawn[i], overflow: [] }, checks, s.boxes) : []), ...glyphRuleFindings(s.boxes, checks.glyphs)].map((f) => f.message),
    }));
    const across = deckFindings(deck.slides.map((s, i) => ({ number: s.n, group: groups.find((g) => g.slides.includes(s.id))?.name, label: s.label, drawn: drawn?.[i], extra: s.extra })), checks);
    for (const f of across) deck.slides[f.slide - 1]?.layout.push(f.message);
    return deck;
  }

  // What the screen watches: the saved conventions and the church's checks, either of which redraws.
  const rulesStamp = (conventions) => `${conventions.stamp}:${createHash("sha256").update(JSON.stringify(loadChecks(church()))).digest("hex").slice(0, 12)}`;

  async function deckOf(d) {
    const engine = findHelper() ? "swift" : "browser";
    // A playlist exported again changes its other items without changing the draft.
    const listed = d.listed ? await stat(d.listed).then((s) => s.mtimeMs, () => 0) : 0;
    const key = `${d.id}\0${d.version}\0${d.item}\0${d.arrangement}\0${rulesStamp(d.conventions)}\0${listed}\0${engine}`;
    let deck = decks.get(key);
    if (!deck) {
      deck = build(d, engine);
      decks.set(key, deck);
      deck.catch(() => decks.delete(key));
      while (decks.size > KEPT) decks.delete(decks.keys().next().value);
    }
    return deck;
  }

  router.get("/drafts", async (_req, res) => {
    res.json({ drafts: await listDrafts(staging), conventions: rulesStamp(await loadConventions(church())) });
  });

  router.get("/playlist", async (req, res) => {
    const why = busyReason();
    if (why) return res.status(409).json({ error: why, busy: true });
    const d = await draftFile(staging, req.query.id);
    if (!d) return res.status(404).json({ error: "That draft is gone." });
    const { name, note, current, items } = await playlistOf(d);
    res.json({ name, note: note ?? null, current, items: items.map(({ entry: _e, arrangement: _a, ...i }) => i) });
  });

  router.get("/version", async (req, res) => {
    const d = await draftFile(staging, req.query.id);
    if (!d) return res.status(404).json({ error: "That draft is gone." });
    res.json({ version: d.version, note: d.note, changed: d.changed });
  });

  router.get("/deck", async (req, res) => {
    const why = busyReason();
    if (why) return res.status(409).json({ error: why, busy: true });
    const d = await draftFile(staging, req.query.id);
    if (!d) return res.status(404).json({ error: "That draft is gone." });
    try {
      const n = /^\d{1,4}$/.test(req.query.item ?? "") ? Number(req.query.item) : undefined;
      const what = await target(d, n);
      if (!what) return res.status(404).json({ error: "That presentation isn't in the playlist file." });
      res.json(await deckOf({ ...what, conventions: await loadConventions(church()) }));
    } catch (err) {
      res.status(422).json({ error: `Couldn't draw that draft: ${err.message}` });
    }
  });

  // What the person picked, for Claude's "this one" (server/selection.js). Only ids are taken from the page.
  router.post("/selection", express.json(), async (req, res) => {
    const { id, item, picks } = req.body ?? {};
    const d = await draftFile(staging, id);
    if (!d || !Array.isArray(picks) || picks.length > MAX_PICKS) return res.status(400).json({ error: "Nothing to select there." });
    if (!picks.length) {
      await clearSelection(staging);
      return res.json({ picks: [] });
    }
    try {
      const what = await target(d, Number.isInteger(item) ? item : undefined);
      if (!what) return res.status(404).json({ error: "That presentation isn't in the playlist file." });
      const why = busyReason();
      if (why) return res.status(409).json({ error: why, busy: true });
      const deck = await deckOf({ ...what, conventions: await loadConventions(church()) });
      const found = picks.map((p) => pickOf(deck, p)).filter(Boolean);
      if (!found.length) return res.status(404).json({ error: "That slide has gone." });
      const readOnly = deck.readOnly;
      const where = {
        path: what.file,
        name: what.name,
        ...(readOnly ? { inside: what.inside, note_on_file: "Not a working copy: make one with refrain_make_copy, with this path and inside." } : {}),
        ...(!readOnly && d.id.startsWith("copy:") ? { copy_id: d.id.slice(5) } : {}),
      };
      await writeSelection(staging, { where, picks: found });
      res.json({ picks: found });
    } catch (err) {
      res.status(422).json({ error: `Couldn't record that: ${err.message}` });
    }
  });

  router.delete("/selection", async (_req, res) => {
    await clearSelection(staging);
    res.json({ picks: [] });
  });

  router.get("/image/:key", (req, res) => {
    if (!/^[0-9a-f]{64}$/.test(req.params.key)) return res.status(404).end();
    const file = path.join(drawnDir, `${req.params.key}.jpg`);
    if (!existsSync(file)) return res.status(404).end();
    res.set("Cache-Control", "private, max-age=86400, immutable").type("image/jpeg").sendFile(file);
  });

  router.get("/media/:deck/:n", async (req, res) => {
    const set = pictures.get(req.params.deck);
    const pic = set?.list[Number.parseInt(req.params.n, 10)];
    const src = pic ? pictureSource(pic, { cacheDir, workspace: set.workspace }) : null;
    const shown = src ? await shownCopy(src, cacheDir).catch(() => null) : null;
    if (!shown) return res.status(404).end();
    res.type(shown.type).sendFile(shown.file);
  });

  // The finished draft in Finder, to drag into ProPresenter's File › Import. macOS only.
  router.post("/reveal", async (req, res) => {
    const d = await draftFile(staging, req.body?.id);
    if (!d) return res.status(404).json({ error: "That draft is gone." });
    if (process.platform !== "darwin") return res.status(409).json({ error: `The file is ${d.file}` });
    execFile("/usr/bin/open", ["-R", d.file], (err) => (err ? res.status(500).json({ error: err.message }) : res.json({ ok: true })));
  });

  return router;
}
