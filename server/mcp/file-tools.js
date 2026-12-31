/**
 * The general tools: open any ProPresenter document (.pro, .probundle, .protheme), read it slide by slide,
 * check it, and change it, without ProPresenter and without Refrain's Bundles setting. Specific jobs (a
 * sermon, a skit, tidying a theme) are skills that use these; nothing here knows about any of them.
 *
 * NOTHING THE PERSON GAVE IS EVER CHANGED. A change is made on a working copy in the staging folder
 * (refrain_make_copy), each change is checked and written by temp file and rename, and a new presentation is written
 * there too, never over another file. Paths go through paths.js first, which keeps every tool away from
 * ProPresenter's database. A document with fields the reader does not understand can be read but not copied
 * for changing, so nothing in it is quietly lost.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { writeFile, rename, readFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { openablePath, mediaPath, forbiddenReason } from "./paths.js";
import { describeAction, buildAction, matchesAction, workspaceIndex } from "./actions.js";
import { survivesRewrite } from "./lossless.js";
import { baselineName } from "../drafts.js";
import { themeAccess, themesDir, createThemeLibrary, mightHoldTheme } from "../theme-library.js";

const lib = () => import("propresenter-bundle");
const COPY_ID = /^[a-f0-9-]{36}$/;
const WORDS_SHORT = 160;

/** A file name a person gives, kept to characters every file system accepts. */
const cleanName = (s) => [...String(s ?? "")].map((ch) => (ch.charCodeAt(0) < 32 || '/\\:*?"<>|'.includes(ch) ? " " : ch)).join("").replace(/\s+/g, " ").trim().slice(0, 80);
/** A slide's label: any characters a person types (a colon in "Romans 12:2"), on one line. */
const cleanLabel = (s) => [...String(s ?? "")].map((ch) => (ch.charCodeAt(0) < 32 ? " " : ch)).join("").replace(/\s+/g, " ").trim().slice(0, 120);
// Said in words: a bare ellipsis reads as part of the slide.
const cutAt = (s, n) => (s.length > n ? `${s.slice(0, n)} [cut here, ${s.length - n} more characters]` : s);
const short = (s) => cutAt(s, WORDS_SHORT);

async function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

/** A new file in `dir` named `base` + `ext`, numbered rather than written over anything. */
function freshPath(dir, base, ext) {
  mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `${base}${ext}`);
  for (let n = 2; existsSync(file); n++) file = path.join(dir, `${base} ${n}${ext}`);
  return file;
}

// Where a person can watch the work: Refrain draws working copies and built bundles as they change.
const SEE_IT = "Refrain's MCP screen draws it, and redraws it as it changes.";

const copyDir = (staging, id) => {
  if (!COPY_ID.test(id ?? "")) throw new Error("That is not a copy id. refrain_make_copy gives one.");
  const dir = path.join(staging, "copies", id);
  if (!existsSync(path.join(dir, "copy.json"))) throw new Error(`No working copy ${id}. Make one with refrain_make_copy.`);
  return dir;
};

/**
 * Refuses a theme the church hasn't ticked in Refrain (Prep › Bundles › Themes), and an export of several,
 * which has to be uploaded there first. Anything that isn't a theme passes, whatever its file name says. A
 * working copy was made from a ticked theme, so only a document named by path comes here.
 */
async function requireThemeTicked(bytes, file, env) {
  if (!mightHoldTheme(bytes)) return;
  const access = await themeAccess(bytes, { dir: themesDir(env.config, env.root), lib: await lib() });
  if (!access.theme || access.allowed) return;
  if (access.many) throw new Error(`${path.basename(file)} holds ${access.many} themes. Upload it in Refrain (Prep › Bundles › Themes) to look at each one and tick the ones to use. refrain_list_themes gives the ticked ones.`);
  throw new Error(`The theme "${access.name}" isn't ticked for use here. Tick it in Refrain: Prep › Bundles › Themes. refrain_list_themes gives the ticked ones.`);
}

/** The themes the church has ticked in Refrain, with the full path of each to open. */
export async function listThemesTool(_args, env) {
  const dir = themesDir(env.config, env.root);
  const lib = createThemeLibrary({ dir });
  const all = await lib.list();
  const themes = all.filter((t) => t.allowed).map((t) => ({ name: t.name, path: lib.fileOf(t.id) }));
  return {
    themes,
    not_ticked: all.length - themes.length,
    note: themes.length
      ? "Only these themes open. Others are refused until someone ticks them in Refrain: Prep › Bundles › Themes."
      : "No theme is ticked. Upload the church's theme export in Refrain (Prep › Bundles › Themes) and tick the ones to use.",
  };
}

/** The bytes a tool works on: a document the person named by path, or one of the working copies. */
async function source(args, env) {
  if (args.copy_id) {
    const dir = copyDir(env.staging, args.copy_id);
    const meta = JSON.parse(readFileSync(path.join(dir, "copy.json"), "utf8"));
    const file = path.join(dir, meta.file);
    return { bytes: await readFile(file), where: file, copy: { id: args.copy_id, dir, meta } };
  }
  const file = openablePath(args.path);
  const bytes = await readFile(file);
  await requireThemeTicked(bytes, file, env);
  if (args.inside === undefined) return { bytes, where: file, copy: null };
  return { bytes: await fromPlaylist(bytes, args.inside, file), where: `${file} › ${args.inside}`, copy: null };
}

const isPlaylist = (p, bytes) => p.isZip(bytes) && p.readBundle(bytes).some((e) => e.name === "data");

/**
 * One presentation inside a playlist file, as a bundle of its own with the media it uses from the playlist,
 * so it can be read, copied and changed like any other.
 */
async function fromPlaylist(bytes, inside, file) {
  const p = await lib();
  if (!isPlaylist(p, bytes)) throw new Error(`${path.basename(file)} is not a playlist, so there is nothing inside it to open.`);
  // Read from the zip's own entries, not the playlist's index: the presentations open even when the
  // package can't read that index (seen on ProPresenter 21 exports).
  const entries = p.readBundle(bytes);
  const presentations = entries.filter((e) => /\.pro$/i.test(e.name));
  const want = String(inside).toLowerCase().replace(/\.pro$/, "");
  const pro = presentations.find((e) => e.name.toLowerCase().replace(/\.pro$/, "") === want);
  if (!pro) throw new Error(`No presentation ${inside} in this playlist. It holds: ${presentations.map((e) => e.name).join(", ") || "none"}.`);
  const { doc } = p.decodePresentation(pro.data);
  const used = new Set((doc.cues ?? []).flatMap(p.mediaFilesOf));
  const media = entries.filter((e) => e !== pro && used.has(e.name.split("/").pop()));
  return p.writeBundle([{ name: pro.name, data: pro.data }, ...media]);
}

/** A document decoded, whatever its kind, with what writing it back needs. */
async function decode(bytes) {
  const p = await lib();
  notesReader ??= p.notesOf;
  if (isPlaylist(p, bytes)) {
    let r;
    try {
      r = p.readPlaylistFile(bytes);
    } catch {
      // The index can't be read: list what the file carries, which `inside` still opens.
      const names = p.readBundle(bytes).map((e) => e.name);
      const presentations = names.filter((n) => /\.pro$/i.test(n));
      r = { playlists: [], presentations, media: names.filter((n) => n !== "data" && !/\.pro$/i.test(n)), unknown: 0 };
    }
    return { kind: "proplaylist", name: r.playlists[0]?.name ?? "", unknown: Array(r.unknown).fill(null), playlist: r };
  }
  if (p.isZip(bytes) && p.readBundle(bytes).some((e) => /(^|\/)Theme$/.test(e.name))) {
    const t = p.readThemeFile(bytes);
    return { kind: "protheme", name: t.file.name ?? "", doc: t.doc, schema: t.schema, unknown: t.unknown, file: t.file, theme: t.model };
  }
  const file = p.openFile(bytes);
  const { doc, unknown, schema } = p.decodePresentation(file.pro);
  return { kind: file.kind, name: doc.name ?? "", doc, schema, unknown, file, model: p.toModel(doc) };
}

/** A presentation slide's notes as text, read with the package once it is loaded (decode loads it first). */
let notesReader = null;
const transitionOf = (cue) => {
  const t = (cue?.actions ?? []).find((a) => a.slide)?.slide?.presentation?.transition;
  return t ? { name: t.effect?.name ?? null, seconds: t.duration ?? null } : null;
};
const notesOf = (cue) => (notesReader && cue ? notesReader((cue.actions ?? []).find((a) => a.slide)) : "");

/** Every slide, numbered from 1 in the order ProPresenter shows them, in one shape for both kinds. */
const hexOf = (c) => (c ? `#${["red", "green", "blue"].map((k) => Math.round(Math.min(1, Math.max(0, c[k] ?? 0)) * 255).toString(16).padStart(2, "0")).join("")}` : null);

function slidesOf(d, { full = false } = {}) {
  if (d.kind === "proplaylist") throw new Error(`This is a playlist. Name a presentation in it with inside: ${d.playlist.presentations.join(", ") || "(it holds none)"}.`);
  const box = (e) => ({ id: e.uuid, name: e.name, kind: e.kind, words: full ? e.text : short(e.text), ...(e.links?.length ? { linked_to: e.links } : {}),
    ...(full ? {
      role: e.role, bounds: e.bounds, font: e.fontName, font_family: e.fontFamily, size: e.fontSize, caps: e.caps, picture: e.media,
      // Effects only when set, so an ordinary box stays short.
      ...(e.list ? { list: e.list } : {}), ...(e.textOutline ? { text_outline: e.textOutline } : {}), ...(e.textShadow ? { text_shadow: e.textShadow } : {}),
      ...(e.feather ? { feather: e.feather } : {}), ...(e.margins ? { margins: e.margins } : {}), ...(e.shape ? { shape: e.shape } : {}),
    } : {}) });
  // Every action the slide fires besides showing itself, in plain words.
  const actions = (list) => (list ?? []).map(describeAction).filter(Boolean);
  if (d.kind === "protheme") {
    return d.theme.slides.map((s, i) => ({ number: i + 1, id: s.uuid, name: s.name, boxes: s.elements.map(box), macros: s.macros.map((m) => m.name),
      ...(full ? { size: s.size, actions: actions(d.doc.slides[i]?.actions) } : {}) }));
  }
  const cueById = new Map((d.doc.cues ?? []).map((c) => [c.uuid?.string, c]));
  const labelColor = (id) => hexOf((cueById.get(id)?.actions ?? []).find((a) => a.slide)?.label?.color);
  let n = 0;
  return d.model.groups.flatMap((g) => g.slides.map((s) => ({ number: ++n, id: s.uuid, group: g.name, label: s.label, ...(labelColor(s.uuid) ? { label_color: labelColor(s.uuid) } : {}), enabled: s.enabled,
    boxes: s.elements.map(box), macros: s.macros.map((m) => m.name),
    ...(full ? { media: s.media, actions: actions(cueById.get(s.uuid)?.actions), notes: notesOf(cueById.get(s.uuid)), transition: transitionOf(cueById.get(s.uuid)) } : {}) })));
}

