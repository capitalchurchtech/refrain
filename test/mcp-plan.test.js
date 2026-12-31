// The plan step before a file is made (server/mcp/compat.js): refuses without an approved plan, assumes the
// target version from the date, asks about media, and asks again when an answer changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../server/mcp/server.js";
import { compatOf, defaultTarget } from "../server/mcp/compat.js";

async function connect() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refrain-plan-"));
  const server = createMcpServer({ root, staging: path.join(root, "staging"), getConfig: () => ({ features: { probundle: false } }), userWorkspaces: path.join(root, "none") });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  await client.listTools();
  return client;
}
const lib = await import("propresenter-bundle").catch(() => null);
const skip = lib ? false : "propresenter-bundle is not installed";
const FIX = lib ? path.join(path.dirname(createRequire(import.meta.url).resolve("propresenter-bundle/package.json")), "test", "fixtures") : "";

test("the target is 21 through January 2027, then 22", () => {
  assert.equal(defaultTarget(new Date("2026-12-17T12:00:00")), "21");
  assert.equal(defaultTarget(new Date("2027-01-31T20:00:00")), "21");
  assert.equal(defaultTarget(new Date("2027-02-01T09:00:00")), "22");
});

test("a file is not made without an approved plan", { skip }, async () => {
  const client = await connect();
  const none = await client.callTool({ name: "refrain_make_copy", arguments: { path: "/nowhere.pro" } });
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /Plan first/);

  const plan = (await client.callTool({ name: "refrain_plan_change", arguments: { goal: "Copy a slide" } })).structuredContent;
  assert.equal(plan.approved, false);
  assert.deepEqual(plan.ask_before_building.map((q) => q.id), ["media"], "the version is assumed, so only media is asked");
  assert.match(plan.script ?? "", /ProPresenter/);

  const early = await client.callTool({ name: "refrain_plan_change", arguments: { plan_id: plan.plan_id, approved: true } });
  assert.equal(early.structuredContent.approved, false, "open questions block approval");
  assert.match(early.structuredContent.reason, /questions are open/);

  const answered = (await client.callTool({ name: "refrain_plan_change", arguments: { plan_id: plan.plan_id, answers: { media: "travel" } } })).structuredContent;
  assert.deepEqual(answered.prompts, ["Approve", "Modify"]);
  const ok = (await client.callTool({ name: "refrain_plan_change", arguments: { plan_id: plan.plan_id, approved: true } })).structuredContent;
  assert.equal(ok.approved, true);

  const changed = (await client.callTool({ name: "refrain_plan_change", arguments: { plan_id: plan.plan_id, answers: { target_version: "22" } } })).structuredContent;
  assert.equal(changed.approved, false, "changing an answer sends the plan back for a yes");
});

/** The invented sample, saved as a given ProPresenter would stamp it. */
function stamped(major, os_ = 15) {
  const { schema, doc } = lib.decodePresentation(fs.readFileSync(path.join(FIX, "sample.pro")));
  doc.application_info = { platform_version: { major_version: os_, minor_version: 5 }, application_version: { major_version: major } };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "refrain-plan-file-")), `v${major}.pro`);
  fs.writeFileSync(file, lib.encodePresentation(schema, doc));
  return file;
}

test("the version is ProPresenter's, not the computer's, and portable media is not reported", { skip }, async () => {
  const c = await compatOf(fs.readFileSync(stamped(22)));
  assert.equal(c.version, "22.0.0");
  assert.deepEqual(c.majors, [22]);
  assert.deepEqual(c.absolute, [], "the sample's media has a portable path beside the full one");
});

test("approval is a separate yes, for the files in the plan, after a newer file is agreed to", { skip }, async () => {
  const client = await connect();
  const plan = async (args) => (await client.callTool({ name: "refrain_plan_change", arguments: args })).structuredContent;
  const file = stamped(22);

  const one = await plan({ goal: "Copy", sources: [{ path: file }], answers: { media: "none", target_version: "21" }, approved: true });
  assert.equal(one.approved, false, "a plan cannot be made and approved in one call");
  assert.deepEqual(one.ask_before_building.map((q) => q.id), ["newer_ok"]);

  await plan({ plan_id: one.plan_id, answers: { newer_ok: true } });
  assert.equal((await plan({ plan_id: one.plan_id, approved: true })).approved, true);

  const other = await client.callTool({ name: "refrain_make_copy", arguments: { plan_id: one.plan_id, path: stamped(21) } });
  assert.match(other.content[0].text, /did not include this file/);

  const bad = await client.callTool({ name: "refrain_plan_change", arguments: { plan_id: one.plan_id, answers: { target_version: "22", media: "x" } } });
  assert.equal(bad.isError, true);
  assert.equal((await plan({ plan_id: one.plan_id })).script.includes("ProPresenter 21"), true, "a refused answer changes nothing");

  const mine = await client.callTool({ name: "refrain_make_copy", arguments: { plan_id: one.plan_id, path: file } });
  assert.equal(mine.isError, undefined, mine.content[0].text);
});
