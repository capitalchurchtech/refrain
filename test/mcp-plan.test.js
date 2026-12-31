// The plan step before a file is made (server/mcp/compat.js): refuses without an approved plan, assumes the
// target version from the date, asks about media, and asks again when an answer changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../server/mcp/server.js";
import { defaultTarget } from "../server/mcp/compat.js";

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