const describe = (src) => (src.copy ? { copy_id: src.copy.id, file: src.where } : { file: src.where });

/**
 * A slide in a line, for the first look at a file: what it says and how many boxes, not every box. Results
 * cost the assistant's allowance, so the full list comes only when asked for (boxes: true) or a slide at a
 * time (refrain_read_slide).
 */
const brief = (s) => {
  const { boxes, enabled, macros, ...rest } = s;
  delete rest.id;
  const words = boxes.map((b) => b.words).filter(Boolean).join(" / ");
  // Only what says something: a slide's id is in refrain_read_slide, and an enabled slide or no macros is the usual case.
  return { ...rest, words: cutAt(words, 120), boxes: boxes.length, ...(enabled === false ? { enabled } : {}), ...(macros?.length ? { macros } : {}) };
};

export async function openTool(args, env) {
  const src = await source(args, env);
  const d = await decode(src.bytes);
  if (d.kind === "proplaylist") {
    const pl = d.playlist;
    return {
      ...describe(src), kind: d.kind, name: d.name, slide_count: 0, can_change: false, unreadable_fields: d.unknown.length,
      playlists: pl.playlists, presentations: pl.presentations, media: pl.media.length, slides: [],
      next: "Open a presentation in it with inside: its file name (refrain_open, refrain_read_slide, refrain_check, refrain_make_copy). A playlist itself is read, not changed.",
    };
  }
  const slides = args.boxes === true ? slidesOf(d) : slidesOf(d).map(brief);
  return {
    ...describe(src), kind: d.kind, name: d.name, slide_count: slides.length,
    ...(d.kind === "protheme" ? { pictures: d.file.assets.map((a) => a.file) } : {
      arrangements: d.model.arrangements, media: d.model.media,
      playing_arrangement: (d.doc.arrangements ?? []).find((a) => a.uuid?.string === d.doc.selected_arrangement?.string)?.name ?? null,
    }),
    unreadable_fields: d.unknown.length,
    can_change: d.unknown.length === 0 || (d.kind !== "protheme" && survivesRewrite(await lib(), d.file.pro)),
    slides,
  };
}

/** A slide by its number (from 1), its id, or its label or name when only one slide has it. */
function pickSlide(slides, which) {
  if (typeof which === "number" || /^\d+$/.test(String(which))) {
    const s = slides[Number(which) - 1];
    if (!s) throw new Error(`No slide ${which}. This file has slides 1 to ${slides.length}.`);
    return s;
  }
  const byId = slides.find((x) => x.id === which);
  if (byId) return byId;
  const want = String(which ?? "").trim().toLowerCase();
  const named = slides.filter((x) => (x.label ?? x.name ?? "").trim().toLowerCase() === want);
  if (named.length === 1) return named[0];
  if (named.length > 1) throw new Error(`${named.length} slides are called "${which}" (${named.map((x) => x.number).join(", ")}): give its number.`);
  throw new Error(`No slide ${which}. This file has slides 1 to ${slides.length}.`);
}

export async function readSlideTool(args, env) {
  const src = await source(args, env);
  const d = await decode(src.bytes);
  return { ...describe(src), kind: d.kind, slide: pickSlide(slidesOf(d, { full: true }), args.slide) };
}

// How a file is put together, mostly inherited from the masters it was copied from: nothing shows wrong.
const HOUSEKEEPING = new Set(["unnamed-box", "same-name", "object-order", "unknown-field", "macros-not-checked", "media-not-checked"]);

/** One line per kind of housekeeping: how many, where the first few are, and one said in full. */
function summarise(findings) {
  return [...new Set(findings.map((f) => f.code))].map((code) => {
    const of = findings.filter((f) => f.code === code);
    const slides = [...new Set(of.map((f) => f.slide).filter(Boolean))];
    return { code, count: of.length, ...(slides.length ? { slides: slides.slice(0, 3), ...(slides.length > 3 ? { more_slides: slides.length - 3 } : {}) } : {}), example: of[0].message };
  });
}

export async function checkTool(args, env) {
  const src = await source(args, env);
  const p = await lib();
  const d = await decode(src.bytes);
  const findings = [];
  if (d.kind === "protheme") {
    const c = p.checkThemeBytes(d.file.theme);
    if (!c.ok) findings.push({ severity: "problem", code: "unreadable", slide: null, box: null, message: c.error ?? `${c.unknown.length} field(s) this reader does not understand; the theme can be read but not changed here.` });
  } else {
    findings.push(...p.checkFile(src.bytes).findings);
  }
  // Names, for tidying: a box with none, or two boxes on one slide with the same one.
  for (const s of slidesOf(d)) {
    const where = s.name ?? `${s.group} / ${s.label}`;
    const seen = new Map();
    for (const b of s.boxes) {
      if (!b.name) findings.push({ severity: "note", code: "unnamed-box", slide: where, box: b.id, message: `A ${b.kind} box with no name.` });
      else seen.set(b.name, (seen.get(b.name) ?? 0) + 1);
    }
    for (const [name, count] of seen) if (count > 1) findings.push({ severity: "note", code: "same-name", slide: where, box: name, message: `${count} boxes on this slide are all called "${name}".` });
  }
  let unchecked;
  if (d.kind !== "protheme" && d.kind !== "proplaylist") {
    try {
      const drawn = await layoutFindings(env, src, d);
      // Real lines beat the package's guess from a font table it doesn't have.
      findings.splice(0, findings.length, ...findings.filter((f) => f.code !== "overflow" && f.code !== "one-word-line"), ...drawn);
    } catch (err) {
      findings.push(...await wrongGlyphs(env, slidesOf(d, { full: true })));
      unchecked = `Line breaks, cut-off words, highlights and marks weren't checked, and any overflow above is a guess: ${err.message}`;
    }
  }
  const housekeeping = summarise(findings.filter((f) => HOUSEKEEPING.has(f.code)));
  return { ...describe(src), kind: d.kind, findings: findings.filter((f) => !HOUSEKEEPING.has(f.code)), ...(housekeeping.length ? { housekeeping } : {}), ...(unchecked ? { unchecked } : {}) };
}

export async function makeCopyTool(args, env) {
  const { staging } = env;
  const file = openablePath(args.path);
  const bytes = args.inside === undefined ? await readFile(file) : await fromPlaylist(await readFile(file), args.inside, file);
  await requireThemeTicked(bytes, file, env);
  const d = await decode(bytes);
  if (d.kind === "proplaylist") throw new Error("A playlist is read, not changed. Copy a presentation in it with inside: its file name.");
  // Fields the schema doesn't name are fine when this file is proven to keep them (lossless.js).
  if (d.unknown.length && !(d.kind !== "protheme" && survivesRewrite(await lib(), d.file.pro))) throw new Error(`${path.basename(file)} holds ${d.unknown.length} field(s) this reader does not understand and could not be shown to keep, so it is not copied for changing: something in it could be lost. It can still be opened and read.`);
  const id = randomUUID();
  const dir = path.join(staging, "copies", id);
  mkdirSync(dir, { recursive: true });
  // A presentation from inside a playlist becomes a bundle of its own, carrying its media.
  const ext = args.inside === undefined ? path.extname(file) : ".probundle";
  const name = cleanName(args.name) || `${args.inside === undefined ? path.basename(file, path.extname(file)) : path.basename(String(args.inside), ".pro")} (edited)`;
  await atomicWrite(path.join(dir, `${name}${ext}`), bytes);
  // As it was copied, so Refrain can mark the slides changed since and show each one beside its original.
  await atomicWrite(path.join(dir, baselineName(`${name}${ext}`)), bytes);
  await atomicWrite(path.join(dir, "copy.json"), JSON.stringify({ source: file, ...(args.inside === undefined ? {} : { inside: String(args.inside) }), file: `${name}${ext}`, kind: d.kind, made: new Date().toISOString() }));
  return { copy_id: id, file: path.join(dir, `${name}${ext}`), kind: d.kind, name, from: file, ...(d.kind === "protheme" ? {} : { see_it: SEE_IT }) };
}

/**
 * What a save changed, in one line for a person watching the draft in Refrain:
 * "Changed slides 3, 5 (words, text color); groups", or "Changed \"Harvest Supper\" (words)" by name.
 */
function changeNote(slides, fields, also = []) {
  const nums = [...new Set(slides)];
  // Slides by number ("slides 3, 5"), or by name when the tool knows them by name ("Harvest Supper").
  const which = nums.every((n) => typeof n === "number") ? `slide${nums.length === 1 ? "" : "s"} ${nums.join(", ")}` : nums.map((n) => `"${n}"`).join(", ");
  const head = nums.length ? `${which}${fields.length ? ` (${[...new Set(fields)].map((k) => k.replace(/_/g, " ")).join(", ")})` : ""}` : null;
  const parts = [head, ...also].filter(Boolean);
  return parts.length ? `Changed ${parts.join("; ")}` : "Changed";
}

/**
 * A changed document back into the working copy, checked first. The copy's copy.json then says when and
 * what changed, which Refrain's Bundles screen shows above the redrawn slides.
 */
async function saveCopy(src, d, note) {
  const p = await lib();
  let out;
  if (d.kind === "protheme") out = await p.writeTheme(d.file, d.doc, d.schema);
  else {
    const pro = p.encodePresentation(d.schema, d.doc);
    const check = p.checkPresentationBytes(pro);
    if (!check.stable || (check.unknown.length && !survivesRewrite(p, pro))) throw new Error(`The changed presentation did not pass the check (${check.error ?? "something would be lost on re-read"}); the copy was not changed.`);
    const entries = p.readBundle(src.bytes).map((e) => (e.name === d.file.proName ? { name: e.name, data: pro } : e));
    const have = new Set(entries.map((e) => e.name));
    out = d.kind === "pro" ? pro : await p.writeBundle([...entries, ...(d.newMedia ?? []).filter((e) => !have.has(e.name))]);
  }
  await atomicWrite(src.where, out);
  if (src.copy) await atomicWrite(path.join(src.copy.dir, "copy.json"), JSON.stringify({ ...src.copy.meta, changed: new Date().toISOString(), note: note || "Changed" }));
}

const changeable = (args) => {
  if (!args.copy_id) throw new Error("Changes are made on a working copy: make one with refrain_make_copy, then pass its copy_id.");
};

const NUMBER = (v) => typeof v === "number" && Number.isFinite(v);

/** A font's family, from a box in this file that already uses it; else the person has to say. */
function familyOf(d, name) {
  const boxes = d.kind === "protheme" ? d.theme.slides.flatMap((s) => s.elements) : d.model.groups.flatMap((g) => g.slides.flatMap((s) => s.elements));
  const family = boxes.find((e) => e.fontName === name && e.fontFamily)?.fontFamily;
  if (!family) throw new Error(`No box in this file uses ${name} yet, so its family isn't known: give font_family too (e.g. Helvetica Neue).`);
  return family;
}
const plainWords = (w) => w.replace(/\*\*/g, "").trim();

/**
 * A box whose words come from somewhere else (a linked box). One linked to its own slide's label shows the
 * label, so new words for it are the slide's new label: returns the label and a setter. Any other link that
 * supplies words is refused, naming where the words come from. Null for an ordinary box.
 */
