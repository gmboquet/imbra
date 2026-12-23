export type Setting = "approval" | "model" | "environment" | "folder";
export type Intent = { setting: Setting; request: string; defaults: boolean; explicit: boolean };
export type Option = { value: string; label: string; local?: boolean };

function words(text: string): string {
  return text.trim().toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ");
}

/** A request to do work with a model, folder or sandbox is still a normal message. */
function settingRequested(text: string): Setting | null {
  const line = words(text).replace(/^(?:(?:please|can you|could you|would you|i want (?:you )?to|i'd like (?:you )?to|let's) )+/, "");
  if (/^(?:请|請|改|切换|切換|打开|打開|启用|啟用|关闭|關閉|设置|設定|[只仅僅]?使用|不要|自动|自動|每次|取消)/.test(line)) {
    if (/分析|总结|總結|解释|解釋|编写|撰寫|翻译|翻譯|读取|讀取|检查|檢查|帮我写|幫我寫/.test(line)) return null;
    if (/审批|批准|核准|权限|權限|确认|確認|询问|詢問/.test(line)) return "approval";
    if (/文件夹|資料夾/.test(line)) return "folder";
    if (/沙盒|沙箱|执行环境|執行環境/.test(line)) return "environment";
    return /模型/.test(line) ? "model" : null;
  }
  if (!/^(?:set|make|stop|start|ask|require|approve|automatically approve|auto[- ]?approve|always|never|don't|do not|disable|enable|turn|change|use|switch|show|open|update|choose|reduce|remove|forget|clear|connect|attach|add|pick|keep|give|allow|only|limit|quit|skip|fewer|no more|bypass|restore|work in|run in)\b/.test(line)) return null;
  if (/^(?:(?:do not|don't|never|stop|quit|keep|always|start) )?ask(?:ing)? (?:me )?for (?:my )?(?:permission|approval|confirmation) to \w/.test(line)) return "approval";
  if (/\b(?:in (?:my|this|the) (?:app|code|project|script)|for (?:my|the) (?:site|app)|to (?:write|explain|summarize|solve|calculate|generate|analy[sz]e|predict|check|answer|read|translate|review|compare|create|process|run|test)|one[- ]time|just once|this once|only once)\b/.test(line)) return null;
  if (/^(?:don't|do not|never) (?:change|alter|touch|modify|update)\b/.test(line)) return null;

  if (/\bmodel (?:output|results?|predictions?|architecture|parameters|weights|performance)\b/.test(line)) return null;
  const access = /\b(?:working folder|working directory|read.only folder|folder access|(?:attach|choose|pick|remove|forget|clear|add|connect) (?:a |my |the |this )?folder)\b/;
  if (access.test(line)) return "folder";
  if (/\b(?:approvals?|auto[- ]?approv\w*|permissions?|security (?:settings|controls)|confirmations?|prompts? for permission)\b/.test(line)
      || /\b(?:stop|keep|quit) (?:asking|interrupting|prompting|nagging) me\b|\b(?:ask|confirm) (?:me )?(?:first|every time|before)\b|\bapprov(?:e|ing) (?:everything|automatically|each|every|all)\b|\bfewer (?:prompts|interruptions)\b/.test(line)) return "approval";
  if (/^(?:use|run in|work in) .*?\b(?:to|for|and|with) (?!(?:all |this )?(?:new |future )?(?:chat|conversation))/.test(line)) return null;
  if (/\b(?:sandbox|execution environment|computer access)\b/.test(line)) return "environment";
  if (/\b(?:(?:my|the|this|default|ai|local|chat) models?|local[- ]only|models? on this (?:device|machine|computer))\b/.test(line)
      || /\b(?:(?:switch|change|choose|set|pick|use) model|model to)\b/.test(line)
      || /\b(?:switch to|use) (?:the |a )?(?:qwen(?:\d+(?:\.\d+)?)?|smollm2|\d+(?:\.\d+)?b)\b/.test(line)) return "model";
  return null;
}

/** Only a line submitted by the person at the composer can open a review.
 * Parsing, including a model suggestion, never applies a choice. */
export function settingIntent(text: string): Intent | null {
  const said = text.trim();
  if (!said || said.length > 500 || /[\r\n]/.test(said)) return null;
  const command = /^\/(permissions?|approvals?|security|model|sandbox|environment|folder)(?:\s+(.*))?$/i.exec(said);
  const request = command ? (command[2] ?? "").trim() : said;
  const key = command?.[1]?.toLowerCase();
  const setting = !key ? settingRequested(said) : key === "folder" ? "folder" : key === "model" ? "model"
    : key === "sandbox" || key === "environment" ? "environment" : "approval";
  if (!setting) return null;
  const defaults = /\b(?:as (?:the |my )?default|default (?:model|permissions?|approvals?|environment|sandbox)|by default|(?:all|new|future) (?:chats|conversations)|globally)\b|默认|預設/i.test(request);
  return { setting, request, defaults, explicit: !!command };
}

/** Resolve the direction of a switch before looking for a mode name inside it. */
export function approvalHint(text: string): "auto" | "manual" | "" {
  const line = words(text);
  if (/^(?:manual|ask|ask first)$/.test(line)) return "manual";
  if (/^(?:auto|automatic|auto[- ]?approve)$/.test(line)) return "auto";
  if (/\b(?:or|whether|instead of|except|unless)\b|或者|还是|還是/.test(line)) return "";
  const off = /\b(?:disable|turn off|switch off|stop|don't|do not|never|no more|skip|quit) (?:the )?/;
  const automation = /\b(?:auto[- ]?approv\w*|automatically|automatic|always approve|approve all|auto|bypass)\b|自[动動]/;
  const prompts = /\b(?:approvals?|permissions?|prompts?|confirmations?|asking|ask|manual)\b/;
  if (/\b(?:don't|do not|never) (?:stop asking|skip|bypass)\b/.test(line)) return "manual";
  if (/\b(?:don't|do not|never) (?:disable|turn off)\b/.test(line)) return "";
  if (/\b(?:and|but)\b/.test(line) && automation.test(line) && /\b(?:manual|ask|stop|turn off|disable)\b/.test(line)) return "";
  if (/\b(?:do not|don't|never)\b.*\bwithout (?:my |explicit )?(?:asking|approval|permission|confirmation)\b/.test(line)) return "manual";
  if (automation.test(line)) {
    if (off.test(line) || /\b(?:off|disabled)\b|[关關][闭閉]自[动動]|不要自[动動]/.test(line)) return "manual";
    if (/\b(?:ask|manual|not|no)\b/.test(line)) return "";
    return "auto";
  }
  if (prompts.test(line) && (off.test(line) || /\b(?:off|disabled|without|fewer|reduce)\b/.test(line))) return "auto";
  if (/\b(?:fewer interruptions|stop (?:interrupting|prompting|nagging) me)\b|不要(?:再)?(?:[询詢][问問]|[确確][认認])/.test(line)) return "auto";
  if (/\b(?:ask (?:me )?(?:first|before|every|for)|manual|approve each|always ask|require (?:approval|confirmation|permission)|keep asking)\b|每次|先[询詢]|手[动動]/.test(line)) return "manual";
  if (prompts.test(line) && /\b(?:enable|restore|on|enabled)\b/.test(line)) return "manual";
  return "";
}

export function optionHint(text: string, options: readonly Option[]): string {
  const line = words(text);
  if (!line || /\b(?:not|don't|never|or|instead of|disable)\b|不要|或者/.test(line)) return "";
  const exact = options.filter(o => words(o.value) === line || words(o.label) === line);
  if (exact.length) return exact.length === 1 ? exact[0]!.value : "";
  const matches = (name: string) => {
    const value = words(name);
    if (!value) return false;
    for (let i = line.indexOf(value); i >= 0; i = line.indexOf(value, i + 1)) {
      if (!/[a-z0-9]/.test(line[i - 1] ?? "") && !/[a-z0-9]/.test(line[i + value.length] ?? "")) return true;
    }
    return false;
  };
  const hits = options.filter(o => matches(o.label) || matches(o.value));
  if (hits.length) return hits.length === 1 ? hits[0]!.value : "";
  // A family name can narrow a size match, but never guess between installations.
  const family = line.match(/\b(?:qwen|smollm2)\b/g);
  if (family) {
    if (family.length !== 1) return "";
    options = options.filter(o => words(o.label).split(" ")[0] === family[0] || words(o.value).split(":")[0] === family[0]);
  }
  const sizes = line.match(/\b\d+(?:\.\d+)?b\b/g);
  if (sizes) {
    if (sizes.length !== 1) return "";
    const found = options.filter(o => words(o.label).match(/\b\d+(?:\.\d+)?b\b/g)?.includes(sizes[0]!));
    return found.length === 1 ? found[0]!.value : "";
  }
  if (family) return options.length === 1 ? options[0]!.value : "";
  if (/\blocal[- ]only\b|\blocal models?\b|\bonly (?:use )?models? on this (?:device|machine|computer)\b|仅.*本地|僅.*本機/.test(line)
      && options.some(o => o.value === "local-only")) return "local-only";
  return "";
}

export function environmentHint(text: string, profiles: readonly {id: string; label: string; kind: string}[]): string {
  const line = words(text);
  const host = /\b(?:computer access|host|original files)\b|计算机|電腦/.test(line);
  const isolated = /\b(?:sandbox|isolated|native)\b|沙盒|沙箱/.test(line);
  const negative = /\b(?:not|never|don't|disable|without|off|stop|remove|revoke)\b|不要|关闭|關閉/.test(line);
  const native = profiles.find(p => p.kind === "native")?.id ?? "";
  if ((host && isolated) || /\b(?:or|except|unless|instead of)\b/.test(line)) return "";
  if (negative) return host && /(?:turn off|disable|revoke|remove|access off|关闭|關閉)/.test(line) ? native : "";
  const selected = optionHint(text,profiles.map(p => ({ value:p.id, label:p.label })));
  if (selected) return selected;
  if (isolated) return native;
  return host ? profiles.find(p => p.kind === "host")?.id ?? "" : "";
}
