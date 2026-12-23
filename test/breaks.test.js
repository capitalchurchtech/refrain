import { test } from "node:test";
import assert from "node:assert/strict";
import { barFindings, heldBreaks, rebreak, rebreakBox, refitBar, rtfGaps } from "../server/breaks.js";
import { hiddenBoxes, lineFindings, placeFindings } from "../server/typography.js";

const rtf = (body) => `{\\rtf1\\ansi{\\fonttbl\\f0\\fnil\\fcharset0 A B;}\n{\\colortbl;\\red0\\green0\\blue0;}\n\\pard\\tx1\n\n\\f0\\fs80 \\cf1 ${body}}`;

test("words and gaps are found past control words and escapes", () => {
  const { words, gaps } = rtfGaps(rtf("one \\f1\\b two\\\nt\\uc0\\u333 r \\'92s \\\n\\\nend"));
  assert.equal(words, 5);
  assert.deepEqual(gaps.map((g) => [g.parts, g.breaks]), [[1, 0], [1, 1], [1, 0], [3, 2]]);
});

test("a break moves by swapping a space and a line break, nothing else", () => {
  const before = rtf("alpha beta\\\ngamma delta");
  const after = rebreak(before, new Set([2]), () => true);
  assert.equal(after, rtf("alpha beta gamma\\\ndelta"));
  assert.equal(rebreakBox(before, "not these words", { widthOf: () => 1, max: 10 }), null, "refused when the words don't match");
});

test("a paragraph the person made stays", () => {
  const text = "First part ends here.\nsecond part of it";
  const out = rebreakBox(rtf("First part ends here.\\\nsecond part of it"), text, { widthOf: (w) => w.length, max: 100 });
  assert.match(out, /here\.\\\nsecond/);
});

test("words past their highlight are found, and a bar keeps its padding", () => {
  const line = { text: "A longer reference", left: 110, width: 400, top: 910, baseline: 940 };
  const boxes = [{ id: "h", name: "Highlight", kind: "shape", x: 100, y: 905, w: 200, h: 48 }];
  assert.equal(barFindings(boxes, [{ id: "t", lines: [line] }])[0].code, "outside-highlight");
  assert.deepEqual(barFindings([{ ...boxes[0], w: 420 }], [{ id: "t", lines: [line] }]), []);
  assert.deepEqual(refitBar(boxes[0], { left: 110, width: 180 }, { left: 110, width: 400 }), { x: 100, width: 420 });
});

test("words under a picture are not checked", () => {
  const text = { id: "t", kind: "text", x: 0, y: 0, w: 710, h: 710 };
  const picture = { id: "p", kind: "image", x: 9, y: 9, w: 692, h: 693 };
  assert.deepEqual([...hiddenBoxes([picture, text])], ["t"]);
  assert.deepEqual([...hiddenBoxes([text, picture])], [], "a picture behind words hides nothing");
});

const row = (text, more = {}) => ({ text, width: text.length * 10, ...more });

test("phrases said as one are not split, and a church can name its own", () => {
  const codes = (a, b, keep) => lineFindings([row(a), row(b)], keep).map((f) => f.code);
  assert.deepEqual(codes("we look after one", "another every day"), ["split-phrase"]);
  assert.deepEqual(codes("and in time you will", "see the whole garden"), ["split-phrase"]);
  assert.deepEqual(codes("the garden grows in this", "kind of warm weather"), ["split-phrase"]);
  assert.deepEqual(codes("they asked us to do this", "and we did it gladly"), []);
  assert.deepEqual(codes("the neighbours who sing", "by the river are welcome"), []);
  assert.deepEqual(codes("the neighbours who sing", "by the river are welcome", ["sing by the river"]), ["split-phrase"]);
});

test("a typed break with nothing wrong with it stays", () => {
  const text = "The bread is warm,\nand the table by the\nwindow is ready for you";
  const lines = text.split("\n").map((l) => row(l));
  const hold = heldBreaks(text, lines, lineFindings(lines));
  assert.deepEqual([...hold], [3], "the break after the comma, not the one after 'the'");
  const out = rebreakBox(rtf(text.replaceAll("\n", "\\\n")), text, { widthOf: (w) => w.length * 10, max: 260, hold });
  assert.match(out, /warm,\\\nand/);
  assert.doesNotMatch(out, /by the\\\n/);
});

test("words into a logo, at the slide's edge, or wrapping below their highlight are found", () => {
  const line = (text, left, width, top = 900) => ({ text, left, width, top, baseline: top + 30 });
  const logo = { name: "logo", visible: { x: 1700, y: 880, w: 160, h: 140 } };
  const found = (l, pictures = []) => placeFindings({ texts: [{ id: "t", lines: [l] }], pictures, width: 1920 }).map((f) => f.code);
  assert.deepEqual(found(line("A long line of authors", 700, 1040), [logo]), ["over-picture"]);
  assert.deepEqual(found(line("Short", 700, 300), [logo]), []);
  assert.deepEqual(found(line("Set on a badge", 1710, 100), [logo]), [], "wholly inside is meant");
  assert.deepEqual(found(line("Up to the side", 1300, 600)), ["near-edge"]);
  const bar = { id: "h", name: "Highlight", kind: "shape", x: 100, y: 895, w: 500, h: 44 };
  const two = { id: "t", lines: [line("Ada, Bea and", 110, 300), line("Cyrus Example", 110, 300, 945)] };
  assert.match(barFindings([bar], [two])[0].message, /wraps below/);
  assert.deepEqual(barFindings([{ ...bar, h: 100 }], [two]), []);
});