function labelLinked(p, hit, at) {
  const from = p.linksOf(hit.wrapper).find((l) => l.words);
  if (!from) return null;
  const name = hit.element.name || hit.element.uuid?.string;
  if (from.kind === "slide_Label_Text" && !from.next) {
    if (!hit.action) throw new Error(`${at}the box "${name}" shows the slide label. In a theme, each presentation slide supplies its own label, so there are no words to set here. Nothing was saved.`);
    const a = hit.action, cue = hit.cue;
    return {
      text: a.label?.text ?? cue.name ?? "",
      set: (words) => {
        if (cue.name === (a.label?.text ?? cue.name)) cue.name = words;
        a.label = { ...(a.label ?? {}), text: words };
        return words;
      },
    };
  }
  throw new Error(`${at}the box "${name}" shows the ${from.name}, not words of its own. ${from.next ? "Change the next slide's label instead." : "Change it where it comes from."} Nothing was saved.`);
}
const boundsOf = (el) => {
  const b = el.bounds ?? {};
  return { x: b.origin?.x ?? 0, y: b.origin?.y ?? 0, width: b.size?.width ?? 0, height: b.size?.height ?? 0 };
};

/**
 * Any number of changes to boxes on a working copy, by box id: its name, its words (with a type size if
 * wanted), its position and size. All are applied in memory and checked first; if one is wrong, none is saved.
 */
export async function editBoxesTool(args, env) {
  changeable(args);
  if (!Array.isArray(args.changes) || !args.changes.length) throw new Error("changes is a list of { box, name, words, type_size, x, y, width, height }: the box's id and what to change.");
  const p = await lib();
  const src = await source(args, env);
  const d = await decode(src.bytes);
  const where = new Map(p.elementsOf(d.doc).map((x) => [x.element.uuid?.string, x]));
  const done = [];
  for (const [i, c] of args.changes.entries()) {
    const at = `Change ${i + 1}`;
    const hit = where.get(c?.box);
    if (!hit) throw new Error(`${at}: no box with the id ${c?.box} in this file. Nothing was saved.`);
    const el = hit.element;
    const changed = {};
    if (c.name !== undefined) {
      const before = el.name ?? "";
      p.renameElement(d.doc, c.box, c.name);
      changed.name = [before, el.name];
    }
    if (c.words !== undefined || c.type_size !== undefined) {
      if (c.words !== undefined && typeof c.words !== "string") throw new Error(`${at}: give the words (**double asterisks** for bold, "" to empty the box), with a type_size if it should change. Nothing was saved.`);
      if (!el.text?.rtf_data) throw new Error(`${at}: the box "${el.name || c.box}" holds no words to replace. Nothing was saved.`);
      if (c.type_size !== undefined && !(NUMBER(c.type_size) && c.type_size >= 4 && c.type_size <= 1000)) throw new Error(`${at}: type_size is points, from 4 to 1000. Nothing was saved.`);
      const written = () => p.readableText(Buffer.from(el.text.rtf_data).toString("latin1"));
      if (c.words === undefined) {
        resize(p, el, c.type_size);
        changed.type_size = c.type_size;
      } else {
      const label = labelLinked(p, hit, `${at}: `);
      const before = label ? label.text : written();
      const words = c.words.trim() ? c.words : "";
      if (!words) keepFont(p, el);
      p.setText({ element: el }, words ? p.markdownRuns(words) : [], c.type_size);
      if (label) changed.label = [before, label.set(cleanLabel(plainWords(words)))];
      else changed.words = [before, written()];
      if (c.type_size !== undefined) changed.type_size = c.type_size;
      }
    }
    const move = ["x", "y", "width", "height"].filter((k) => c[k] !== undefined);
    if (move.length) {
      for (const k of move) if (!NUMBER(c[k]) || ((k === "width" || k === "height") && c[k] <= 0)) throw new Error(`${at}: ${k} must be a number${k === "width" || k === "height" ? " above 0" : ""}. Nothing was saved.`);
      const before = boundsOf(el);
      const next = { ...before, ...Object.fromEntries(move.map((k) => [k, c[k]])) };
      el.bounds = { ...el.bounds, origin: { x: next.x, y: next.y }, size: { width: next.width, height: next.height } };
      changed.position = [before, next];
    }
    // The slide editor's text settings, each where ProPresenter keeps it (package format.js).
    const text = (key, fn) => { if (c[key] !== undefined) { fn(c[key]); changed[key] = c[key]; } };
    try {
      text("text_color", (v) => p.setTextColor(hit.wrapper, v));
      text("align", (v) => p.setAlignment(hit.wrapper, v));
      text("vertical_align", (v) => p.setVerticalAlignment(hit.wrapper, v));
      text("fit", (v) => p.setTextFit(hit.wrapper, v));
      text("capitals", (v) => { p.setCapitals(hit.wrapper, v); coverCapitals(p, hit.wrapper); });
      text("line_spacing", (v) => p.setLineSpacing(hit.wrapper, v));
      text("list", (v) => p.setList(hit.wrapper, listWithIndent(p, v, hit, d)));
      text("text_outline", (v) => p.setTextOutline(hit.wrapper, v));
      text("text_shadow", (v) => p.setTextShadow(hit.wrapper, v));
      text("margins", (v) => p.setMargins(hit.wrapper, v));
      if (c.feather !== undefined) { p.setFeather(hit.wrapper, c.feather); changed.feather = c.feather; }
      text("font", (v) => p.setFont(hit.wrapper, { name: v, family: c.font_family ?? familyOf(d, v) }));
      const look = Object.fromEntries(["fill", "outline", "outline_width", "shadow", "rotation", "opacity", "hidden", "locked"].filter((k) => c[k] !== undefined).map((k) => [k, c[k]]));
      if (Object.keys(look).length) { p.setBoxStyle(hit.wrapper, look); Object.assign(changed, look); }
      if (c.picture !== undefined) {
        if (!el.fill?.media) throw new Error("this box holds no picture to replace; add one with refrain_edit_slides add_media as a box.");
        const { info, workspace } = await newMedia(p, d, env, c.picture);
        if (info.kind === "audio") throw new Error("a sound can't fill a box.");
        el.fill.media = p.mediaObject(info, workspace, el.fill.media);
        el.fill.enable = true;
        const cut = cropTo(el.fill.media, info, el.bounds ?? {}, { fit: c.picture_fit, focus: c.picture_focus });
        changed.picture = info.file;
        if (cut) changed.cropped = cut;
      }
      if (c.arrange !== undefined) {
        const made = p.arrangeBox(hit.base, hit.wrapper, c.arrange);
        changed.arrange = c.arrange;
        if (made) changed.new_box = made;
      }
    } catch (err) {
      throw new Error(`${at}: ${err.message} Nothing was saved.`);
    }
    if (!Object.keys(changed).length) throw new Error(`${at}: nothing to change for box ${c.box}. Nothing was saved.`);
    done.push({ box: c.box, slide: hit.slide, changed });
  }
  const original = await decode(src.bytes);
  const highlights = d.kind === "protheme" ? [] : await fitBars(p, env, src, original, d, rewordedSlides(p, original, d));
  await saveCopy(src, d, changeNote(done.map((x) => x.slide), done.flatMap((x) => Object.keys(x.changed))));
  return { copy_id: args.copy_id, file: src.where, changes: done, ...(highlights.length ? { highlights_fitted: highlights } : {}) };
}

/**
 * A list's hanging indent when none is given and the box has none: the one the
 * other lists in this file use (owner, 2026-11-04), so a new list matches what
 * the team made; else the package's 80 points.
 */
function listWithIndent(p, spec, hit, d) {
  if (spec === "none" || spec === null) return spec;
  const s = typeof spec === "string" ? { style: spec } : { ...spec };
  if (s.indent !== undefined || hit.element.text?.attributes?.paragraph_style?.head_indent) return s;
  const seen = new Map();
  for (const x of p.elementsOf(d.doc)) {
    const ps = x.element.text?.attributes?.paragraph_style;
    if (x.element !== hit.element && ps?.text_list?.is_enabled && ps.head_indent > 0) seen.set(ps.head_indent, (seen.get(ps.head_indent) ?? 0) + 1);
  }
  const common = [...seen].sort((a, b) => b[1] - a[1])[0];
  return common ? { ...s, indent: common[0] } : s;
}

/** New words for a copied slide's boxes, found by the ids they had on the original, and its label. */
/** A new type size over the same words, each run keeping its face, weight and colour. */
function resize(p, el, size) {
  const t = el.text;
  t.rtf_data = Buffer.from(Buffer.from(t.rtf_data).toString("latin1").replace(/\\fs\d+/g, `\\fs${Math.round(size * 2)}`), "latin1");
  if (t.attributes?.font) t.attributes.font = { ...t.attributes.font, size };
  for (const c of t.attributes?.custom_attributes ?? []) {
    if (c._unknown_12?.length) c._unknown_12 = [p.writeRangeFont({ ...p.readRangeFont(c._unknown_12[0]), size })];
  }
}

/** An emptied box has no styled words left to take the face from, so the face is noted on the box. */
function keepFont(p, el) {
  const raw = (el.text.attributes?.custom_attributes ?? []).find((c) => c._unknown_12?.length)?._unknown_12[0];
  if (!raw) return;
  const { name, family, size } = p.readRangeFont(raw);
  el.text.attributes.font = { ...el.text.attributes.font, name, family, size };
}

/** The package measures a capitals range from the old font ranges, so it is stretched to all the words. */
function coverCapitals(p, wrapper) {
  const attrs = wrapper.element.text.attributes;
  const length = p.textOf(wrapper).replace(/\*\*/g, "").length;
  for (const c of attrs.custom_attributes ?? []) if (c.capitalization) c.range = { ...(c.range ?? {}), end: length };
}

/**
 * The boxes that show a slide's label keep a copy of its words with their styling, as long as the old
 * label: written again, so capitals and font cover all of the new one.
 */
function relabel(p, cue, label, written = new Set()) {
  if (!label) return;
  for (const x of p.elementsOf({ cues: [cue] })) {
    // A box just given words has them, with their styling, already.
    if (!written.has(x.element) && p.showsOwnLabel(x.wrapper) && x.element.text?.rtf_data) p.setText({ element: x.element }, [{ text: label, bold: false }]);
  }
}

function newWords(p, copy, before, want, at, number) {
  // Copies keep the order of everything, so a box is found in the copy where it was in the original.
  const after = p.elementsOf({ cues: [copy] });
  let labelFromWords = null;
  const written = new Set();
  for (const [boxId, words] of Object.entries(want.words ?? {})) {
    const k = before.findIndex((x) => x.element.uuid?.string === boxId);
    if (k < 0) throw new Error(`${at}: slide ${number} has no box ${boxId}.`);
    if (typeof words !== "string" || !after[k].element.text?.rtf_data) throw new Error(`${at}: box ${boxId} takes no words, or none were given.`);
    // A box showing its slide's label takes its new words as the label.
    if (labelLinked(p, after[k], `${at}: `)) labelFromWords = plainWords(words);
    p.setText({ element: after[k].element }, p.markdownRuns(words));
    written.add(after[k].element);
  }
  if (typeof want.label === "string" && labelFromWords !== null && cleanLabel(want.label) !== cleanLabel(labelFromWords)) {
    throw new Error(`${at}: a box on it shows the slide label, so its words and the label must be the same ("${labelFromWords}" and "${want.label}"). Give one of them.`);
  }
  const label = typeof want.label === "string" ? want.label : labelFromWords;
  if (label !== null) {
    copy.name = cleanLabel(label);
    for (const a of copy.actions ?? []) if (a.slide) a.label = { ...(a.label ?? {}), text: copy.name };
    relabel(p, copy, copy.name, written);
  }
}

