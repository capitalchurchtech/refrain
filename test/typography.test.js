import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deckFindings, followOnly, isTwinOnly, lineFindings, loadChecks, markFindings } from "../server/typography.js";

const lines = (...rows) => rows.map((r) => (Array.isArray(r) ? { text: r[0], width: r[1] } : { text: r, width: 500 }));
const codes = (...rows) => lineFindings(lines(...rows)).map((f) => f.code);

test("orphans, weak endings, splits and uneven lines are found", () => {
  assert.deepEqual(codes("Come and see what is", ["new", 90]), ["orphan"]);
  assert.deepEqual(codes("We gather to share the", "good things together"), ["weak-ending"]);
  assert.deepEqual(codes("Read along with us in John", "3:16 this coming week"), ["split-reference"]);
  assert.deepEqual(codes("A letter we know as 1", "Corinthians is next"), ["split-reference"]);
  assert.deepEqual(codes("We will meet our well-", "known neighbours today"), ["hyphen-break"]);
  assert.deepEqual(codes("this was said by Jane", "Example some years ago"), ["split-name"]);
  assert.deepEqual(codes(["Short bit,", 150], "and then a much longer line of words"), ["uneven"]);
});

test("good breaks, stacks and finished sentences are left alone", () => {
  assert.deepEqual(codes("Come and see what", "we have made for you"), []);
  assert.deepEqual(codes("Watch it with us at", ["example.org/watch", 100]), []);
  assert.deepEqual(codes(["Speaker", 300], ["Name", 250]), []);
  assert.deepEqual(codes("A Night Of Worship And", "Prayer For Everyone Here"), ["weak-ending"]);
  assert.deepEqual(lineFindings([{ text: "That is the whole story.", width: 500, hard: true }, { text: "Amen", width: 90 }]), []);
});

test("a mark is moved to sit over the first line, and only when a church says how", () => {
  const drawn = {
    texts: [{ id: "name", lines: [{ text: "A Person", size: 20, top: 900, left: 100 }] }, { id: "words", lines: [{ text: "Words", size: 80, top: 700, left: 120 }] }],
    pictures: [{ id: "m", name: "", file: "Big_Quote.png", box: { x: 100, y: 300 }, visible: { x: 110, y: 320, w: 120, h: 80 } }],
  };
  assert.deepEqual(markFindings(drawn, []), []);
  const [f] = markFindings(drawn, [{ picture: "quote", gap: 40 }]);
  assert.deepEqual([f.box, f.to], ["m", { x: 110, y: 560 }]);
  assert.deepEqual(markFindings(drawn, [{ picture: "quote", gap: 40, to_width: 100 }]), []);
});

test("rules come from a refrain-checks block in the church's skills", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refrain-checks-"));
  assert.deepEqual(loadChecks(dir), { marks: [] });
  fs.mkdirSync(path.join(dir, "skills", "finish"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "finish", "SKILL.md"), '---\nname: finish\n---\n```refrain-checks\n{"marks":[{"picture":"quote","gap":12},{"gap":1}]}\n```\n');
  assert.deepEqual(loadChecks(dir).marks, [{ picture: "quote", gap: 12 }]);
});

test("twin groups stay one to one, and a quote takes the layout its lines call for", () => {
  const quote = (cap, rows, mark = true) => ({ texts: [{ id: "w", lines: Array.from({ length: rows }, (_, i) => ({ text: `word${i}`, size: cap, width: 1500 })) }], pictures: mark ? [{ name: "", file: "Quote.png" }] : [] });
  const checks = { twins: [["(A)", "(B)"]], quotes: { mark: "quote", long_from_lines: 4, full: { short_from_cap: 70, short_cap: 82, short_width: 1600 }, thirds: { short_from_cap: 50 } } };
  const run = (full, other) => deckFindings([{ number: 1, group: "(A) Talk", label: "x", drawn: full }, { number: 2, group: "(B) Talk", label: "x", drawn: other }], checks).map((f) => `${f.code}:${f.slide}`);
  assert.deepEqual(run(quote(54, 5), quote(36, 3)), []);
  assert.deepEqual(run(quote(54, 2), quote(54, 2)), ["quote-layout:1"]);
  assert.deepEqual(run(quote(82, 4), quote(36, 3)), ["quote-layout:1"]);
  assert.deepEqual(run(quote(82, 2), quote(36, 3)), ["quote-layout:2"]);
  const split = deckFindings([{ number: 1, group: "(A) Talk", label: "x" }, { number: 2, group: "(B) Talk", label: "x" }, { number: 3, group: "(B) Talk", label: "x" }], checks);
  assert.deepEqual(split.map((f) => [f.code, f.slide]), [["twin-mismatch", 3]]);
});

test("a slide one side has on purpose is left out, and a real extra one still shows", () => {
  const rules = [{ group: "(B)", labels: ["Card"], square_picture_from: 600 }];
  const square = { group: "(B) Talk", label: "Card", boxes: [{ kind: "image", w: 692, h: 693 }] };
  assert.equal(isTwinOnly(square, rules), true);
  for (const not of [{ ...square, group: "(A) Talk" }, { ...square, label: "Other" }, { ...square, boxes: [{ kind: "image", w: 547, h: 726 }] }, { ...square, boxes: [{ kind: "text", w: 700, h: 700 }] }]) assert.equal(isTwinOnly(not, rules), false);
  const checks = { twins: [["(A)", "(B)"]] };
  const deck = (extra) => [{ number: 1, group: "(A) Talk", label: "x" }, { number: 2, group: "(B) Talk", label: "x" }, { number: 3, group: "(B) Talk", label: "Card", extra }];
  assert.deepEqual(deckFindings(deck(true), checks), []);
  assert.equal(deckFindings(deck(false), checks)[0].code, "twin-mismatch");
});

test("a slide a church has follow another is asked for, and not asked of the other look", () => {
  const rule = { group: "(A)", after: "Point", label: "Blank" };
  const deck = (a, b) => [...a.map((label) => ({ group: "(A) Talk", label })), ...b.map((label) => ({ group: "(B) Talk", label }))].map((s, i) => ({ ...s, number: i + 1 }));
  const codes = (slides) => deckFindings(slides, { twins: [["(A)", "(B)"]], follow: [rule] }).map((f) => `${f.code}:${f.slide}`);
  assert.deepEqual(codes(deck(["Intro", "Point", "Blank", "Verse"], ["Intro", "Point", "Verse"])), []);
  assert.deepEqual(codes(deck(["Point", "Verse"], ["Point", "Verse"])), ["follow-missing:1"]);
  // Both looks end with one: they stay a pair, and only the one in the middle stands alone.
  const slides = deck(["Point", "Blank", "Point", "Blank"], ["Point", "Point", "Blank"]);
  assert.deepEqual(codes(slides), []);
  assert.deepEqual([...followOnly(slides, [rule])].map((s) => s.number), [2]);
});
