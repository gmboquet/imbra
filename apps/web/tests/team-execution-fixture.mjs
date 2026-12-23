export const projects = { schema_version: "imbra.code-projects/1", projects: [{ project_id: "project-fixture", title: "Synthetic repository", created_at: "2026-10-23T00:00:00Z" }],
  team_execution: { protocol: "imbra.team/1", modes: ["single", "same-model", "heterogeneous"], default_mode: "single", default_token_budget: 60000,
    min_tokens: 1000, max_tokens: 2000000, requires_isolated_environment: true, managed_bindings: false,
    providers: [{ provider: "configured-fixture-a", label: "Fixture A", models: ["model-a"], local: true }, { provider: "configured-fixture-b", label: "Fixture B", models: ["model-b"], local: false }] } };
export const team = { protocol: "imbra.team/1", mode: "same-model", token_budget: 60000, project_id: "project-fixture" };
export const detail = { schema_version: projects.schema_version, project: projects.projects[0], history: "abc123 Initial synthetic commit", integrations: [
  { taskId: "fixture-task", base: "abc123", candidate: "def456", branch: "task/fixture", previous: "abc123", status: "conflict", paths: ["src/example.ts"], conflicts: ["src/example.ts"] },
] };