/**
 * A new presentation from slides of an existing one, or of a theme: each chosen slide copied with fresh ids
 * (its macros still pointing at the same macros), new words in the boxes named, under the group named. A
 * theme slide's own pictures are carried into the bundle and pointed at the workspace's media
 * (themeSlideAsCue). The source is only read.
 */
export async function buildFromTool(args, env) {
  const { staging } = env;
  const p = await lib();
  const src = await source(args.source ?? {}, env);
  const d = await decode(src.bytes);
  const theme = d.kind === "protheme";
  let workspace = null;
  if (theme) {
    workspace = p.themeWorkspace(d.doc);
    if (!workspace) {
      const ctx = await import("./context-tools.js");
      workspace = ctx.findWorkspaces(env).find((w) => w.source === "ProPresenter on this computer")?.folder ?? null;
    }
    if (!workspace) throw new Error("Neither the theme nor ProPresenter on this computer says which workspace its pictures belong under.");
  }
  const themeMedia = new Map();
  if (d.unknown.length && !(d.kind !== "protheme" && survivesRewrite(p, d.file.pro))) throw new Error(`${path.basename(src.where)} holds ${d.unknown.length} field(s) this reader does not understand and could not be shown to keep, so nothing is built from it: something could be lost.`);
  const name = cleanName(args.name);
  if (!name) throw new Error("Give the new presentation a name.");
  if (!Array.isArray(args.slides) || !args.slides.length) throw new Error("slides is a list of { from, group, label, words }.");
  const listed = slidesOf(d);
  const cueById = new Map((d.doc.cues ?? []).map((c) => [c.uuid?.string, c]));
  const cues = [];
  const groups = [];
  const reworded = []; // [slide copied, its copy], for the highlights behind new words
  for (const [i, want] of args.slides.entries()) {
    const at = pickSlide(listed, want?.from);
    let copy, before;
    if (theme) {
      const made = p.themeSlideAsCue(d.file, d.doc, at.number - 1, { workspace });
      for (const m of made.media) themeMedia.set(m.name, m);
      copy = made.cue;
      before = p.elementsOf({ slides: [d.doc.slides[at.number - 1]] });
    } else {
      const original = cueById.get(at.id);
      copy = p.freshCopy(original);
      before = p.elementsOf({ cues: [original] });
    }
    newWords(p, copy, before, want, `Slide ${i + 1}`, at.number);
    cues.push(copy);
    if (!theme && (want.words || typeof want.label === "string")) reworded.push([at.id, copy.uuid.string]);
    const group = cleanName(want.group) || at.group || "Slides";
    if (groups.at(-1)?.name !== group) groups.push({ name: group, ids: [] });
    groups.at(-1).ids.push(copy.uuid.string);
  }
  const color = new Map((d.doc.cue_groups ?? []).map((g) => [g.group?.name, g.group?.color]));
  const doc = {
    ...(theme ? { application_info: d.doc.application_info } : d.doc), uuid: p.uuid(), name, cues,
    cue_groups: groups.map((g) => ({ group: { uuid: p.uuid(), name: g.name, ...(color.get(g.name) ? { color: color.get(g.name) } : {}) }, cue_identifiers: g.ids.map((s) => ({ string: s })) })),
    arrangements: [],
  };
  delete doc.selected_arrangement;
  // Arrangements come too: each group by its name, as far as the new presentation has it.
  const dropped = [];
  if (!theme) {
    const from = (d.doc.cue_groups ?? []).map((g) => ({ id: g.group?.uuid?.string, name: g.group?.name }));
    // Groups that share a name are told apart by their order, when there are as many of them as before.
    const become = (u) => {
      const was = from.find((g) => g.id === u.string);
      if (!was) return [];
      const alike = from.filter((g) => g.name === was.name);
      const made = doc.cue_groups.filter((g) => g.group.name === was.name);
      return alike.length > 1 && made.length === alike.length ? [made[alike.indexOf(was)]] : made;
    };
    for (const a of d.doc.arrangements ?? []) {
      const ids = (a.group_identifiers ?? []).flatMap((u) => become(u).map((g) => ({ string: g.group.uuid.string })));
      if (!ids.length) { dropped.push(a.name); continue; }
      const made = { uuid: p.uuid(), name: a.name, group_identifiers: ids };
      doc.arrangements.push(made);
      if (d.doc.selected_arrangement?.string === a.uuid?.string) doc.selected_arrangement = { string: made.uuid.string };
    }
  }
  const highlights = await fitBars(p, env, src, d, { ...d, doc }, reworded);
  const pro = p.encodePresentation(d.schema, doc);
  const check = p.checkPresentationBytes(pro);
  if (!check.stable || (check.unknown.length && !survivesRewrite(p, pro))) throw new Error(`The new presentation did not pass the check (${check.error ?? "unstable on re-read"}); nothing was written.`);
  const used = new Set(cues.flatMap(p.mediaFilesOf));
  const media = theme ? [...themeMedia.values()] : d.kind === "probundle" ? p.readBundle(src.bytes).filter((e) => e.name !== d.file.proName && used.has(e.name.split("/").pop())) : [];
  const out = await p.writeBundle([{ name: `${name}.pro`, data: pro }, ...media]);
  const file = freshPath(path.join(staging, "built"), name, ".probundle");
  await atomicWrite(file, out);
  const carried = new Set(media.map((e) => e.name.split("/").pop()));
  return { file, name, slides: cues.length, groups: groups.map((g) => g.name), arrangements: doc.arrangements.map((a) => a.name), ...(dropped.length ? { arrangements_left_out: dropped } : {}), ...(highlights.length ? { highlights_fitted: highlights } : {}), media_included: [...carried], media_not_included: [...used].filter((f) => !carried.has(f)),
    next: `Import the bundle into ProPresenter (File > Import). Nothing was written into ProPresenter's library. ${SEE_IT}` };
}

/**
 * A macro to put on a slide, by name: from ProPresenter's workspace when there is one, else from another
 * slide in this file that already fires it. Either way it points at the macro by its id, so ProPresenter
 * finds the macro the workspace already has.
 */
async function macroByName(name, d, env) {
  const want = String(name ?? "").trim().toLowerCase();
  if (!want) throw new Error("Give the macro's name.");
  const inFile = (d.doc.cues ?? []).flatMap((c) => c.actions ?? []).find((a) => a.macro && (a.macro.identification?.parameter_name ?? "").toLowerCase() === want);
  if (inFile) return structuredClone(inFile.macro.identification);
  try {
    const ctx = await import("./context-tools.js");
    const p = await lib();
    const w = ctx.findWorkspaces(env)[0];
    if (w) {
      const r = p.readWorkspacePart("macros", readFileSync(path.join(w.folder, p.WORKSPACE_PARTS.macros)));
      const m = r.macros.find((x) => x.name.toLowerCase() === want);
      if (m) {
        const col = r.collections.find((c) => c.macros.includes(m.name));
        return { parameter_uuid: { string: m.id }, parameter_name: m.name, ...(col ? { parent_collection: { parameter_uuid: { string: col.id }, parameter_name: col.name } } : {}) };
      }
    }
  } catch { /* no workspace here: only this file's own macros can be named */ }
  throw new Error(`No macro called "${name}" in ProPresenter's workspace here or on another slide in this file. refrain_read_workspace with part macros lists them.`);
}

/**
 * A picture, video or sound the person gave, ready to put on a slide of this working copy: its info, the
 * workspace its URL points under, and its bytes queued to go into the bundle when the copy is saved.
 */
async function newMedia(p, d, env, given) {
  if (d.kind !== "probundle") throw new Error("Only a bundle carries its pictures and videos with it: make the working copy from a .probundle (or build one with refrain_build_from), then add media.");
  const file = mediaPath(given);
  const bytes = readFileSync(file);
  const info = p.mediaInfo(path.basename(file), bytes);
  let workspace = p.workspaceOf(d.doc);
  if (!workspace) {
    const ctx = await import("./context-tools.js");
    workspace = ctx.findWorkspaces(env).find((w) => w.source === "ProPresenter on this computer")?.folder ?? null;
  }
  if (!workspace) throw new Error("Neither this file's media nor ProPresenter on this computer says which workspace new media belongs under. Add it on the computer with ProPresenter, or to a bundle that already has media.");
  (d.newMedia ??= []).push({ name: p.mediaEntryName(info.file, workspace), data: bytes });
  return { info, workspace };
}

/**
 * Media of the same kind already in this file, to copy ProPresenter's settings from: a media action, and
 * for a box the media filling another box of that kind (else the action's).
 */
function likeMedia(p, d, kind) {
  const kindOf = (m) => (m?.image ? "image" : m?.video ? "video" : m?.audio ? "audio" : null);
  const action = (d.doc.cues ?? []).flatMap((c) => c.actions ?? []).find((a) => kindOf(a.media?.element) === kind) ?? null;
  const box = p.elementsOf(d.doc).find((x) => kindOf(x.element.fill?.media) === kind)?.element.fill.media ?? null;
  return { action, media: box ?? action?.media.element ?? null };
}
const mediaFile = (m) => (m?.url?.local?.path ?? m?.url?.absolute_string ?? "").split("/").pop().replace(/%20/g, " ");

/** ProPresenter's workspace on this computer, read for action names and its macros' examples; null without one. */
async function actionIndex(p, env) {
  const ctx = await import("./context-tools.js");
  const w = ctx.findWorkspaces(env).find((x) => x.source === "ProPresenter on this computer") ?? ctx.findWorkspaces(env)[0];
  if (!w) return { value: null };
  const real = realpathSync(w.folder);
  if (forbiddenReason(real)) throw new Error(`Not read: ${forbiddenReason(real)}. This never reads ProPresenter's database.`);
  return { value: workspaceIndex(p, real) };
}

/**
 * A slide transition, by its effect's name. A transition points at one of ProPresenter's effect presets by
 * id, so it is copied from a slide that already uses that effect: in this file, else in ProPresenter's
 * library on this computer (read only, stopping at the first one found).
 */
