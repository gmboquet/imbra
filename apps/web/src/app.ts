/*
 * The workbench application.
 *
 * `WorkbenchApp` is one class whose methods are written in `app/`, one file per feature, around the
 * state in `app/core.ts`. Importing this module installs all of them; everything outside imports the
 * app from here.
 */
import "./app/lifecycle.js";
import "./app/connection.js";
import "./app/navigation.js";
import "./app/team.js";
import "./app/composer.js";
import "./app/pickers.js";
import "./app/security.js";
import "./app/local-tasks.js";
import "./app/runs.js";
import "./app/research.js";
import "./app/plans.js";
import "./app/workbench-column.js";
import "./app/settings.js";
import "./app/request-settings.js";
import "./app/execution-environment.js";
import "./app/team-execution.js";
import "./app/formats.js";
import "./app/conversations.js";
import "./app/messenger.js";
import "./app/info.js";
import "./app/files.js";
import "./app/folder-access.js";
import "./app/working-folder.js";
import "./app/results.js";
import "./app/library.js";
import type { ClientGateway } from "./gateway.js";
import { WorkbenchApp } from "./app/core.js";

export { WorkbenchApp };
export { claimStanding, dropPoint, within, ROUTING_MODES, REPEATABLE_COMMANDS, SLOW_COMMANDS } from "./app/support.js";

export async function mountImbraApp({
  root,
  gateway,
}: {
  root: HTMLElement;
  gateway: ClientGateway;
}): Promise<WorkbenchApp> {
  const application = new WorkbenchApp(root, gateway);
  await application.start();
  return application;
}
