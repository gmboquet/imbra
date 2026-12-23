import { decodeWorkspace, type ProjectPlanDocument } from "@imbra/client-contracts";
import { indexKey, projectKey, readIndex, readProject, readStored, type Project } from "./project-store.js";

export const localPlanChoices = (workspace: string): Array<{ id: string; title: string }> =>
  readIndex(readStored(indexKey(workspace))).filter(item => !item.archivedAt).map(item => ({ id: item.projectID, title: item.name }));

export function loadLocalPlan(workspace: string, id: string): ProjectPlanDocument {
  const raw = readStored(projectKey(workspace, id));
  const project = raw ? readProject(JSON.parse(raw)) : null;
  if (!project) throw new Error("This local draft is no longer available.");
  return migrateLocalPlan(project);
}

/** Copy editorial intent only. Client-entered completion, spend and assignments are not receipts. */
export function migrateLocalPlan(project: Project): ProjectPlanDocument {
  const taskIDs = new Map(project.tasks.map((task, index) => [task.taskID, `task-${index + 1}`]));
  const milestoneIDs = new Map(project.milestones.map((milestone, index) => [milestone.milestoneID, `milestone-${index + 1}`]));
  if (taskIDs.size !== project.tasks.length || milestoneIDs.size !== project.milestones.length) {
    throw new Error("This draft has duplicate task or milestone IDs. Resolve them in the local draft before copying it.");
  }
  const plan: ProjectPlanDocument = {
    schema_version: "1.0.0", objective: project.spec.objective.text || project.name,
    strategy: "", criteria: project.spec.criteria.map(item => item.text.text).filter(text => text.trim()),
    milestones: project.milestones.map(item => ({ id: milestoneIDs.get(item.milestoneID)!, title: item.name, due: item.dueISO?.slice(0, 10) ?? null })),
    tasks: project.tasks.map(item => {
      if (item.dependsOn.some(id => !taskIDs.has(id))) throw new Error(`“${item.title}” refers to a missing task. Fix that dependency in the local draft.`);
      if (item.milestoneID !== null && !milestoneIDs.has(item.milestoneID)) throw new Error(`“${item.title}” refers to a missing milestone.`);
      const resources: Record<string, number> = {};
      if ([item.estimate.tokens, item.estimate.hours].some(value => value !== null && (!Number.isFinite(value) || value < 0))) throw new Error(`“${item.title}” has an invalid estimate.`);
      if (item.estimate.tokens !== null) resources["tokens"] = Math.ceil(item.estimate.tokens);
      if (item.estimate.hours !== null) resources["wall_seconds"] = Math.ceil(item.estimate.hours * 3_600_000);
      return { id: taskIDs.get(item.taskID)!, title: item.title, instructions: item.note || "", kind: "ai", assignee: null,
        dependencies: item.dependsOn.map(id => taskIDs.get(id)!), milestone: item.milestoneID === null ? null : milestoneIDs.get(item.milestoneID)!,
        due: null, resources };
    }),
    sources: [],
    extensions: {
      "imbra.app:migration": {
        source_project_id: project.projectID, source_name: project.name,
        objective_authorship: JSON.parse(JSON.stringify(project.spec.objective)),
        output_schema_intent: project.spec.outputSchema.text, non_goals: project.spec.nonGoals.text,
        criteria_authorship: JSON.parse(JSON.stringify(project.spec.criteria)),
        original_milestone_dates: project.milestones.map(item => ({ id: item.milestoneID, due: item.dueISO })),
      },
    },
  };
  return decodeWorkspace(plan, "plan_document");
}