async function transitionByName(p, d, env, name) {
  const want = String(name ?? "").trim().toLowerCase();
  const find = (doc) => (doc.cues ?? []).flatMap((c) => c.actions ?? []).map((a) => a.slide?.presentation?.transition).find((t) => t?.effect?.name?.toLowerCase() === want);
  const here = find(d.doc);
  if (here) return structuredClone(here);
  const ctx = await import("./context-tools.js");
  const w = ctx.findWorkspaces(env).find((x) => x.source === "ProPresenter on this computer");
  const libraries = w ? path.join(w.folder, "Libraries") : null;
  if (libraries && existsSync(libraries)) {
    const files = readdirSync(libraries, { recursive: true }).filter((f) => String(f).endsWith(".pro")).slice(0, 1000);
    for (const f of files) {
      const real = path.join(libraries, String(f));
      if (forbiddenReason(real)) continue;
      try {
        const t = find(p.decodePresentation(readFileSync(real)).doc);
        if (t) return t;
      } catch { /* a file that can't be read is skipped */ }
    }
  }
  throw new Error(`No slide in this file${libraries ? " or ProPresenter's library" : ""} uses the "${name}" transition yet. Set it on one slide in ProPresenter once, and it can be copied from there.`);
}

const MOVES = ["up", "down", "first", "last", "duplicate", "delete"];

/**
 * A slide copied out of another presentation or bundle (a skill's example, say) into this working copy:
 * everything on it, with the pictures it uses, after a slide or at the end of a group.
 */
async function insertSlide(p, d, env, want, listed, at) {
  if (d.kind !== "probundle") throw new Error("Copying a slide in needs a bundle to carry its pictures: make the working copy from a .probundle.");
  const from = await source(want?.from ?? {}, env);
  const other = await decode(from.bytes);
  if (other.kind !== "probundle" && other.kind !== "pro") throw new Error("from is a presentation or bundle to copy the slide out of: { path } or { copy_id }.");
  if (other.unknown.length && !survivesRewrite(p, other.file.pro)) throw new Error("that file holds fields this reader could not be shown to keep, so nothing is copied from it.");
  const pick = pickSlide(slidesOf(other), want.slide);
  const original = other.doc.cues.find((c) => c.uuid?.string === pick.id);
  const copy = p.freshCopy(original);
  newWords(p, copy, p.elementsOf({ cues: [original] }), want, at, pick.number);

  const used = new Set(p.mediaFilesOf(copy));
  const carried = from.bytes && other.kind === "probundle" ? p.readBundle(from.bytes).filter((e) => e.name !== other.file.proName && used.has(e.name.split("/").pop())) : [];
  (d.newMedia ??= []).push(...carried);

  const groups = (d.doc.cue_groups ??= []);
  const groupOf = (id) => groups.find((g) => (g.cue_identifiers ?? []).some((u) => u.string === id));
  const after = want.after === undefined ? null : pickSlide(listed, want.after);
  const name = cleanLabel(want.group ?? "") || (after ? null : pick.group ?? "");
  // With nothing to go after, a slide from an unnamed group joins the unnamed one.
  let group = name || !after ? groups.find((g) => (g.group?.name ?? "") === name) : groupOf(after.id);
  if (!group) {
    const color = other.doc.cue_groups?.find((g) => g.group?.name === name)?.group?.color;
    group = { group: { uuid: p.uuid(), name, ...(color ? { color } : {}) }, cue_identifiers: [] };
    groups.push(group);
  }
  const place = after ? group.cue_identifiers.findIndex((u) => u.string === after.id) : -1;
  group.cue_identifiers.splice(place >= 0 ? place + 1 : group.cue_identifiers.length, 0, { string: copy.uuid.string });
  d.doc.cues.push(copy);
  const boxes = p.elementsOf({ cues: [copy] }).map((x) => ({ id: x.element.uuid?.string, name: x.element.name ?? "" }));
  return { source: { src: from, d: other, id: pick.id }, slide_id: copy.uuid.string, group: group.group.name, from: { file: from.where, slide: pick.number }, boxes, pictures: [...used], pictures_missing: [...used].filter((f) => !carried.some((e) => e.name.endsWith(`/${f}`))) };
}

/**
 * A new picture in a box, cropped to the box's shape by ProPresenter's own crop, so nothing is stretched
 * and the file is left whole. "fit" shows all of it instead. focus keeps the top, centre or bottom.
 */
function cropTo(media, info, bounds, { fit = "fill", focus = "centre" } = {}) {
  const drawing = media.image?.drawing;
  if (!drawing) return null;
  if (!["fill", "fit"].includes(fit) || !["top", "centre", "bottom"].includes(focus)) throw new Error("picture_fit is fill or fit; picture_focus is top, centre or bottom.");
  delete drawing.custom_image_bounds;
  drawing.scale_behavior = fit === "fit" ? 0 : 1;
  drawing.crop_enable = false;
  drawing.crop_insets = {};
  const { width, height } = bounds.size ?? {};
  if (fit === "fit" || !info.w || !info.h || !width || !height) return null;
  const want = width / height;
  const overWide = info.w / info.h > want;
  const cutX = overWide ? Math.round(info.w - info.h * want) : 0;
  const cutY = overWide ? 0 : Math.round(info.h - info.w / want);
  if (!cutX && !cutY) return { cut: "nothing" };
  const top = focus === "top" ? 0 : focus === "bottom" ? cutY : Math.round(cutY / 2);
  drawing.crop_enable = true;
  drawing.crop_insets = { left: Math.round(cutX / 2), right: cutX - Math.round(cutX / 2), top, bottom: cutY - top };
  return { cut: cutX ? `${Math.round((100 * cutX) / info.w)}% of the width` : `${Math.round((100 * cutY) / info.h)}% of the height` };
}

/**
 * One slide of a document as the highlight and break code reads it: its elements (front first), each
 * with its rectangle, and the words as drawn lines, measured where this Mac can draw and estimated
 * where it can't.
 */
async function measured(p, env, src, d, ids) {
  const slides = new Map(p.toModel(d.doc).groups.flatMap((g) => g.slides.map((x) => [x.uuid, x])));
  let drawn = [];
  try {
    drawn = (await drawSlides(env, src, d, ids)).map(withLines);
  } catch {
    drawn = [];
  }
  const cues = new Map((d.doc.cues ?? []).map((c) => [c.uuid?.string, c]));
  return ids.map((id, n) => {
    const cue = cues.get(id);
    const wrappers = cue ? p.elementsOf({ cues: [cue] }).map((x) => x.wrapper) : [];
    const model = slides.get(id)?.elements ?? [];
    const boxes = model.map((e) => ({ id: e.uuid, name: e.name, kind: e.kind, x: e.bounds.x, y: e.bounds.y, w: e.bounds.w, h: e.bounds.h, size: e.fontSize ?? 40, caps: e.caps }));
    const estimated = boxes.filter((b) => b.kind === "text").map((b) => {
      const e = model.find((x) => x.uuid === b.id);
      const rows = String(e.text ?? "").replace(/\*\*/g, "").split("\n");
      return { id: b.id, name: b.name, lines: rows.map((text, i) => ({ text, left: b.x + 5, width: estimate(p, text, b), top: b.y + b.size * (0.3 + 1.2 * i), baseline: b.y + b.size * (1 + 1.2 * i), size: b.size * 0.72 })) };
    });
    return { id, cue, wrappers, boxes, drawn: drawn[n] ?? null, texts: drawn[n]?.texts ?? estimated };
  });
}

const estimate = (p, text, box) => p.fallbackMetrics.widthOf(box.caps ? text.toUpperCase() : text, box.size, "body");

/** Moves or sizes one box of a slide. */
function place(wrapper, { x, y, width, height }) {
  const b = wrapper.element.bounds;
  wrapper.element.bounds = { ...b, origin: { x: x ?? b.origin?.x ?? 0, y: y ?? b.origin?.y ?? 0 }, size: { width: width ?? b.size?.width ?? 0, height: height ?? b.size?.height ?? 0 } };
}

/**
 * The highlight bars behind changed words follow them, keeping the padding they had. `pairs` are
 * [slide id before, slide id now]. Boxes are matched by id; a fresh copy has new ids but keeps the
 * order, so there they are matched by place.
 */
async function fitBars(p, env, src, original, d, pairs) {
  if (!pairs.length) return [];
  const { barsOf, lineBehind, refitBar } = await import("../breaks.js");
  const old = await measured(p, env, src, original, pairs.map(([a]) => a));
  const now = await measured(p, env, src, d, pairs.map(([, b]) => b));
  const fitted = [];
  for (const [n, was] of old.entries()) {
    const slide = now[n];
    const copied = !slide.boxes.some((b) => was.boxes.some((x) => x.id === b.id));
    const same = (box) => (copied ? was.boxes.findIndex((b) => b.id === box.id) : slide.boxes.findIndex((b) => b.id === box.id));
    for (const bar of barsOf(was.boxes)) {
      const hit = was.drawn ? lineBehind(bar, was.texts) : boxAround(bar, was);
      if (!hit) continue;
      const at = same(bar);
      const textAt = same(hit.box);
      const words = slide.texts.find((t) => t.id === slide.boxes[textAt]?.id);
      const line = words?.lines[hit.index]?.text ? words.lines[hit.index] : words?.lines.find((l) => l.text);
      if (!line || !slide.wrappers[at] || line.text === hit.line.text) continue;
      // Estimated lines only say how much longer the words got, so the bar grows by that.
      const next = was.drawn && slide.drawn
        ? { ...refitBar(bar, hit.line, line), y: Math.round(bar.y + line.top - hit.line.top) }
        : { width: Math.max(40, Math.round(bar.w + line.width - hit.line.width)) };
      place(slide.wrappers[at], next);
      fitted.push({ box: slide.boxes[at].id, name: bar.name, words: line.text, width: next.width, ...(was.drawn && slide.drawn ? {} : { estimated: true }) });
    }
  }
  return fitted;
}

/**
 * Without drawing, where a line sits isn't known (words may hang from the box's bottom), so a bar
 * belongs to the smallest text box it lies in and starts near the left of.
 */
function boxAround(bar, slide) {
  const inside = slide.boxes.filter((b) => b.kind === "text" && bar.x + bar.w / 2 >= b.x && bar.x + bar.w / 2 <= b.x + b.w
    && bar.y + bar.h / 2 >= b.y && bar.y + bar.h / 2 <= b.y + b.h && Math.abs(bar.x - b.x) < 80).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  const text = slide.texts.find((t) => t.id === inside?.id);
  return text?.lines[0]?.text ? { box: text, line: text.lines[0], index: 0 } : null;
}

/** The slides whose words are not what they were. */
function rewordedSlides(p, original, d) {
  const words = (doc) => new Map(p.toModel(doc).groups.flatMap((g) => g.slides.map((x) => [x.uuid, JSON.stringify([x.label, x.elements.map((e) => [e.text, e.fontSize, e.caps])])])));
  const before = words(original.doc);
  return [...words(d.doc)].filter(([id, v]) => before.has(id) && before.get(id) !== v).map(([id]) => [id, id]);
}

const BREAK_CODES = new Set(["split-phrase", "weak-ending", "orphan", "uneven", "hyphen-break", "split-reference", "split-name"]);

/**
 * Better line breaks across a working copy without changing a word: typed breaks moved, the quote mark
 * and highlights moved after them, and whatever is left said plainly.
 */
