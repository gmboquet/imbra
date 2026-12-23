import type { ProjectPlanDocument } from "@imbra/client-contracts";

export const RESEARCH_TEMPLATES = [
  { id: "study", title: "Research study", description: "Evidence → competing hypotheses → experiment → review." },
  { id: "analysis", title: "Data analysis", description: "Data quality → analysis → robustness → reproducibility." },
  { id: "benchmark", title: "Model evaluation", description: "Dataset audit → baselines → held-out evaluation → review." },
] as const;
export type ResearchTemplateID = typeof RESEARCH_TEMPLATES[number]["id"];

/** Draft intent only. No deadlines, resource grants, execution or findings are invented. */
export function researchTemplate(plan: ProjectPlanDocument, template: ResearchTemplateID, principal: string): ProjectPlanDocument {
  if (plan.tasks.length || plan.milestones.length) throw new Error("Use a template before adding tasks or milestones. Your plan is unchanged.");
  const draft = structuredClone(plan);
  const stages: Array<[string, string, "ai" | "human"]> = template === "study" ? [
    ["Map the evidence", "Find relevant primary evidence. Record sources, methods, contradictory results and open questions. Identify gaps in access or coverage.", "ai"],
    ["Compare hypotheses", "State competing explanations and their testable predictions. Distinguish prior evidence from assumptions. Propose a test that can discriminate among them.", "ai"],
    ["Review the study design", "Review the question, hypotheses, experimental controls, analysis criteria and resource limits. Record required changes before execution.", "human"],
    ["Run the agreed investigation", "Follow the reviewed design within approved resources. Preserve inputs, methods, versions and outputs; report deviations and failed attempts.", "ai"],
    ["Challenge the findings", "Check robustness, alternative explanations, uncertainty and reproducibility. Include negative results and evidence that could change the strategy.", "ai"],
    ["Review conclusions and next steps", "Check whether the evidence meets the success criteria. Record unresolved questions, limitations and whether to revise the strategy or proceed.", "human"],
  ] : template === "analysis" ? [
    ["Audit the data", "Inspect source provenance, units, schemas, missing values, duplicates and sampling bias. Preserve original files and document exclusions.", "ai"],
    ["Explore and specify the analysis", "Visualize distributions and relationships. Define the estimand, assumptions, baselines and uncertainty method before confirmatory analysis.", "ai"],
    ["Review the analysis plan", "Check that the proposed analysis answers the question, uses appropriate controls and stays within the resource limits.", "human"],
    ["Analyze and test robustness", "Run the reviewed analysis. Report uncertainty, sensitivity to assumptions, missingness and alternative specifications.", "ai"],
    ["Review the reproducible result", "Check source-to-result provenance, units, code and methods. Record limits on interpretation and the next useful investigation.", "human"],
  ] : [
    ["Audit evaluation data", "Check dataset provenance, permissions, duplicates, contamination and train/evaluation overlap. Define independent splits and preserve versioned manifests.", "ai"],
    ["Specify baselines and metrics", "Define relevant baselines, quality and failure metrics, cost and latency measurements, and the criteria for improvement before evaluation.", "ai"],
    ["Review the evaluation protocol", "Review held-out data independence, metrics, comparisons and compute limits. Resolve leakage and consent issues before running evaluation.", "human"],
    ["Run the held-out evaluation", "Evaluate the agreed candidates and baselines on the fixed protocol. Preserve predictions, failures, configurations and measured resource use.", "ai"],
    ["Review the improvement claim", "Check uncertainty, regressions and the quality/cost tradeoff. Record whether the evidence supports a change; do not treat benchmark completion as automatic promotion.", "human"],
  ];
  const milestone = `milestone-${crypto.randomUUID()}`;
  draft.milestones.push({ id: milestone, title: "Review the evidence and decide next steps", due: null });
  draft.strategy ||= "Build from traceable evidence, compare alternatives, review the method before execution, and revise the approach when results challenge the assumptions.";
  if (!draft.criteria.length) draft.criteria = ["Inputs, methods and outputs are traceable and reproducible.", "The main conclusion is compared with plausible alternatives and includes uncertainty.", "Limitations, failed attempts and remaining questions are recorded."];
  draft.tasks = stages.map(([title, instructions, kind]) => ({ id: `task-${crypto.randomUUID()}`, title, instructions, kind, assignee: kind === "human" ? principal : null, dependencies: [], milestone, due: null, resources: {} }));
  draft.tasks.forEach((task, index) => { if (index > 0) task.dependencies = [draft.tasks[index - 1]!.id]; });
  return draft;
}
