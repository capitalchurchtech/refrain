// Tests that exercise the file-making tools are not about the plan step, so this approves one first.
// test/mcp-plan.test.js covers the plan step itself.
const GATED = new Set(["refrain_make_copy", "refrain_build_from", "refrain_workspace_to_presentation", "refrain_build_script_bundle"]);

export function autoPlan(client) {
  const call = client.callTool.bind(client);
  client.callTool = async (req, ...rest) => {
    if (GATED.has(req.name) && !req.arguments?.plan_id) {
      const plan = (await call({ name: "refrain_plan_change", arguments: { goal: "test", answers: { media: "none" } } })).structuredContent;
      await call({ name: "refrain_plan_change", arguments: { plan_id: plan.plan_id, approved: true } });
      req = { ...req, arguments: { ...req.arguments, plan_id: plan.plan_id } };
    }
    return call(req, ...rest);
  };
  return client;
}
