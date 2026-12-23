export const executionCatalog = { protocol: "imbra.execution/1", default_profile: "native", profiles: [
  { id: "native", label: "Native sandbox", kind: "native", revision: "native-1", available: true, reason: "Configured" },
  { id: "host", label: "Computer access", kind: "host", revision: "host-1", available: true, reason: "Host approvals" },
  { id: "cloud", label: "Cloud sandbox", kind: "cloud", revision: "cloud-1", available: false, reason: "Configure a sandbox bridge" },
] };
export function installExecutionFixture(app) {
  app.state.session.extensions = { ...app.state.session.extensions, "imbra.app:execution_environments": structuredClone(executionCatalog) };
  app.preferences ??= { load: () => ({ defaultExecutionProfile: "", defaultApprovalMode: "manual" }) };
  app.questionExecutionProfile ??= null;
  app.approvalMode ??= "manual";
}
