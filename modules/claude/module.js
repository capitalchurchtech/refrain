/**
 * Claude: connect Refrain's MCP server (server/mcp/index.js) to Claude, and watch the slides it is
 * changing, drawn (server/claude-slides.js). On by default: it does nothing until a person presses
 * Connect, and search never depends on it.
 */
export default {
  id: "claude",
  navLabel: "MCP",
  icon: "sparkles",
  // A key of its own, not a Prep tab (owner, 2026-12-22: "an MCP button").
  nav: { group: "service", order: 90 },
  client: { file: "claude.js", init: "initClaude" },
  route: "/claude",
  component: null,
  feature: {
    default: true,
    label: "MCP",
    summary: "Edit slides with Claude",
    description: "Connect Claude to Refrain's MCP server, and watch the slides it changes, drawn as they change.",
    apiPrefixes: ["/api/claude"],
  },
};
