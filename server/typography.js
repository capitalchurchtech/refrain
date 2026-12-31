/**
 * What a careful typesetter would send back, read from the lines as they were actually drawn
 * (mac/helpers/refrain-slides.swift): a word left alone, a line ending on a word that belongs with the
 * next, a split name or reference, uneven lines, and a small mark that isn't sitting over its words.
 *
 * The line rules are general English typesetting. Anything about one church's design (which picture is
 * a mark, how far above the words it sits) comes from a ```refrain-checks block in a skill in its own
 * church folder, never from here.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { barFindings } from "./breaks.js";

const WEAK = new Set("a an the and or but nor of to in on at by for with from into onto over under as than".split(" "));
const TITLES = new Set("dr mr mrs ms pastor rev st saint fr prof".split(" "));
const BOOKS = "Genesis Exodus Leviticus Numbers Deuteronomy Joshua Judges Ruth Samuel Kings Chronicles Ezra Nehemiah Esther Job Psalm Psalms Proverbs Ecclesiastes Songs Isaiah Jeremiah Lamentations Ezekiel Daniel Hosea Joel Amos Obadiah Jonah Micah Nahum Habakkuk Zephaniah Haggai Zechariah Malachi Matthew Mark Luke John Acts Romans Corinthians Galatians Ephesians Philippians Colossians Thessalonians Timothy Titus Philemon Hebrews James Peter Jude Revelation".toLowerCase().split(" ");

const bare = (word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
const wordsOf = (line) => line.split(/\s+/).filter((w) => bare(w));
// A web or email address stands on its own line on purpose.
const isAddress = (text) => /^\S+(@|\.[a-z]{2,}(\/|$))\S*$/i.test(text);
const said = (words) => `"${words}"`;

/** Lines in paragraphs: a blank line, or a typed break after a finished sentence, starts another. */
function paragraphs(lines) {
  const out = [[]];
  lines.forEach((l, i) => {
    if (!l.text) return out.push([]);
    out.at(-1).push({ ...l, n: i + 1 });
    if (l.hard && /[.!?:]["'”’)]*$/.test(l.text)) out.push([]);
  });
  return out.filter((p) => p.length);
}

// Said as one: a break inside reads wrongly.
const TOGETHER = ["one another", "each other"];
// Words that lean on the next one: helping verbs, and the words that introduce a noun.
const LEANS = new Set("will would shall should can could may might must cannot my your their our its this these those every".split(" "));
const plain = (text) => wordsOf(text).map((w) => bare(w).toLowerCase());

/** The phrase of `phrases` that a break between these two lines cuts in two, or null. */
function cut(a, b, phrases) {
  const left = plain(a);
  const all = [...left, ...plain(b)];
  return phrases.find((phrase) => {
    const p = plain(phrase);
    for (let at = Math.max(0, left.length - p.length + 1); at < left.length; at++) {
      if (p.every((w, i) => all[at + i] === w)) return p.length > 1;
    }
    return false;
  }) ?? null;
}

/** Why a break between these two lines splits something that belongs together, or null. */
function split(a, b, keep = []) {
  const last = a.text.split(/\s+/).at(-1) ?? "";
  const first = b.text.split(/\s+/)[0] ?? "";
  if (/\p{L}[-‐]$/u.test(last)) return { code: "hyphen-break", message: `breaks ${said(`${last}${first}`)} at its hyphen: put a break before ${said(last)}, or widen the box` };
  const book = BOOKS.includes(bare(last).toLowerCase()) && /^\d/.test(first);
  const numbered = /^(1|2|3|I{1,3})$/.test(last) && BOOKS.includes(bare(first).toLowerCase());
  const verse = /\d[:–-]$/.test(last) && /^\d/.test(first);
  if (book || numbered || verse) return { code: "split-reference", message: `splits the reference ${said(`${last} ${first}`)}: put a break before ${said(last)}` };
  // Two capitalised words in the middle of a sentence are taken for a name. Title case and all
  // capitals say nothing, so those lines are left alone.
  const cap = (w) => /^\p{Lu}\p{Ll}/u.test(bare(w));
  const all = wordsOf(`${a.text} ${b.text}`);
  const before = a.text.split(/\s+/).at(-2);
  const titled = TITLES.has(bare(last).toLowerCase()) && cap(first);
  const named = cap(last) && cap(first) && !/[.,;:!?]$/.test(last) && before && !/[.!?]["'”’]*$/.test(before) && all.filter(cap).length < all.length / 2;
  const phrase = cut(a.text, b.text, [...TOGETHER, ...keep]);
  if (phrase) return { code: "split-phrase", message: `splits ${said(phrase)}: keep those words on one line` };
  if (LEANS.has(last) && first && !WEAK.has(first.toLowerCase())) return { code: "split-phrase", message: `splits ${said(`${last} ${first}`)}: move ${said(last)} down to the next line` };
  return titled || named ? { code: "split-name", message: `may split the name ${said(`${last} ${first}`)}: put a break before ${said(last)}` } : null;
}

/** The findings for one box's drawn lines. */
export function lineFindings(lines, keep = []) {
  const found = [];
  const add = (code, line, message) => found.push({ code, line, message: `Line ${line} ${message}` });
  const widest = Math.max(0, ...lines.map((l) => l.width ?? 0));
  for (const para of paragraphs(lines)) {
    if (para.length < 2) continue;
    for (let i = 0; i < para.length - 1; i++) {
      const [a, b] = [para[i], para[i + 1]];
      const words = a.text.split(/\s+/);
      const last = words.at(-1);
      const broken = split(a, b, keep);
      if (broken) add(broken.code, a.n, broken.message);
      else if (!isAddress(b.text) && words.length > 1 && WEAK.has(last.toLowerCase())) add("weak-ending", a.n, `ends on ${said(last)}: move ${said(last)} down to the start of line ${b.n}`);
    }
    const end = para.at(-1);
    const before = para.at(-2);
    const count = wordsOf(end.text).length;
    const orphan = !isAddress(end.text) && wordsOf(before.text).length > 1 && (count === 1 || (count === 2 && end.text.length <= 8));
    if (orphan) add("orphan", end.n, `is only ${said(end.text)}: move ${said(before.text.split(/\s+/).slice(-1)[0])} down to join it, or widen the box`);
    const short = para.slice(0, -1).find((l) => l.width < widest * 0.6);
    if (short) add("uneven", short.n, `is much shorter than the longest: move ${said(para[para.indexOf(short) + 1].text.split(/\s+/)[0])} up to it, or rebalance the breaks`);
    else if (!orphan && !isAddress(end.text) && end.width < widest * 0.3) add("uneven", end.n, `(${said(end.text)}) is very short: move ${said(before.text.split(/\s+/).slice(-1)[0])} down to it`);
  }
  return found;
}

/** The box drawn in the largest type, and its lines with letters in them. */
function mainWords(drawn) {
  const size = (t) => Math.max(0, ...t.lines.map((l) => l.size ?? 0));
  const box = (drawn?.texts ?? []).filter((t) => t.lines.some((l) => l.text)).sort((a, b) => size(b) - size(a))[0];
  const lines = box?.lines.filter((l) => l.text) ?? [];
  return { box, lines, cap: lines[0]?.size ?? 0, key: lines.map((l) => l.text).join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") };
}

/**
 * A slide one of a pair has on purpose and the other doesn't, as a church describes it: in a group of
 * that prefix, under one of those labels, with a square picture at least that wide. `boxes`:
 * [{ kind, w, h }]. All three have to hold, so a real extra or split slide is still found.
 */
export function isTwinOnly({ group = "", label = "", boxes = [] }, rules = []) {
  return rules.some((r) => group.startsWith(r.group)
    && r.labels.some((l) => l.toLowerCase() === label.trim().toLowerCase())
    && boxes.some((b) => b.kind === "image" && b.w >= r.square_picture_from && Math.abs(b.w - b.h) <= b.w * 0.02));
}

const named = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const untagged = (group) => String(group ?? "").replace(/^\s*[([][^)\]]+[)\]]\s*/, "").trim().toLowerCase();

/**
 * A church's rule that one slide follows another in one look only (`follow`: [{ group, after, label }]):
 * in a group with that prefix, a slide labelled `after` is followed by one labelled `label`. `slides`:
 * [{ group, label }] in order. Returns the followers the other look has none of at that place, which are
 * meant to have no twin. Where the other look does have one there, the two pair like any others.
 */
export function followOnly(slides, rules = []) {
  const only = new Set();
  for (const r of rules) {
    const anchors = (group) => slides.flatMap((s, i) => (s.group === group && named(s.label, r.after) ? [i] : []));
    for (const group of new Set(slides.map((s) => s.group).filter((g) => g?.startsWith(r.group)))) {
      const others = [...new Set(slides.map((s) => s.group))].filter((g) => g !== group && !g?.startsWith(r.group) && untagged(g) === untagged(group));
      if (!others.length) continue;
      for (const [nth, i] of anchors(group).entries()) {
        const next = slides[i + 1];
        if (!next || !named(next.label, r.label)) continue;
        const there = others.some((other) => {
          const at = anchors(other)[nth];
          return at !== undefined && named(slides[at + 1]?.label, r.label);
        });
        if (!there) only.add(i + 1);
      }
    }
  }
  return new Set([...only].map((i) => slides[i]));
}

/** Slides a follow rule asks something after that isn't there. */
function followFindings(slides, rules = []) {
  return rules.flatMap((r) => slides.flatMap((s, i) => (s.group?.startsWith(r.group) && named(s.label, r.after) && !named(slides[i + 1]?.label, r.label)
    ? [{ code: "follow-missing", slide: s.number ?? null, message: `A ${said(r.label)} slide goes straight after ${said(r.after)} in "${s.group}": there is none here.` }]
    : [])));
}

/** The ```refrain-checks blocks of the church folder's skills. */
export function loadChecks(church) {
  const out = { marks: [] };
  let names = [];
  try {
    names = readdirSync(path.join(church, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return out;
  }
  for (const name of names) {
    try {
      const block = /```refrain-checks\n([\s\S]*?)```/.exec(readFileSync(path.join(church, "skills", name, "SKILL.md"), "utf8").slice(0, 100_000))?.[1];
      const rules = block ? JSON.parse(block) : {};
      if (Array.isArray(rules.twins)) out.twins = rules.twins.filter((t) => Array.isArray(t) && t.length === 2 && t.every((x) => typeof x === "string" && x));
      for (const r of rules.twin_only ?? []) {
        if (typeof r?.group === "string" && r.group && Array.isArray(r.labels) && r.labels.every((l) => typeof l === "string") && Number.isFinite(r.square_picture_from)) (out.twinOnly ??= []).push(r);
      }
      for (const r of rules.follow ?? []) {
        if ([r?.group, r?.after, r?.label].every((v) => typeof v === "string" && v.trim())) (out.follow ??= []).push({ group: r.group, after: r.after, label: r.label });
      }
      for (const phrase of rules.keep_together ?? []) {
        if (typeof phrase === "string" && phrase.trim().includes(" ")) (out.keep ??= []).push(phrase.trim().slice(0, 100));
      }
      for (const r of rules.glyphs ?? []) {
        if (typeof r?.font === "string" && r.font && typeof r.wrong === "string" && r.wrong) (out.glyphs ??= []).push(r);
      }
      if (rules.quotes && typeof rules.quotes.mark === "string") out.quotes = rules.quotes;
      for (const m of rules.marks ?? []) {
        if (typeof m?.picture === "string" && m.picture && Number.isFinite(m.gap)) out.marks.push(m);
      }
    } catch {
      // A skill without a readable block asks for no checks.
    }
  }
  return out;
}

const round = (n) => Math.round(n);

/**
 * Where each mark should be: its visible bottom `gap` above the cap height of the words' first line,
 * its visible left on that line's first letter. The words are the box drawn in the largest type.
 */
export function markFindings({ texts = [], pictures = [] }, marks) {
  const found = [];
  const first = mainWords({ texts }).lines[0];
  if (!first) return found;
  for (const p of pictures) {
    const rule = marks.find((m) => `${p.name} ${p.file}`.toLowerCase().includes(m.picture.toLowerCase())
      && p.visible.w >= (m.from_width ?? 0) && p.visible.w < (m.to_width ?? Infinity)
      && first.size >= (m.from_cap ?? 0) && first.size < (m.to_cap ?? Infinity));
    if (!rule) continue;
    const dx = first.left - p.visible.x;
    const dy = first.top - rule.gap - (p.visible.y + p.visible.h);
    if (Math.abs(dx) <= (rule.tolerance ?? 8) && Math.abs(dy) <= (rule.tolerance ?? 8)) continue;
    const to = { x: round(p.box.x + dx), y: round(p.box.y + dy) };
    found.push({ code: "mark-position", box: p.id, name: p.name || p.file, to, message: `The mark ${said(p.name || p.file)} isn't over the first line of the words (${round(first.top - p.visible.y - p.visible.h)} above, should be ${rule.gap}): move it with refrain_edit_boxes, box ${p.id}, x ${to.x}, y ${to.y}.` });
  }
  return found;
}

/**
 * Text boxes nobody sees: a picture above them covers nearly all of each. `boxes` in the file's order,
 * front first: [{ id, kind, x, y, w, h }].
 */
export function hiddenBoxes(boxes) {
  const covers = (p, t) => Math.max(0, Math.min(p.x + p.w, t.x + t.w) - Math.max(p.x, t.x)) * Math.max(0, Math.min(p.y + p.h, t.y + t.h) - Math.max(p.y, t.y)) >= t.w * t.h * 0.9;
  return new Set(boxes.flatMap((t, i) => (t.kind === "text" && boxes.slice(0, i).some((p) => p.kind === "image" && covers(p, t)) ? [t.id] : [])));
}

/**
 * Characters a church has seen a font draw wrongly although its table claims them: `rules` is
 * [{ font, wrong }]. `boxes`: [{ id, name, font, words, caps }].
 */
export function glyphRuleFindings(boxes, rules = []) {
  return boxes.flatMap((b) => {
    const shown = String(b.words ?? "").normalize("NFC");
    const text = b.caps ? shown.toUpperCase() : shown;
    return rules.filter((r) => String(b.font ?? "").toLowerCase() === r.font.toLowerCase()).flatMap((r) => {
      const wrong = [...new Set(r.wrong.normalize("NFC") + (b.caps ? r.wrong.toUpperCase() : ""))].filter((c) => c.trim() && text.includes(c));
      return wrong.length ? [{ code: "wrong-glyph", box: b.id, name: b.name, message: `${b.font} draws ${wrong.join(" ")} wrongly (the church's own list). Choose another font for it, or check the spelling with the person.` }] : [];
    });
  });
}

/**
 * Words drawn partly over a small picture (a logo), or up against the side of the slide. A line wholly
 * inside a picture is words set on it, which is meant.
 */
export function placeFindings({ texts = [], pictures = [], width = 0 }) {
  return texts.flatMap((t) => {
    for (const l of t.lines.filter((x) => x.text)) {
      const box = { x: l.left, y: l.top, w: l.width, h: l.baseline - l.top };
      const over = pictures.find(({ visible: v }) => Math.min(box.x + box.w, v.x + v.w) - Math.max(box.x, v.x) > 4 && Math.min(box.y + box.h, v.y + v.h) - Math.max(box.y, v.y) > 4
        && !(v.x <= box.x && v.y <= box.y && v.x + v.w >= box.x + box.w && v.y + v.h >= box.y + box.h));
      if (over) return [{ code: "over-picture", box: t.id, name: t.name, message: `${said(l.text)} runs into the picture${over.name ? ` ${said(over.name)}` : ""}: narrow box ${t.id}, or break the line.` }];
      if (width && (box.x + box.w > width * 0.98 || box.x < width * 0.02)) return [{ code: "near-edge", box: t.id, name: t.name, message: `${said(l.text)} reaches the edge of the slide: narrow box ${t.id}, or move it in.` }];
    }
    return [];
  });
}

/** Everything about one drawn slide, each finding naming its box. */
export function slideFindings(drawn, checks = { marks: [] }, boxes = []) {
  const hidden = hiddenBoxes(boxes);
  const texts = (drawn.texts ?? []).filter((t) => !hidden.has(t.id));
  const glyphs = (drawn.missingGlyphs ?? []).filter((g) => !hidden.has(g.id)).map((g) => ({ code: "missing-glyph", box: g.id, name: g.name, message: `${g.font} has no ${[...g.chars].join(" ")}: it shows in another face or wrongly. Choose a font that has it, or check the spelling with the person.` }));
  const cut = (drawn.overflow ?? []).map((name) => ({ code: "cut-off", box: null, name, message: `Words are cut off${name ? ` in ${name}` : ""}.` }));
  const lines = texts.flatMap((t) => lineFindings(t.lines, checks.keep).map((f) => ({ ...f, box: t.id, name: t.name, message: `${t.name ? `Box ${said(t.name)}: ` : ""}${f.message}.` })));
  return [...cut, ...lines, ...markFindings({ ...drawn, texts }, checks.marks), ...glyphs, ...barFindings(boxes, texts), ...placeFindings({ ...drawn, texts })];
}

/**
 * What only the whole presentation shows. `slides`: [{ number, group, label, drawn, extra }] in order,
 * `extra` marking one that is meant to have no twin (isTwinOnly).
 * Twins: two groups named with a church's prefixes ("A x" and "B x") hold the same slides in the same
 * order. Quotes: from `long_from_lines` drawn lines on the full-screen slide, the long layout; fewer,
 * the short one; the twin takes the same. A layout is told from the height of its type's capitals.
 */
export function deckFindings(all, { twins = [], quotes = null, follow = [] } = {}) {
  const alone = followOnly(all, follow);
  const slides = all.filter((s) => !s.extra && !alone.has(s));
  const found = followFindings(all, follow);
  const add = (code, s, message) => found.push({ code, slide: s?.number ?? null, message });
  const marked = (s) => quotes && (s?.drawn?.pictures ?? []).some((p) => `${p.name} ${p.file}`.toLowerCase().includes(quotes.mark.toLowerCase()));
  for (const [full, other] of twins) {
    for (const group of new Set(slides.filter((s) => s.group?.startsWith(full)).map((s) => s.group))) {
      const rest = group.slice(full.length);
      const a = slides.filter((s) => s.group === group);
      const b = slides.filter((s) => s.group === `${other}${rest}`);
      if (!b.length) continue;
      const same = (x, y) => (x.label && x.label === y.label) || mainWords(x.drawn).key === mainWords(y.drawn).key;
      const at = a.findIndex((s, i) => !b[i] || !same(s, b[i]));
      const off = at >= 0 ? at : b.length > a.length ? a.length : -1;
      if (off >= 0) add("twin-mismatch", a[off] ?? b[off], `"${group}" has ${a.length} slides and "${other}${rest}" has ${b.length}; they part at position ${off + 1}. Keep them one to one, same order: never split a slide in one only.`);
      if (!quotes) continue;
      for (const [i, s] of a.entries()) {
        if (!marked(s)) continue;
        const { lines, cap } = mainWords(s.drawn);
        const short = cap >= quotes.full?.short_from_cap;
        const long = quotes.long_from_lines ?? 4;
        // Whether the short layout's bigger type would still hold it in fewer lines.
        const inShort = short ? lines.length : Math.max(lines.length, Math.ceil((lines.reduce((n, l) => n + (l.width ?? 0), 0) * (quotes.full?.short_cap / cap)) / quotes.full?.short_width) || 0);
        const wantsShort = inShort < long;
        if (short && !wantsShort) add("quote-layout", s, `This quote draws on ${lines.length} lines: ${long} or more takes the long quote layout.`);
        if (!short && wantsShort) add("quote-layout", s, `This quote is under ${long} lines: it takes the short quote layout.`);
        const twin = b[i];
        if (twin && marked(twin) && (mainWords(twin.drawn).cap >= quotes.thirds?.short_from_cap) !== wantsShort) add("quote-layout", twin, `Its full-screen twin takes the ${wantsShort ? "short" : "long"} quote layout, so this takes the ${wantsShort ? "short" : "long"} one too.`);
      }
    }
  }
  return found;
}