export async function fixBreaksTool(args, env) {
  changeable(args);
  const p = await lib();
  const src = await source(args, env);
  const d = await decode(src.bytes);
  if (d.kind !== "pro" && d.kind !== "probundle") throw new Error("Line breaks are fixed in presentations and bundles.");
  const original = await decode(src.bytes);
  const listed = slidesOf(d);
  const wanted = (args.slides?.length ? args.slides.map((s) => pickSlide(listed, s)) : listed);
  const ids = wanted.map((s) => s.id);
  const number = new Map(listed.map((s) => [s.id, s.number]));

  const { lineFindings, loadChecks, markFindings, hiddenBoxes } = await import("../typography.js");
  const { rebreakBox, barFindings, heldBreaks } = await import("../breaks.js");
  const { churchFolder } = await import("./context-tools.js");
  const checks = loadChecks(churchFolder(env.config ?? {}, env.root));
  const broken = (lines) => lineFindings(lines, checks.keep).filter((f) => BREAK_CODES.has(f.code));
  const bad = (lines) => broken(lines).length;
  const estimatedRows = (e, b, rtf) => {
    const rows = p.readableText(rtf).split("\n");
    return rows.map((text) => ({ text, width: estimate(p, text, b) }));
  };

  const first = await measured(p, env, src, d, ids);
  const canDraw = first.some((s) => s.drawn);
  const tried = [];
  for (const slide of first) {
    const hidden = hiddenBoxes(slide.boxes);
    for (const [i, box] of slide.boxes.entries()) {
      const wrapper = slide.wrappers[i];
      const t = wrapper?.element.text;
      if (box.kind !== "text" || !t?.rtf_data || hidden.has(box.id) || p.showsOwnLabel(wrapper) || t.attributes?.paragraph_style?.text_list?.is_enabled) continue;
      const rtf = Buffer.from(t.rtf_data).toString("latin1");
      const drawnBox = slide.drawn?.texts.find((x) => x.id === box.id);
      const lines = drawnBox?.lines ?? estimatedRows(null, box, rtf);
      const long = !drawnBox && lines.some((l) => l.width > box.w - 10);
      if (!bad(lines) && !long) continue;
      // Estimated widths, pulled to the measured ones where there are any.
      const k = drawnBox ? Math.min(1.4, Math.max(0.7, drawnBox.lines.reduce((n, l) => n + (l.width ?? 0), 0) / (drawnBox.lines.reduce((n, l) => n + estimate(p, l.text, box), 0) || 1))) : 1;
      const margins = (t.margins?.left ?? 0) + (t.margins?.right ?? 0);
      const pitch = box.size * 1.2 * Math.max(1, t.attributes?.paragraph_style?.line_height_multiple || 1);
      tried.push({ slide, box, wrapper, rtf, was: lines, hold: heldBreaks(p.readableText(rtf), lines, broken(lines)), long, k, safeLines: Math.floor(box.h / (pitch * 1.12)), max: (box.w - 10 - margins) * (drawnBox ? 1 : 0.92), maxLines: Math.max(lines.length, Math.floor(box.h / pitch)) });
    }
  }

  const apply = (c, narrow) => {
    const text = p.readableText(c.rtf);
    const next = rebreakBox(c.rtf, text, { widthOf: (w) => estimate(p, w, c.box) * c.k, max: c.max * narrow, maxLines: c.maxLines, extra: canDraw ? 2 : 1, keep: checks.keep, hold: c.hold });
    c.wrapper.element.text.rtf_data = Buffer.from(next ?? c.rtf, "latin1");
    return next && next !== c.rtf;
  };
  // Each box is tried at its own width, then narrower; the best of the tries is kept, and only if it
  // breaks fewer rules than what was there.
  let open = tried;
  for (const narrow of [1, 0.94, 0.86, 0.78, 0.7]) {
    const trying = open.filter((c) => apply(c, narrow));
    const after = canDraw && trying.length ? await measured(p, env, src, d, ids) : [];
    for (const c of trying) {
      const rtf = c.wrapper.element.text.rtf_data;
      const seen = after.find((s) => s.id === c.slide.id)?.drawn;
      const lines = seen?.texts.find((x) => x.id === c.box.id)?.lines ?? estimatedRows(null, c.box, Buffer.from(rtf).toString("latin1"));
      // Where nothing can be drawn, a line too long for its box counts too, and is put right by
      // lines that fit and break no rule.
      const fits = c.long && !bad(lines) && lines.every((l) => l.width <= c.max);
      // Unseen, a break that adds up to more lines than the box surely holds could cut words off.
      const unsafe = seen?.overflow.includes(c.box.name) || (!canDraw && lines.length > c.safeLines);
      const score = fits ? -1 : bad(lines);
      if (!unsafe && score < (c.best?.score ?? bad(c.was))) c.best = { score, rtf };
    }
    open = open.filter((c) => !(c.best && c.best.score <= 0));
  }
  for (const c of tried) c.wrapper.element.text.rtf_data = c.best?.rtf ?? Buffer.from(c.rtf, "latin1");
  const kept = tried.filter((c) => c.best);

  // Then what hangs off the words: the highlight bars, and the quote mark.
  const highlights = await fitBars(p, env, src, original, d, rewordedSlides(p, original, d).filter(([id]) => ids.includes(id)));
  const marks = [];
  const now = await measured(p, env, src, d, ids);
  for (const slide of now) {
    for (const f of barFindings(slide.boxes, slide.texts.filter((t) => !hiddenBoxes(slide.boxes).has(t.id)))) {
      if (!slide.drawn) continue;
      const i = slide.boxes.findIndex((b) => b.id === f.box);
      const width = Number(/to (\d+)\.$/.exec(f.message)?.[1]);
      if (width) { place(slide.wrappers[i], { width }); highlights.push({ box: f.box, name: f.name, width }); }
    }
    if (!slide.drawn) continue;
    for (const f of markFindings(slide.drawn, checks.marks)) {
      const i = slide.boxes.findIndex((b) => b.id === f.box);
      if (slide.wrappers[i]) { place(slide.wrappers[i], f.to); marks.push({ slide: number.get(slide.id), box: f.box, ...f.to }); }
    }
  }

  // What is left is read from the finished slides, by the same rules the check uses, so this and the
  // layout of the result always agree: boxes that were never tried are in it too. A box is listed once,
  // as changed or as not fixed, with its lines as they are now.
  const finished = await measured(p, env, src, d, ids);
  const key = (slide, box) => `${slide}:${box}`;
  const rewritten = new Set(kept.map((c) => key(c.slide.id, c.box.id)));
  const notFixed = finished.flatMap((slide) => {
    const hidden = hiddenBoxes(slide.boxes);
    return slide.texts.filter((t) => !hidden.has(t.id)).flatMap((t) => {
      if (!slide.drawn && !tried.some((c) => c.box.id === t.id && c.slide.id === slide.id)) return [];
      const why = broken(t.lines);
      const tooLong = !slide.drawn && tried.some((c) => c.box.id === t.id && c.slide.id === slide.id && c.long && !c.best);
      if (!why.length && !tooLong) return [];
      return [{ slide: number.get(slide.id), box: t.id, lines: t.lines.map((l) => l.text), ...(rewritten.has(key(slide.id, t.id)) ? { changed: true } : {}), why: why.length ? why.map((f) => f.message) : ["May be too long for its box; it couldn't be drawn to see."] }];
    });
  });
  const left = new Set(notFixed.map((n) => key(n.slide, n.box)));
  const changed = kept.filter((c) => !left.has(key(number.get(c.slide.id), c.box.id))).map((c) => ({
    slide: number.get(c.slide.id), box: c.box.id,
    lines: finished.find((s) => s.id === c.slide.id).texts.find((t) => t.id === c.box.id).lines.map((l) => l.text),
  }));
  if (kept.length || marks.length || highlights.length) await saveCopy(src, d, changeNote(kept.map((c) => number.get(c.slide.id)), ["line breaks"]));
  return {
    copy_id: args.copy_id, file: src.where, changed, marks_moved: marks, highlights_fitted: highlights,
    not_fixed: notFixed,
    ...(canDraw ? {} : { estimated: `This computer can't draw slides, so breaks were judged from estimated widths and quote marks were not moved. Look at every changed slide in ProPresenter.` }),
  };
}

/**
 * Changes to whole slides on a working copy: label and its colour, on or off, background colour, which
 * group, its place in the group, a copy, removal, macros on and off; and the groups and the presentation's
 * name. Slides are named by their number when the copy was opened, or their id. All checked first; if one
 * is wrong, none is saved.
 */
