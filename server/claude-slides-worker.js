/**
 * Reads one draft off Refrain's main thread for the MCP screen (server/claude-slides.js): each
 * slide as a list of things to draw (server/slide-scene.js), and which slides differ from the file
 * as it was copied. A bundle's media are copied into the picture cache under their content hash.
 * With `html`, also the browser drawing, for a computer without the Swift tool. Reads only.
 */
import { parentPort, workerData } from "node:worker_threads";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { presentationScenes } from "./slide-scene.js";
import { drawWithPictures, pictureSource } from "./slide-pictures.js";
import { entryKey, playlistsOf, structureOf } from "./claude-playlist.js";
import { twinsOf } from "./claude-twins.js";
import { followOnly, isTwinOnly } from "./typography.js";

const MEDIA = /\.(png|jpe?g|gif|tiff?|heic|bmp|webp|mp4|m4v|mov)$/i;

/**
 * The playlist a draft came from: the one playlist holding that presentation, each item with the
 * draft made of it, if there is one. `drafts` are those copied from this file, newest first.
 */
function playlist(lib, { source, drafts, id, maxEntryBytes }) {
  const entries = lib.readBundle(readFileSync(source), { maxEntryBytes });
  const data = entries.find((e) => e.name === "data");
  if (!data) throw new Error("This file holds no playlist.");
  const pros = new Map(entries.filter((e) => /\.pro$/i.test(e.name)).map((e) => [entryKey(e.name), e]));
  const uuids = new Map();
  const uuidOf = (key, bytes) => {
    if (!uuids.has(key)) uuids.set(key, lib.decodePresentation(bytes).doc.uuid?.string ?? null);
    return uuids.get(key);
  };
  // Which presentation each draft is: recorded when it was copied, else found by the document's own id.
  const entryOf = new Map();
  for (const d of drafts) {
    let key = d.inside ? entryKey(d.inside) : null;
    if (!key) {
      try {
        const want = lib.decodePresentation(lib.openFile(readFileSync(d.baseline ?? d.file), { maxEntryBytes }).pro).doc.uuid?.string;
        key = [...pros].find(([k, e]) => uuidOf(k, e.data) === want)?.[0] ?? null;
      } catch { key = null; }
    }
    if (key) entryOf.set(d.id, key);
  }
  const lists = playlistsOf(lib, data.data);
  const own = entryOf.get(id);
  const list = lists.find((l) => l.items.some((i) => i.entry && entryKey(i.entry) === own)) ?? lists[0];
  const draftOf = (key) => (own === key ? id : drafts.find((d) => entryOf.get(d.id) === key)?.id ?? null);
  const items = (list?.items ?? []).map((it, n) => {
    const key = it.entry ? entryKey(it.entry) : null;
    return { ...it, n, available: Boolean(key && pros.has(key)), entry: key && pros.has(key) ? pros.get(key).name : null, draft: key ? draftOf(key) : null };
  });
  return { name: list?.name ?? "", items, current: items.findIndex((i) => i.draft === id) };
}

