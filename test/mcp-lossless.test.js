import { test } from "node:test";
import assert from "node:assert/strict";
import { survivesRewrite } from "../server/mcp/lossless.js";

const lib = await import("propresenter-bundle").catch(() => null);
const skip = lib ? false : "propresenter-bundle is not installed";

// A presentation named "A" with one field no schema has (number 500, a string).
const withUnknown = () => {
  const s = lib.loadSchema();
  const known = Buffer.from(s.Presentation.encode(s.Presentation.fromObject({ name: "A" })).finish());
  return Buffer.concat([known, Buffer.from([0xa2, 0x1f, 0x02, 0x68, 0x69])]);
};

test("a field the schema doesn't name is kept through a rewrite", { skip }, () => {
  assert.equal(survivesRewrite(lib, withUnknown()), true);
});

test("a rewrite that would drop or change anything is caught", { skip }, () => {
  const dropping = { ...lib, encodePresentation: (schema, doc) => lib.encodePresentation(schema, { name: doc.name }) };
  assert.equal(survivesRewrite(dropping, withUnknown()), false);
  const renaming = { ...lib, encodePresentation: (schema, doc) => lib.encodePresentation(schema, { ...doc, name: "B" }) };
  assert.equal(survivesRewrite(renaming, withUnknown()), false);
});

test("bytes that aren't a presentation don't pass", { skip }, () => {
  assert.equal(survivesRewrite(lib, Buffer.from([0x0a, 0xff])), false);
});
