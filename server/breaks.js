/**
 * Better line breaks without changing a word, and a highlight bar that follows its words. Pure.
 *
 * A break is made or undone by swapping one space in the box's RTF for one line break, or back, so
 * every style range keeps its place and no letter is touched. Widths come from the caller: measured
 * lines where the slide could be drawn, an estimate where it couldn't.
 */
import { lineFindings } from "./typography.js";

const TOKEN = /\\'[0-9a-fA-F]{2}|\\u-?\d+ ?|\\[a-zA-Z]+-?\d* ?|\\\r?\n|\\[\s\S]|[{}]|\r|\n|[\s\S]/g;
const BREAK = /^(\\\r?\n|\\u823[23] ?|\\line ?|\\par ?)$/;
const DESTINATION = /^\{\\(\*|fonttbl|colortbl|listtext|info|stylesheet|listtable|listoverridetable)/;

/**
 * The words of an RTF body and what separates them: `{ words: n, gaps: [{ start, end, breaks, parts }] }`,
 * gaps[i] being between word i and word i + 1.
 */
export function rtfGaps(rtf) {
  const from = /\\cf\d+ ?/.exec(rtf);
  const gaps = [];
  if (!from) return { words: 0, gaps };
  TOKEN.lastIndex = from.index + from[0].length;
  let depth = 0;
  let skip = 0; // the depth of a group that holds no words
  let words = 0;
  let inWord = false;
  let gap = null;
  for (let m = TOKEN.exec(rtf); m; m = TOKEN.exec(rtf)) {
    const t = m[0];
    if (t === "{") {
      depth++;
      if (!skip && DESTINATION.test(rtf.slice(m.index, m.index + 24))) skip = depth;
      continue;
    }
    if (t === "}") {
      if (skip === depth) skip = 0;
      depth--;
      continue;
    }
    if (skip || t === "\n" || t === "\r") continue;
    const isBreak = BREAK.test(t);
    if (isBreak || t === " ") {
      if (!words) continue;
      gap ??= { start: m.index, end: m.index, breaks: 0, parts: 0 };
      gap.end = m.index + t.length;
      gap.breaks += isBreak ? 1 : 0;
      gap.parts += 1;
      inWord = false;
      continue;
    }
    // Any other control word changes how text looks, not what it says.
    if (t.startsWith("\\") && !/^\\('|u-?\d|[\\{}~_-])/.test(t)) continue;
    if (!inWord) {
      if (gap) gaps.push(gap);
      gap = null;
      words++;
      inWord = true;
    }
  }
  return { words, gaps };
}

/** The same RTF with its lines broken after exactly the words in `after` (indexes), among the gaps it may touch. */
export function rebreak(rtf, after, touch) {
  const { gaps } = rtfGaps(rtf);
  let out = rtf;
  for (let i = gaps.length - 1; i >= 0; i--) {
    const g = gaps[i];
    // A gap of several parts is a paragraph the person made: left as it is.
    if (g.parts !== 1 || !touch(i)) continue;
    const now = rtf.slice(g.start, g.end);
    const want = after.has(i) ? "\\\n" : " ";
    if (now !== want && (now === " " || BREAK.test(now))) out = out.slice(0, g.start) + want + out.slice(g.end);
  }
  return out;
}

const isAddress = (w) => /^\S+(@|\.[a-z]{2,}(\/|$))\S*$/i.test(w);

/**
 * Where to break one paragraph. `words` and their `widths`, the `space` width and the box's `max`.
 * @returns {number[]} indexes of the words a break follows
 */
export function breakParagraph(words, widths, space, max, maxLines = 99, extra = 2, keep = []) {
  const n = words.length;
  const width = (i, j) => widths.slice(i, j + 1).reduce((a, b) => a + b, 0) + space * (j - i);
  let fewest = 1;
  for (let i = 0, used = 0; i < n; i++) {
    used = used ? used + space + widths[i] : widths[i];
    if (used > max && used !== widths[i]) { fewest++; used = widths[i]; }
  }
  const total = width(0, n - 1);
  const text = (i, j) => words.slice(i, j + 1).join(" ");
  let best = null;
  for (let count = fewest; count <= Math.min(fewest + extra, Math.max(fewest, maxLines), n); count++) {
    const target = Math.min(max, total / count);
    const memo = new Map();
    // The cheapest way to set words i.. on `left` lines.
    const from = (i, left) => {
      const key = `${i}:${left}`;
      if (memo.has(key)) return memo.get(key);
      let found = null;
      for (let j = i; j <= n - left; j++) {
        if (left === 1 && j !== n - 1) continue;
        const w = width(i, j);
        if (w > max && j > i) break;
        let cost = ((w - target) / max) ** 2 * 100;
        // The check calls a line this short uneven.
        if (w < target * (left === 1 ? 0.45 : 0.72)) cost += 500;
        if (left === 1) {
          if (count > 1 && (j === i || (j === i + 1 && text(i, j).length <= 8))) cost += 1000;
        } else {
          const rest = from(j + 1, left - 1);
          if (!rest) continue;
          const next = text(j + 1, rest.ends[0]);
          // The same rules the check uses, asked of these two lines.
          const bad = lineFindings([{ text: text(i, j), width: w }, { text: next, width: w }], keep).some((f) => f.line === 1 && f.code !== "uneven" && f.code !== "orphan");
          // "who live / by" breaks no rule, but reads better whole.
          const loose = /\b(who|which|that) \S+$/i.test(text(i, j)) && /^(by|in|with|to|for|from|on|of)\b/i.test(next);
          // Nor is "you / will" wrong, but the two belong on one line.
          const parted = /\b(I|you|we|they|he|she|it)$/.test(text(i, j)) && /^(will|would|shall|should|can|could|may|might|must)\b/.test(next);
          cost += (bad ? 1000 : 0) + (loose || parted ? 20 : 0) + rest.cost;
        }
        if (!found || cost < found.cost) found = { cost, ends: [j, ...(left === 1 ? [] : from(j + 1, left - 1).ends)] };
      }
      memo.set(key, found);
      return found;
    };
    const got = from(0, count);
    if (got && (!best || got.cost + (count - fewest) * 40 < best.cost)) best = { cost: got.cost + (count - fewest) * 40, ends: got.ends };
  }
  return best ? best.ends.slice(0, -1) : [];
}

/**
 * New breaks for a whole box. `text` is its words as they read now, with its typed line breaks. A blank
 * line, a break after a finished sentence, and a break beside a web or email address stay.
 * @returns {string | null} the new RTF, or null when the words can't be matched to it safely
 */
export function rebreakBox(rtf, text, { widthOf, max, maxLines, extra, keep, hold = new Set() }) {
  const words = text.split(/\s+/).filter(Boolean);
  const { gaps, words: found } = rtfGaps(rtf);
  if (found !== words.length || words.length < 2 || words.length > 300) return null;
  const seps = text.trim().split(/\S+/).slice(1, -1);
  const fixed = (i) => hold.has(i) || gaps[i].parts !== 1 || /\n\s*\n/.test(seps[i])
    || (seps[i].includes("\n") && (/[.!?:]["'”’)]*$/.test(words[i]) || isAddress(words[i]) || isAddress(words[i + 1])));
  const after = new Set();
  const space = widthOf(" ");
  let start = 0;
  for (let i = 0; i < words.length; i++) {
    const last = i === words.length - 1;
    if (!last && !fixed(i)) continue;
    const part = words.slice(start, i + 1);
    for (const e of breakParagraph(part, part.map(widthOf), space, max, maxLines, extra, keep)) after.add(start + e);
    start = i + 1;
  }
  return rebreak(rtf, after, (i) => !fixed(i));
}

/**
 * The typed breaks nothing is wrong with, as indexes of the word each follows: they are the person's
 * and stay. `lines` are the box's lines as read or drawn, `found` what lineFindings says of them.
 */
export function heldBreaks(text, lines, found) {
  const at = (n) => lines.slice(0, n).reduce((sum, l) => sum + l.text.replace(/\s+/g, "").length, 0);
  // A finding names a line; the breaks at fault are the ones that made it.
  const faulted = new Set(found.flatMap((f) => (f.code === "orphan" ? [at(f.line - 1)] : f.code === "uneven" ? [at(f.line - 1), at(f.line)] : [at(f.line)])));
  const parts = text.trim().split(/(\s+)/);
  const held = new Set();
  let letters = 0;
  for (let i = 0; i + 1 < parts.length; i += 2) {
    letters += parts[i].length;
    if (parts[i + 1].includes("\n") && !faulted.has(letters)) held.add(i / 2);
  }
  return held;
}

// MARK: highlight bars

/** The flat filled shapes on a slide that could be a highlight behind words: `{ id, name, x, y, w, h }`. */
export const barsOf = (boxes) => boxes.filter((b) => b.kind === "shape" && b.h > 8 && b.h <= 110 && b.w >= 40);

/** The drawn line a bar sits behind, or null: it covers the line's capitals and starts where the line does. */
export function lineBehind(bar, texts) {
  for (const t of texts) {
    for (const [i, l] of t.lines.entries()) {
      if (!l.text) continue;
      const over = Math.min(bar.y + bar.h, l.baseline) - Math.max(bar.y, l.top);
      if (over >= (l.baseline - l.top) * 0.6 && Math.abs(bar.x - l.left) < 60) return { box: t, line: l, index: i };
    }
  }
  return null;
}

/** Words that carry on below a bar, on a line with no highlight of its own. */
function wrapped(bars, texts) {
  const under = (l) => bars.some((b) => Math.min(b.y + b.h, l.baseline) - Math.max(b.y, l.top) >= (l.baseline - l.top) * 0.6 && b.x < l.left + l.width && b.x + b.w > l.left);
  return bars.flatMap((bar) => {
    const hit = lineBehind(bar, texts);
    const next = hit?.box.lines[hit.index + 1];
    if (!next?.text || under(next)) return [];
    return [{ code: "outside-highlight", box: bar.id, name: bar.name, message: `"${next.text}" wraps below the highlight behind "${hit.line.text}": widen the box so it stays on one line, or make highlight ${bar.id} taller.` }];
  });
}

/** Words that run past, or wrap below, the bar behind them. */
export function barFindings(boxes, texts) {
  return [...wrapped(barsOf(boxes), texts), ...barsOf(boxes).flatMap((bar) => {
    const hit = lineBehind(bar, texts);
    if (!hit) return [];
    const past = hit.line.left + hit.line.width - (bar.x + bar.w);
    if (past <= 8) return [];
    return [{ code: "outside-highlight", box: bar.id, name: bar.name, message: `"${hit.line.text}" runs ${Math.round(past)}px past the highlight behind it: widen the highlight (box ${bar.id}) to ${Math.round(bar.w + past + Math.max(4, hit.line.left - bar.x))}.` }];
  })];
}

/**
 * The bar's new x and width, keeping the padding it had around the old words. `before` and `after` are
 * the line's { left, width }.
 */
export function refitBar(bar, before, after) {
  const pad = (v) => (v >= 0 && v <= 60 ? v : 10);
  const left = pad(before.left - bar.x);
  const right = pad(bar.x + bar.w - (before.left + before.width));
  return { x: Math.round(after.left - left), width: Math.round(after.width + left + right) };
}