try {
  const lib = await import("propresenter-bundle");
  const { file, inside, baseline, cacheDir, workspace, maxEntryBytes, html } = workerData;

  if (workerData.list) {
    parentPort.postMessage({ ok: true, ...playlist(lib, workerData.list) });
    process.exit(0);
  }

  /** One presentation: the file itself, or `name` inside a playlist, with the media it uses there. */
  const open = (from, name) => {
    const buf = readFileSync(from);
    if (!name) return { pro: lib.openFile(buf, { maxEntryBytes }).pro, media: lib.isZip(buf) ? lib.readBundle(buf, { maxEntryBytes }) : [] };
    const entries = lib.readBundle(buf, { maxEntryBytes });
    const pro = entries.find((e) => e.name === name);
    if (!pro) throw new Error("That presentation isn't in the playlist file.");
    const used = new Set((lib.decodePresentation(pro.data).doc.cues ?? []).flatMap(lib.mediaFilesOf));
    return { pro: pro.data, media: entries.filter((e) => used.has(e.name.split("/").pop())) };
  };

  const read = (from, name) => {
    const { pro, media } = open(from, name);
    const { doc } = lib.decodePresentation(pro);
    const cached = new Map();
    if (media.length) {
      mkdirSync(cacheDir, { recursive: true });
      for (const e of media) {
        if (!MEDIA.test(e.name)) continue;
        const name = `${createHash("sha256").update(e.data).digest("hex")}${path.extname(e.name).toLowerCase()}`;
        const to = path.join(cacheDir, name);
        if (!existsSync(to)) {
          const tmp = `${to}.${process.pid}.tmp`;
          writeFileSync(tmp, e.data);
          renameSync(tmp, to);
        }
        cached.set(e.name.split("/").pop(), name);
      }
    }
    const picture = (name, rel) => (MEDIA.test(name) ? pictureSource({ name, rel, cached: cached.get(name) ?? null }, { cacheDir, workspace }) : null);
    const scenes = presentationScenes(doc, { picture });
    // What a slide is, for telling whether it changed: its whole cue (words, style, macros, notes),
    // its group and what is drawn (media carried from an earlier slide included).
    const cues = new Map((doc.cues ?? []).map((c) => [c.uuid?.string, c]));
    const groups = new Map((doc.cue_groups ?? []).flatMap((g) => (g.cue_identifiers ?? []).map((id) => [id.string, g.group])));
    const slides = scenes.map(({ id, scene }) => {
      const cue = cues.get(id);
      const slide = (cue?.actions ?? []).find((a) => a.slide);
      const group = groups.get(id);
      return {
        id,
        scene,
        group: group?.name ?? "",
        groupColor: group?.color ? [group.color.red ?? 0, group.color.green ?? 0, group.color.blue ?? 0] : null,
        label: slide?.label?.text ?? "",
        labelColor: slide?.label?.color ? [slide.label.color.red ?? 0, slide.label.color.green ?? 0, slide.label.color.blue ?? 0] : null,
        enabled: cue?.isEnabled !== false,
        notes: lib.notesOf(slide) ?? "",
        mark: createHash("sha256").update(JSON.stringify([cue, group?.name ?? "", scene])).digest("hex"),
      };
    });
    return { doc, cached, slides };
  };

  const now = read(file, inside);
  const before = baseline ? read(baseline) : null;
  const was = new Map((before?.slides ?? []).map((s) => [s.id, s]));
  const slides = now.slides.map((s) => {
    const old = was.get(s.id);
    const changed = Boolean(before) && (!old || old.mark !== s.mark);
    return { ...s, changed, added: Boolean(before) && !old, before: changed && old ? old.scene : null };
  });
  const removed = before ? before.slides.filter((s) => !now.slides.some((n) => n.id === s.id)).length : 0;

  let drawn = null;
  let pictures = [];
  if (html) {
    const out = drawWithPictures(lib, now.doc, { cached: now.cached, cacheDir, workspace, url: (n) => `/api/claude/media/__DECK__/${n}` });
    drawn = out.drawn.map((d) => ({ id: d.id, html: d.html, fonts: d.fonts, width: d.width }));
    pictures = out.pictures;
  }
  const structure = structureOf(now.doc);
  const words = new Map(lib.toModel(now.doc).groups.flatMap((g) => g.slides.map((s) => [s.uuid, s.elements.map((e) => e.text ?? "").join(" ")])));
  // The boxes that are drawn, for pointing at one.
  const hidden = new Set((now.doc.cues ?? []).flatMap((c) => (c.actions ?? []).flatMap((a) => (a.slide?.presentation?.base_slide?.elements ?? []).filter((e) => e.element?.hidden).map((e) => e.element.uuid?.string))));
  const boxes = new Map(lib.toModel(now.doc).groups.flatMap((g) => g.slides.map((s) => [s.uuid, s.elements.filter((e) => !hidden.has(e.uuid)).map((e) => ({ id: e.uuid, name: e.name, kind: e.kind, font: e.fontName, caps: e.caps, words: String(e.text ?? "").slice(0, 2000), ...e.bounds }))])));
  for (const s of slides) s.boxes = boxes.get(s.id) ?? [];
  // A slide one look has on purpose (the church's own rule) is left out of pairing, so those around it still pair.
  const groupName = (id) => structure.groups.find((g) => g.slides.includes(id))?.name;
  for (const s of slides) s.extra = isTwinOnly({ group: groupName(s.id), label: s.label, boxes: boxes.get(s.id) ?? [] }, workerData.twinOnly);
  const inOrder = slides.map((s) => ({ s, group: groupName(s.id), label: s.label }));
  for (const x of followOnly(inOrder, workerData.follow)) x.s.extra = true;
  const twins = twinsOf(structure, slides.filter((s) => !s.extra).map((s) => ({ id: s.id, label: s.label, words: words.get(s.id) ?? "" })), workerData.conventions);
  for (const s of slides) Object.assign(s, twins.of.get(s.id) ?? {});
  parentPort.postMessage({ ok: true, slides, removed, drawn, pictures, structure, lanes: twins.lanes });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err?.message ?? String(err) });
}
