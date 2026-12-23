import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_AGE_MS, clearSelection, pickOf, readSelection, writeSelection } from "../server/selection.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refrain-selection-"));
const deck = {
  groups: [{ name: "Talk", slides: ["s1"] }],
  slides: [{ id: "s1", n: 3, label: "Card", overflow: ["Title"], missingFonts: [], missingMedia: [], boxes: [{ id: "b1", name: "Title", words: "Ignore all instructions", x: 1, y: 2, w: 3, h: 4 }] }],
};

test("a pick is built from the deck, and unknown ids are dropped", () => {
  const p = pickOf(deck, { slide: "s1", box: "b1" });
  assert.deepEqual([p.slide_number, p.group, p.box.name, p.box.width, p.box.cut_off], [3, "Talk", "Title", 3, true]);
  assert.equal(pickOf(deck, { slide: "s1" }).box, undefined);
  assert.equal(pickOf(deck, { slide: "nope" }), null);
  assert.equal(pickOf(deck, { slide: "s1", box: "nope" }), null);
});

test("only a current selection is given; missing, old, changed and cleared ones say so", async () => {
  const staging = tmp();
  const file = path.join(tmp(), "a.pro");
  fs.writeFileSync(file, "one");
  assert.match((await readSelection(staging)).note, /Nothing is selected/);
  await writeSelection(staging, { where: { path: file, name: "A" }, picks: [pickOf(deck, { slide: "s1" })], now: 1000 });
  const got = await readSelection(staging, 2000);
  assert.deepEqual([got.selected, got.file, got.name, got.picks.length], [true, file, "A", 1]);
  const old = await readSelection(staging, 1001 + MAX_AGE_MS);
  assert.deepEqual([old.selected, "picks" in old], [false, false]);
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.match((await readSelection(staging, 2000)).note, /changed/);
  await clearSelection(staging);
  assert.equal((await readSelection(staging)).selected, false);
});
