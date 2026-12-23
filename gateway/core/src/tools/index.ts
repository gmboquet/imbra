import type { ToolSpec } from "../types.js";
import { bashTool } from "./bash.js";
import { editTool, globTool, grepTool, lsTool, readTool, writeTool } from "./fs.js";
import { earthEmbeddingTool } from "./earth.js";
import { readInstrumentTool } from "./instrument.js";
import { pythonTool } from "./python.js";
import { fetchPageTool } from "./web.js";
import { webSearchTool } from "./web-search.js";
import type { Tool } from "./types.js";

export const builtinTools: Tool[] = [
  readTool,
  writeTool,
  editTool,
  lsTool,
  globTool,
  grepTool,
  bashTool,
  earthEmbeddingTool,
  readInstrumentTool,
  pythonTool,
  fetchPageTool,
  webSearchTool,
];

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: Tool[] = builtinTools) {
    for (const t of tools) this.tools.set(t.name, t);
  }

  add(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  specs(): ToolSpec[] {
    return this.list().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }
}

export * from "./types.js";
export { createWebSearchTool, SearchRefused, type SearchEngineBinding, type WebSearchHit, type WebSearchReply } from "./web-search.js";
export {
  bashTool,
  earthEmbeddingTool,
  editTool,
  fetchPageTool,
  globTool,
  grepTool,
  lsTool,
  pythonTool,
  readInstrumentTool,
  readTool,
  webSearchTool,
  writeTool,
};
