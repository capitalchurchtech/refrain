import { test } from "node:test";
import assert from "node:assert/strict";
import { presentationScenes, rtfHasWords, rtfFonts, boxLayer } from "../server/slide-scene.js";

const rtf = (words) => Buffer.from(`{\\rtf1\\ansi{\\fonttbl\\f0\\fnil\\fcharset0 HelveticaNeue;}{\\colortbl;\\red255\\green255\\blue255;}{\\*\\expandedcolortbl;;}\\pard\\f0\\fs100 \\cf1 ${words}}`, "latin1");
const box = (words, extra = {}) => ({ info: 2, element: { name: "Verse", bounds: { origin: { x: 1, y: 2 }, size: { width: 300, height: 100 } }, text: { rtf_data: rtf(words) }, ...extra } });
const media = (file, layer) => ({ media: { layer_type: layer, element: { url: { local: { path: `Media/Assets/${file}` } }, image: { drawing: {} } } } });
const cue = (id, actions) => ({ uuid: { string: id }, actions });
const slideAction = (elements) => ({ slide: { presentation: { base_slide: { elements } } } });

test("an empty text box, or a hidden one, draws nothing", () => {
  assert.equal(rtfHasWords(rtf("").toString("latin1")), false);
  assert.equal(rtfHasWords(rtf("\\u8220 ").toString("latin1")), true);
  assert.equal(boxLayer(box(""), { picture: () => null }), null);
  assert.equal(boxLayer(box("Hi", { hidden: true }), { picture: () => null }), null);
  assert.deepEqual(rtfFonts(rtf("x").toString("latin1")), ["HelveticaNeue"]);
});

test("a box tied to the slide label shows the label", () => {
  const el = { ...box("Matthew 1:1"), data_links: [{ slide_Label_Text: {} }] };
  assert.equal(boxLayer(el, { picture: () => null, label: " John 3:16 " }).text.label, "John 3:16");
});

test("background media carries to later slides; foreground media ends at the next", () => {
  const doc = {
    cues: [
      cue("a", [media("back.jpg", 0), slideAction([box("one")])]),
      cue("b", [slideAction([box("two")])]),
      cue("c", [media("front.jpg", 1), slideAction([])]),
      cue("d", [slideAction([])]),
    ],
  };
  const playing = presentationScenes(doc, { picture: (n) => `/media/${n}` }).map((s) => s.scene.layers.filter((l) => l.type === "picture").map((l) => l.name));
  assert.deepEqual(playing, [["back.jpg"], ["back.jpg"], ["front.jpg"], []]);
});

test("slides come in group order, then any in no group", () => {
  const doc = { cues: [cue("x", []), cue("y", []), cue("z", [])], cue_groups: [{ cue_identifiers: [{ string: "z" }] }, { cue_identifiers: [{ string: "y" }] }] };
  assert.deepEqual(presentationScenes(doc).map((s) => s.id), ["z", "y", "x"]);
});

test("a font the table lists but no words use is not asked for", () => {
  const body = "{\\rtf1{\\fonttbl\\f0\\fnil\\fcharset0 HelveticaNeue;\\f1\\fnil\\fcharset0 Unused-Bold;}\\pard\\f0\\fs120 words}";
  assert.deepEqual(rtfFonts(body), ["HelveticaNeue"]);
});
