/** Detect a request typed in the composer. Only the local host can parse and dispatch it. */
export function workspaceIntent(text: string): boolean {
  const line = text.trim();
  if (/^\/(?:read|write|append|edit|list|rsi|train|sft|predict|export|agent|add[-_]model|models|wrap|call|computer|desktop|ingest|search|graph|create[-_]tool|register[-_]tool|use[-_]tool|list[-_]tools)(?:\s|$)/i.test(line)) return true;
  if (line.length > 4096 || /[\r\n]/.test(line)) return false;
  const request = line.toLowerCase()
    .replace(/^(?:(?:please|can you|could you|would you|i want you to)\s+)+/, "")
    .replace(/[.?]$/, "");
  if (/^(?:run|start|launch|do) (?:the |an? |our |my )?(?:(?:saved|synthetic|sensor) )?rsi(?: experiments?| study| jobs?)?(?:$| (?:on|from|using|to|in|into|with) )/.test(request)) return true;
  if (/^(?:train (?:a |the |my )?(?:local )?model|(?:run |do |start |perform )?(?:sft|supervised fine[- ]?tuning)|fine[- ]?tune)(?:$| (?:on|from|for|with|using|a|the|model|smollm2\b|\S+\.json\b))/.test(request)) return true;
  if (/^(?:train (?:on|from|using) |predict (?:with|using) |export (?:my |the )?(?:training |practice |rsi )?traces?\b)/.test(request)) return true;
  if (/^(?:list|show) (?:my |the |all )?(?:(?:local|available|installed|registered) )?(?:models|tools|files)(?:$| in )/.test(request)) return true;
  if (/^(?:add|register) (?:a |the |my )?(?:local |installed )?model [\w.-]+(?::[\w.-]+)?$/.test(request)) return true;
  if (/^(?:choose|select) a (?:registered )?tool (?:to|for) /.test(request)) return true;
  if (/^wrap [\w.-]+(?::[\w.-]+)? (?:for|with) tool calling$/.test(request)) return true;
  if (/^wrap (?:the |my |this )?(?:(?:current|local) )?model(?:$| (?:for tool|with tool|[\w.-]+(?::[\w.-]+)?(?:$| for tool| with tool)))/.test(request)) return true;
  if (/^(?:create|make) (?:a |the |an )?(?:new |custom |durable |local )?(?:agent|tool) (?:called |named )?[\w-]+(?: to |: | for | that )\S/.test(request)) return true;
  if (/^register (?:the |my )?(?:custom |local )?tool (?:from )?(?:[\w-]+|.+\.json["']?)$/.test(request)) return true;
  if (/^(?:use|run|call) (?:the |my )?(?:custom |local )?tool [\w-]+(?: on | with |: )\S/.test(request)) return true;
  if (/^(?:update|refresh|rebuild|build) (?:my |the )?knowledge graph(?:$| |:)/.test(request)) return true;
  if (/^(?:search|query) (?:my |the )?knowledge(?: store| base)? (?:for )?\S/.test(request)) return true;
  if (/^(?:add|index|ingest) .+ (?:to|in|into) (?:my |the |your |its )?knowledge (?:store|base)$/.test(request)) return true;
  if (/^control my desktop(?: in [\w.]+)?(?: to |: )\S/.test(request)) return true;
  if (/^(?:control|operate|(?:use|run) (?:agent[- ]s|computer control) (?:on|with)|open) .+\.html["']?(?: to | and |: )\S/.test(request)) return true;
  if (/^use (?:agent[- ]s|computer control) to .+ on .+\.html["']?$/.test(request)) return true;
  if (/^append to .+\.[a-z][a-z0-9]{0,11}["']? /.test(request)) return true;
  return /^(?:read|summari[sz]e|write|append|edit|rewrite|update|generate|create|save|ingest|index) .+\.[a-z][a-z0-9]{0,11}(?:["']?)(?:$| (?:with|containing|to|and|into|as|in) |: )/.test(request);
}