export async function editSlidesTool(args, env) {
  changeable(args);
  const p = await lib();
  const src = await source(args, env);
  const d = await decode(src.bytes);
  const theme = d.kind === "protheme";
  const listed = slidesOf(d);
  const done = [];
  const notes = [];
  const say = (msg) => { throw new Error(`${msg} Nothing was saved.`); };
  // Each slide found before anything moves, so numbers mean what the person saw.
  const targets = (args.changes ?? []).map((c, i) => {
    const s = pickSlide(listed, c?.slide);
    const item = theme ? d.doc.slides[s.number - 1] : d.doc.cues.find((x) => x.uuid?.string === s.id);
    return { c, at: `Change ${i + 1} (slide ${s.number})`, item, number: s.number };
  });
  const groupOf = (cue) => (d.doc.cue_groups ?? []).find((g) => (g.cue_identifiers ?? []).some((u) => u.string === cue.uuid?.string));
  let index = null; // ProPresenter's workspace names, read once, only if an action is added
  const slideAction = (cue) => (cue.actions ?? []).find((a) => a.slide);
  const base = (item) => (theme ? item.base_slide : slideAction(item)?.slide?.presentation?.base_slide);

  for (const { c, at, item } of targets) {
    const changed = {};
    if (c.label !== undefined) {
      const label = cleanLabel(c.label);
      if (theme) { changed.label = [item.name ?? "", label]; item.name = label; }
      else {
        const a = slideAction(item);
        changed.label = [a?.label?.text ?? item.name ?? "", label];
        if (a) a.label = { ...(a.label ?? {}), text: label };
        item.name = label;
        relabel(p, item, label);
      }
    }
    if (c.label_color !== undefined) {
      if (theme) say(`${at}: a theme slide has no label colour.`);
      const a = slideAction(item);
      const col = p.parseColor(c.label_color);
      a.label = { ...(a.label ?? {}), ...(col ? { color: col } : {}) };
      if (!col) delete a.label.color;
      changed.label_color = c.label_color;
    }
    if (c.transition !== undefined || c.transition_seconds !== undefined) {
      if (theme) say(`${at}: set transitions on presentation slides.`);
      const pres = slideAction(item)?.slide?.presentation;
      if (!pres) say(`${at}: this slide has no slide of its own.`);
      if (c.transition === "none") delete pres.transition;
      else {
        if (c.transition !== undefined) pres.transition = await transitionByName(p, d, env, c.transition).catch((err) => say(`${at}: ${err.message}`));
        if (c.transition_seconds !== undefined) {
          if (!pres.transition) say(`${at}: this slide has no transition to time; give transition too.`);
          if (!(typeof c.transition_seconds === "number" && c.transition_seconds >= 0 && c.transition_seconds <= 60)) say(`${at}: transition_seconds is 0 to 60.`);
          pres.transition.duration = c.transition_seconds;
        }
      }
      changed.transition = pres.transition ? { name: pres.transition.effect?.name ?? null, seconds: pres.transition.duration ?? null } : "none";
    }
    if (c.notes !== undefined) {
      if (theme) say(`${at}: a theme slide has no notes.`);
      const a = slideAction(item);
      try { p.setNotes(a, c.notes); } catch (err) { say(`${at}: ${err.message}`); }
      changed.notes = p.notesOf(a);
    }
    if (c.enabled !== undefined) {
      if (theme) say(`${at}: a theme slide can't be switched off.`);
      item.isEnabled = Boolean(c.enabled);
      changed.enabled = item.isEnabled;
    }
    if (c.background !== undefined) {
      const b = base(item);
      if (!b) say(`${at}: this slide has no slide of its own to colour.`);
      const col = p.parseColor(c.background);
      b.draws_background_color = Boolean(col);
      if (col) b.background_color = col;
      changed.background = c.background;
    }
    for (const name of [].concat(c.add_macro ?? [])) {
      if (theme) say(`${at}: put macros on presentation slides, not theme slides.`);
      const identification = await macroByName(name, d, env).catch((err) => say(`${at}: ${err.message}`));
      item.actions = [...(item.actions ?? []), { uuid: p.uuid(), isEnabled: true, type: 23, macro: { identification } }];
      (changed.macros_added ??= []).push(identification.parameter_name);
    }
    for (const spec of [].concat(c.add_action ?? [])) {
      if (theme) say(`${at}: put actions on presentation slides, not theme slides.`);
      index ??= await actionIndex(p, env);
      try { item.actions = [...(item.actions ?? []), buildAction(String(spec?.kind ?? "").toLowerCase(), spec ?? {}, index.value, p)]; } catch (err) { say(`${at}: ${err.message}`); }
      (changed.actions_added ??= []).push(describeAction(item.actions.at(-1)));
    }
    for (const spec of [].concat(c.remove_action ?? [])) {
      const kind = String(spec?.kind ?? "").toLowerCase();
      const before = (item.actions ?? []).length;
      item.actions = (item.actions ?? []).filter((a) => !matchesAction(a, kind, spec?.name));
      if (item.actions.length === before) say(`${at}: no ${kind}${spec?.name ? ` "${spec.name}"` : ""} action on this slide.`);
      (changed.actions_removed ??= []).push({ kind, ...(spec?.name ? { name: spec.name } : {}), count: before - item.actions.length });
    }
    for (const name of [].concat(c.remove_macro ?? [])) {
      const before = (item.actions ?? []).length;
      item.actions = (item.actions ?? []).filter((a) => !(a.macro && (a.macro.identification?.parameter_name ?? "").toLowerCase() === String(name).toLowerCase()));
      if (item.actions.length === before) say(`${at}: no macro "${name}" on this slide.`);
      (changed.macros_removed ??= []).push(name);
    }
    for (const m of [].concat(c.add_media ?? [])) {
      if (theme) say(`${at}: put media on presentation slides; a theme slide's pictures are its boxes.`);
      const { info, workspace } = await newMedia(p, d, env, m?.file).catch((err) => say(`${at}: ${err.message}`));
      const as = m.as ?? "background";
      if (as === "box") {
        const b = base(item);
        const bounds = ["x", "y", "width", "height"].every((k) => typeof m[k] === "number") ? { x: m.x, y: m.y, width: m.width, height: m.height } : undefined;
        try {
          const box = p.mediaBox(info, workspace, { name: m.name, bounds, like: likeMedia(p, d, info.kind).media });
          cropTo(box.element.fill.media, info, box.element.bounds, { focus: m.focus });
          b.elements = [box, ...(b.elements ?? [])];
        } catch (err) { say(`${at}: ${err.message}`); }
      } else {
        try { item.actions = [...(item.actions ?? []), p.mediaAction(info, workspace, { layer: as, like: likeMedia(p, d, info.kind).action })]; } catch (err) { say(`${at}: ${err.message}`); }
      }
      (changed.media_added ??= []).push({ file: info.file, as: info.kind === "audio" ? "sound" : as });
    }
    for (const name of [].concat(c.remove_media ?? [])) {
      const want = String(name).toLowerCase();
      const before = (item.actions ?? []).length + (base(item)?.elements ?? []).length;
      if (!theme) item.actions = (item.actions ?? []).filter((a) => !(a.media && mediaFile(a.media.element).toLowerCase() === want));
      const b = base(item);
      if (b) b.elements = (b.elements ?? []).filter((e) => !(e.element?.fill?.media && mediaFile(e.element.fill.media).toLowerCase() === want));
      if ((item.actions ?? []).length + (b?.elements ?? []).length === before) say(`${at}: no media "${name}" on this slide.`);
      (changed.media_removed ??= []).push(name);
    }
    if (c.group !== undefined) {
      if (theme) say(`${at}: theme slides have no groups.`);
      const name = cleanLabel(c.group);
      if (!name) say(`${at}: give the group's name.`);
      const from = groupOf(item);
      let to = (d.doc.cue_groups ?? []).find((g) => g.group?.name === name);
      if (!to) {
        to = { group: { uuid: p.uuid(), name }, cue_identifiers: [] };
        d.doc.cue_groups = [...(d.doc.cue_groups ?? []), to];
        if ((d.doc.arrangements ?? []).length) notes.push(`New group "${name}" is not in this presentation's arrangements yet; add it in ProPresenter if an arrangement should play it.`);
      }
      if (from !== to) {
        if (from) from.cue_identifiers = from.cue_identifiers.filter((u) => u.string !== item.uuid.string);
        to.cue_identifiers.push({ string: item.uuid.string });
      }
      changed.group = name;
    }
    if (c.move !== undefined) {
      if (!MOVES.includes(c.move)) say(`${at}: move is ${MOVES.join(", ")}.`);
      const list = theme ? d.doc.slides : groupOf(item)?.cue_identifiers;
      if (!list) say(`${at}: this slide is in no group, so it has no place to move within.`);
      const i = theme ? list.indexOf(item) : list.findIndex((u) => u.string === item.uuid.string);
      if (c.move === "delete") {
        list.splice(i, 1);
        if (!theme) d.doc.cues = d.doc.cues.filter((x) => x !== item);
      } else if (c.move === "duplicate") {
        const copy = p.freshCopy(item);
        if (theme) list.splice(i + 1, 0, copy);
        else { d.doc.cues.push(copy); list.splice(i + 1, 0, { string: copy.uuid.string }); }
        changed.new_slide = theme ? copy.base_slide?.uuid?.string : copy.uuid.string;
      } else {
        const [it] = list.splice(i, 1);
        const to = { up: Math.max(0, i - 1), down: Math.min(list.length, i + 1), first: 0, last: list.length }[c.move];
        list.splice(to, 0, it);
      }
      changed.move = c.move;
    }
    if (!Object.keys(changed).length) say(`${at}: nothing to change.`);
    done.push({ slide: listed[targets.find((t) => t.c === c).number - 1].number, changed });
  }

  const inserted = [];
  for (const [i, want] of (args.insert ?? []).entries()) {
    const at = `Insert ${i + 1}`;
    if (theme) say("Slides are copied into presentations, not themes.");
    inserted.push(await insertSlide(p, d, env, want, listed, at).catch((err) => say(`${at}: ${err.message.replace(` Nothing was saved.`, "")}`)));
  }

  const groupChanges = [];
  for (const [i, g] of (args.groups ?? []).entries()) {
    if (theme) say("A theme has no groups.");
    const found = (d.doc.cue_groups ?? []).find((x) => x.group?.name === g?.name);
    if (!found) say(`Group change ${i + 1}: no group "${g?.name}".`);
    if (g.rename !== undefined) { const n = cleanLabel(g.rename); if (!n) say(`Group change ${i + 1}: give the new name.`); found.group.name = n; }
    if (g.color !== undefined) { const col = p.parseColor(g.color); if (col) found.group.color = col; else delete found.group.color; }
    groupChanges.push({ group: g.name, ...(g.rename !== undefined ? { rename: found.group.name } : {}), ...(g.color !== undefined ? { color: g.color } : {}) });
  }
  // Arrangements: the order groups play in. Created or replaced with { name, groups }, renamed, deleted; and
  // which one plays when the presentation is opened.
  const arrangementChanges = [];
  const groupByName = (n) => (d.doc.cue_groups ?? []).find((g) => g.group?.name === n);
  for (const [i, a] of (args.arrangements ?? []).entries()) {
    if (theme) say("A theme has no arrangements.");
    const at = `Arrangement change ${i + 1}`;
    const name = cleanLabel(a?.name);
    if (!name) say(`${at}: give the arrangement's name.`);
    d.doc.arrangements ??= [];
    let found = d.doc.arrangements.find((x) => x.name === name);
    if (a.delete === true) {
      if (!found) say(`${at}: no arrangement "${name}".`);
      d.doc.arrangements = d.doc.arrangements.filter((x) => x !== found);
      if (d.doc.selected_arrangement?.string === found.uuid?.string) delete d.doc.selected_arrangement;
      arrangementChanges.push({ arrangement: name, deleted: true });
      continue;
    }
    if (a.groups !== undefined) {
      if (!Array.isArray(a.groups) || !a.groups.length) say(`${at}: groups is the list of group names, in the order they play.`);
      const ids = a.groups.map((g) => { const found = groupByName(cleanLabel(g)); if (!found) say(`${at}: no group "${g}" in this presentation.`); return { string: found.group.uuid.string }; });
      if (!found) { found = { uuid: p.uuid(), name, group_identifiers: [] }; d.doc.arrangements.push(found); }
      found.group_identifiers = ids;
    } else if (!found) say(`${at}: no arrangement "${name}"; to make one, give its groups.`);
    if (a.rename !== undefined) { const n = cleanLabel(a.rename); if (!n) say(`${at}: give the new name.`); found.name = n; }
    arrangementChanges.push({ arrangement: found.name, groups: (found.group_identifiers ?? []).map((u) => (d.doc.cue_groups ?? []).find((g) => g.group?.uuid?.string === u.string)?.group.name ?? "(missing group)") });
  }
  if (args.play_arrangement !== undefined) {
    if (theme) say("A theme has no arrangements.");
    if (args.play_arrangement === "none" || args.play_arrangement === null) delete d.doc.selected_arrangement;
    else {
      const a = (d.doc.arrangements ?? []).find((x) => x.name === cleanLabel(args.play_arrangement));
      if (!a) say(`No arrangement "${args.play_arrangement}" to play.`);
      d.doc.selected_arrangement = { string: a.uuid.string };
    }
  }
  if (args.name !== undefined) {
    if (theme) say("A theme's name is its file's; rename the file instead.");
    const n = cleanLabel(args.name);
    if (!n) say("Give the presentation's new name.");
    d.doc.name = n;
  }
  if (!done.length && !inserted.length && !groupChanges.length && !arrangementChanges.length && args.play_arrangement === undefined && args.name === undefined) throw new Error("Nothing to change: give changes (to slides), insert, groups, arrangements, play_arrangement or name.");
  const original = await decode(src.bytes);
  const highlights = theme ? [] : await fitBars(p, env, src, original, d, rewordedSlides(p, original, d));
  for (const i of inserted) highlights.push(...await fitBars(p, env, i.source.src, i.source.d, d, [[i.source.id, i.slide_id]]));
  for (const i of inserted) delete i.source;
  await saveCopy(src, d, changeNote(done.map((x) => x.slide), done.flatMap((x) => Object.keys(x.changed)), [
    inserted.length && "new slides", groupChanges.length && "groups", (arrangementChanges.length || args.play_arrangement !== undefined) && "arrangements", args.name !== undefined && "the name",
  ]));
  return {
    copy_id: args.copy_id, file: src.where, slides: done, groups: groupChanges,
    ...(inserted.length ? { inserted } : {}),
    ...(highlights.length ? { highlights_fitted: highlights } : {}),
    ...(arrangementChanges.length ? { arrangements: arrangementChanges } : {}),
    ...(args.play_arrangement !== undefined ? { playing_arrangement: (d.doc.arrangements ?? []).find((a) => a.uuid?.string === d.doc.selected_arrangement?.string)?.name ?? null } : {}),
    ...(args.name !== undefined ? { name: d.doc.name } : {}), ...(notes.length ? { notes } : {}),
  };
}

