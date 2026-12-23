import { test } from "node:test";
import assert from "node:assert/strict";
import { barFindings, rebreak, rebreakBox, refitBar, rtfGaps } from "../server/breaks.js";
import { hiddenBoxes } from "../server/typography.js";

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
