import { test } from "node:test";
import assert from "node:assert/strict";
import { lanesOf, pairSlides, twinsOf } from "../server/claude-twins.js";

const group = (id, name, slides = []) => ({ id, name, slides });
const slide = (id, label, words = "") => ({ id, label, words });

test("looks come from arrangements that share no group; smaller ones inside them are set aside", () => {
  const groups = [group("a", "One"), group("b", "Two"), group("c", "Three"), group("d", "Four")];
  const arrangements = [{ name: "Big", groups: ["a", "b"] }, { name: "Part", groups: ["a"] }, { name: "Other", groups: ["c", "d"] }];
  assert.deepEqual(lanesOf({ groups, arrangements }).map((l) => l.name), ["Big", "Other"]);
  // Arrangements that share a group are orders of one set of slides, not looks.
  assert.deepEqual(lanesOf({ groups, arrangements: [{ name: "x", groups: ["a", "b"] }, { name: "y", groups: ["b", "c"] }] }), []);
});

test("without arrangements, bracketed tags on group names make the looks", () => {
  const groups = [group("a", "(A) Talk"), group("b", "(B) Talk")];
  assert.deepEqual(lanesOf({ groups, arrangements: [] }).map((l) => l.name), ["A", "B"]);
  assert.deepEqual(lanesOf({ groups: [group("a", "(A) Intro"), group("b", "(B) Outro")], arrangements: [] }), []);
});

test("slides pair by label, then words, then position; an uneven repeat with no clear words gets none", () => {
  const ids = (pairs) => pairs.map(([x, y]) => `${x.id}-${y.id}`).sort();
  const a = [slide(1, "Card", "one wording"), slide(2, "Blank"), slide(3, "Blank"), slide(4, "Verse", "in the beginning was"), slide(5, "Verse", "nothing like")];
  const b = [slide(11, "Card", "other words"), slide(12, "Blank"), slide(13, "Blank"), slide(14, "Verse", "in the beginning was the word")];
  assert.deepEqual(ids(pairSlides(a, b)), ["1-11", "2-12", "3-13", "4-14"]);
  assert.deepEqual(pairSlides([slide(1, "Blank"), slide(2, "Blank")], [slide(3, "Blank")]), []);
  assert.deepEqual(pairSlides([slide(1, "Fair · image")], [slide(2, "Fair")]).length, 1);
  assert.deepEqual(pairSlides([slide(1, "Giving A")], [slide(2, "Giving B")]), []);
});

test("three looks offer each, and a file with no pairs offers none", () => {
  const groups = [group("a", "Sat", ["1"]), group("b", "Sun", ["2"]), group("c", "Eve", ["3"])];
  const arrangements = groups.map((g) => ({ name: g.name, groups: [g.id] }));
  const t = twinsOf({ groups, arrangements }, [slide("1", "Card"), slide("2", "Card"), slide("3", "Card")]);
  assert.deepEqual(t.lanes, ["Sat", "Sun", "Eve"]);
  assert.deepEqual(t.of.get("1"), { lane: 0, twins: { 1: "2", 2: "3" } });
  assert.deepEqual(twinsOf({ groups, arrangements }, [slide("1", "A"), slide("2", "B"), slide("3", "C")]).lanes, []);
});