/** Slides of a presentation drawn by the Swift tool, in the order asked: null where one can't be. */
async function drawSlides(env, src, d, ids) {
  const { createSlideRenderer, slidesHelper } = await import("../slide-render.js");
  const helper = env.slidesHelper ?? (() => slidesHelper({ root: env.root }));
  if (!helper()) throw new Error("Drawing slides needs Refrain.app built on this Mac (scripts/build-mac-app.command).");
  const p = await lib();
  const { presentationScenes } = await import("../slide-scene.js");
  const { pictureSource, localWorkspace, USER_WORKSPACES } = await import("../slide-pictures.js");
  const cacheDir = path.join(env.staging, "pictures");
  const cached = new Map();
  if (p.isZip(src.bytes)) {
    mkdirSync(cacheDir, { recursive: true });
    for (const e of p.readBundle(src.bytes)) {
      if (!/\.(png|jpe?g|gif|tiff?|heic|bmp|webp|mp4|m4v|mov)$/i.test(e.name)) continue;
      const name = `${createHash("sha256").update(e.data).digest("hex")}${path.extname(e.name).toLowerCase()}`;
      if (!existsSync(path.join(cacheDir, name))) await atomicWrite(path.join(cacheDir, name), e.data);
      cached.set(e.name.split("/").pop(), name);
    }
  }
  const workspace = localWorkspace(env.userWorkspaces ?? USER_WORKSPACES);
  const picture = (name, rel) => pictureSource({ name, rel, cached: cached.get(name) ?? null }, { cacheDir, workspace });
  const scenes = presentationScenes(d.doc, { picture });
  const wanted = ids.map((id) => scenes.find((s) => s.id === id)?.scene);
  const drawn = await createSlideRenderer({ dir: path.join(env.staging, "slides"), helper }).draw(wanted.filter(Boolean));
  let n = 0;
  return wanted.map((w) => (w ? drawn[n++] : null));
}

// An older drawing tool draws the picture but reports no lines: nothing can be checked from it.
const withLines = (drawn) => (drawn?.texts ? drawn : null);
const OLD_TOOL = "The drawing tool on this Mac is older than this Refrain: rebuild Refrain.app (scripts/build-mac-app.command).";

/** A slide's boxes as the checks read them, front first. */
const flat = (s) => s.boxes.map((b) => ({ id: b.id, name: b.name, kind: b.kind, x: b.bounds?.x, y: b.bounds?.y, w: b.bounds?.w, h: b.bounds?.h }));

/** Characters the church's own checks say a box's font draws wrongly; needs no drawing. */
async function wrongGlyphs(env, slides) {
  const { loadChecks, glyphRuleFindings } = await import("../typography.js");
  const { churchFolder } = await import("./context-tools.js");
  const rules = loadChecks(churchFolder(env.config ?? {}, env.root)).glyphs;
  return slides.flatMap((s) => glyphRuleFindings(s.boxes, rules).map((f) => ({ severity: "problem", code: f.code, slide: s.number, box: f.box, message: f.message })));
}

/** What the drawn lines, marks and highlights still need, for every slide (server/typography.js). */
async function layoutFindings(env, src, d) {
  const { loadChecks, slideFindings, deckFindings, isTwinOnly } = await import("../typography.js");
  const { churchFolder } = await import("./context-tools.js");
  const slides = slidesOf(d, { full: true });
  const drawn = (await drawSlides(env, src, d, slides.map((s) => s.id))).map(withLines);
  if (slides.length && !drawn.some(Boolean)) throw new Error(OLD_TOOL);
  const checks = loadChecks(churchFolder(env.config ?? {}, env.root));
  return [
    ...slides.flatMap((s, i) => (drawn[i] ? slideFindings(drawn[i], checks, flat(s)).map((f) => ({ severity: "problem", code: f.code, slide: s.number, box: f.box, message: f.message })) : [])),
    ...await wrongGlyphs(env, slides),
    ...deckFindings(slides.map((s, i) => ({ number: s.number, group: s.group, label: s.label, drawn: drawn[i], extra: isTwinOnly({ group: s.group, label: s.label, boxes: flat(s) }, checks.twinOnly) })), checks).map((f) => ({ severity: "problem", box: null, ...f })),
  ];
}

/**
 * The layout findings of a presentation just written, so the result of an edit says what is left to
 * put right. null for a theme or playlist; `{ unchecked }` when it can't be drawn here.
 */
export async function layoutReport(file, env) {
  try {
    const src = await source({ path: file }, env);
    const d = await decode(src.bytes);
    if (d.kind === "protheme" || d.kind === "proplaylist") return null;
    const all = await layoutFindings(env, src, d);
    return { count: all.length, findings: all.slice(0, 40), ...(all.length ? { next: "Not done until these are clear. Fix them with line breaks or box width, never by changing the words." } : {}) };
  } catch (err) {
    const src = await source({ path: file }, env).catch(() => null);
    const known = src ? await decode(src.bytes).then((d) => wrongGlyphs(env, slidesOf(d, { full: true }))).catch(() => []) : [];
    return { unchecked: err.message, ...(known.length ? { findings: known } : {}) };
  }
}

const SHEET = { columns: 6, rows: 7, width: 320, height: 180, strip: 24, most: 6 };

/** Numbered slides laid out in rows on as few pictures as will take them, drawn by the same tool. */
export async function contactSheetTool(args, env) {
  const src = await source(args, env);
  const d = await decode(src.bytes);
  if (d.kind === "protheme" || d.kind === "proplaylist") throw new Error("Open a presentation or bundle to see its slides.");
  const all = slidesOf(d);
  const wanted = args.slides?.length ? args.slides.map((s) => pickSlide(all, s)) : all;
  const drawn = await drawSlides(env, src, d, wanted.map((s) => s.id));
  const { columns, rows, width, height, strip, most } = SHEET;
  const per = columns * rows;
  const scenes = [];
  for (let at = 0; at < wanted.length && scenes.length < most; at += per) {
    const page = wanted.slice(at, at + per);
    const layers = page.flatMap((slide, i) => {
      const x = (i % columns) * width;
      const y = Math.floor(i / columns) * (height + strip);
      const layer = (rect, more) => ({ type: "box", id: "", name: "", rect, rotation: 0, opacity: 1, shape: { kind: "rect" }, fill: null, feather: 0, picture: null, mask: null, stroke: null, shadow: null, text: null, ...more });
      const number = `{\\rtf1\\ansi{\\fonttbl\\f0\\fnil\\fcharset0 HelveticaNeue-Bold;}{\\colortbl;\\red255\\green255\\blue255;}\\f0\\fs28 \\cf1 ${slide.number}}`;
      const file = drawn[at + i]?.file;
      return [
        ...(file ? [layer({ x: x + 2, y: y + strip, w: width - 4, h: height - 2 }, { picture: { name: "slide", path: file, video: false, naturalWidth: 0, naturalHeight: 0, crop: null, scale: 2, custom: null } })] : []),
        layer({ x, y, w: width, h: strip }, { text: { rtf: Buffer.from(number, "latin1").toString("base64"), fonts: [], valign: 1, margins: { left: 2, right: 0, top: 0, bottom: 0 }, fit: 0, grows: true } }),
      ];
    });
    scenes.push({ width: columns * width, height: Math.ceil(page.length / columns) * (height + strip), clear: false, layers: [{ type: "color", color: [0.25, 0.25, 0.25, 1] }, ...layers] });
  }
  const { createSlideRenderer, slidesHelper } = await import("../slide-render.js");
  const helper = env.slidesHelper ?? (() => slidesHelper({ root: env.root }));
  const sheets = await createSlideRenderer({ dir: path.join(env.staging, "slides"), helper }).draw(scenes, { scale: 1 });
  if (sheets.some((s) => !s)) throw new Error("The contact sheet could not be drawn.");
  const shown = Math.min(wanted.length, scenes.length * per);
  return {
    sheets: sheets.length, shown: wanted.slice(0, shown).map((s) => s.number),
    ...(shown < wanted.length ? { next: `Only ${shown} of ${wanted.length} fit: ask again with slides from ${wanted[shown].number}.` } : {}),
    images: await Promise.all(sheets.map(async (s) => ({ data: (await readFile(s.file)).toString("base64"), mimeType: "image/jpeg" }))),
  };
}

/**
 * One slide drawn by macOS's text system, so an assistant can look at what it changed: the picture,
 * whether words are cut off or a font or picture is missing, and what its line breaks and marks
 * still need. Needs the Swift tool that building Refrain.app makes; without it, says so.
 */
export async function previewSlideTool(args, env) {
  const src = await source(args, env);
  const d = await decode(src.bytes);
  if (d.kind === "protheme" || d.kind === "proplaylist") throw new Error("Open a presentation or bundle to draw its slides.");
  const slide = pickSlide(slidesOf(d), args.slide);
  const [drawn] = await drawSlides(env, src, d, [slide.id]);
  if (!drawn) throw new Error("The slide could not be drawn.");
  const { loadChecks, slideFindings } = await import("../typography.js");
  const { churchFolder } = await import("./context-tools.js");
  return {
    slide: { number: slide.number, id: slide.id },
    cut_off: drawn.overflow,
    missing_fonts: drawn.missingFonts,
    missing_media: drawn.missingMedia,
    layout: withLines(drawn) ? slideFindings({ ...drawn, overflow: [] }, loadChecks(churchFolder(env.config ?? {}, env.root)), flat(slidesOf(d, { full: true })[slide.number - 1])) : [],
    ...(withLines(drawn) ? {} : { unchecked: OLD_TOOL }),
    lines: (drawn.texts ?? []).map((t) => ({ box: t.id, name: t.name, lines: t.lines.map((l) => l.text) })),
    image: { data: (await readFile(drawn.file)).toString("base64"), mimeType: "image/jpeg" },
  };
}
