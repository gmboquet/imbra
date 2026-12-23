import { install } from "./core.js";
import { mountTeamExecution } from "../team-execution-view.js";
import { readExecutionCatalog } from "../execution-environment.js";
import { connectionRouting } from "../connections.js";
import { readTeamReceipt } from "../team-execution-receipt.js";

declare module "./core.js" { interface WorkbenchApp { bindTeamExecution(): void } }
install({
  bindTeamExecution(): void {
    const slot = this.root.querySelector(".messenger-route");
    if (!slot || this.teamExecution) return;
    const button = document.createElement("button"); button.type = "button"; button.id = "team-execution-pick"; button.className = "route-pick";
    slot.append(button);
    this.teamExecution = mountTeamExecution({ root: this.root, button, gateway: this.gateway,
      conversation: () => this.activeConversation, supported: () => this.durableChat?.enabled() !== true,
      environment: () => this.questionExecutionRequest(),
      environments: () => readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]),
      models: () => this.modelCatalog, managed: form => !!connectionRouting(form.get("model"), this.connectionCatalog),
      choosePrimary: () => this.root.querySelector<HTMLButtonElement>("#route-pick")?.click(),
      chooseEnvironment: () => this.root.querySelector<HTMLSelectElement>("#question-execution")?.focus(),
      recentProject: () => {
        for (const post of [...(this.archive?.[this.activeConversation ?? ""] ?? [])].reverse()) {
          const raw = post.teamReceipt;
          const receipt = raw && typeof raw === "object" && "selection" in raw ? readTeamReceipt(raw.selection) : null;
          if (receipt && "selection" in receipt && receipt.selection.project_id) return receipt.selection.project_id;
        }
        return undefined;
      },
    });
    this.root.addEventListener("imbra:code-projects", event => { void this.teamExecution?.open(event.target instanceof HTMLElement ? event.target : undefined); });
  },
});
