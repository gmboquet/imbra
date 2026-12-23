const MAKES = "draw|sketch|paint|illustrate|render|generate|create|make|produce|design|imagine|visuali[sz]e";

const DRAWS = "draw|sketch|paint|illustrate";

const PICTURE =
  "pictures?|images?|photos?|photographs?|illustrations?|drawings?|paintings?|artwork|posters?|logos?|portraits?|wallpapers?|comics?|cartoons?|diagrams?|renders?";

const ELSEWHERE = "about|regarding|from|using|with|within|in|on|for|against|between|per";

const ALREADY = "this|that|these|those|attached|uploaded|above|my|our|his|her|their|its|each|every";

const IDIOMS =
  /\b(?:draw|drawing)\s+(?:a\s+|the\s+|your\s+|my\s+)?(?:conclusions?|comparisons?|distinctions?|parallels?|attention|breath|blood|water|inspiration|on|upon|from|down|up)\b|\billustrat(?:e|ing)\s+(?:the\s+point|why|how|that|what)\b|\bpaint(?:s|ing)?\s+a\s+picture\s+of\s+(?:what|how|why|the\s+situation)\b/i;

const HOW_TO = /^\s*(?:how\s+(?:do|can|could|would|should|might)\s+(?:i|we|you|one)\b|how\s+to\b|what(?:'s| is)\s+the\s+best\s+way\b)/i;

const CAPABILITY = new RegExp(
  `^\\s*(?:can|could|are|is|do|does|will|would)\\b(?:(?!\\b(?:a|an|one|two|three|some|another|the)\\b).)*\\b(?:${PICTURE})\\b[^?]*\\?\\s*$`,
  "i",
);

const AFTER = "of|for|showing|depicting|with|that|which|where|when|in|at|on|from|and|to|based|so";

const MADE_PICTURE = new RegExp(
  `\\b(?:${MAKES})\\b` +

    `(?:\\s+(?!(?:${ELSEWHERE})\\b)(?!(?:${ALREADY})\\b)[\\w-]+){0,3}` +
    `\\s+(?:${PICTURE})\\b` +
    `(?=\\s*(?:$|[.,;:!?)]|\\b(?:${AFTER})\\b))`,
  "i",
);

const DRAWN = new RegExp(
  `(?:^\\s*(?:please\\s+|now\\s+|first\\s+|then\\s+|ok(?:ay)?,?\\s+)*(?:${DRAWS})\\b` +
    `|\\b(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?(?:${DRAWS})\\b` +
    `|\\bplease\\s+(?:${DRAWS})\\b)`,
  "i",
);

const EXISTING = new RegExp(`\\b(?:${ALREADY})\\s+(?:[\\w-]+\\s+){0,2}(?:${PICTURE})\\b`, "i");

const CHINESE_MAKE = /(画|绘制|绘一|生成|制作|做)(?:一[张幅副个])?[^。；！？!?]{0,8}?(图片|图像|照片|插图|插画|海报|画像|图)/;
const CHINESE_EXISTING = /(这|那|该|此|上面的|附件中?的|我的)[^。；！？!?]{0,4}(图片|图像|照片|插图|图)/;

export function asksForPicture(objective: string): boolean {
  const said = objective.trim();
  if (said === "") return false;

  if (/\b(?:do\s+not|don't|dont|never|without|stop)\s+(?:\w+\s+){0,2}(?:draw(?:ing)?|sketch(?:ing)?|paint(?:ing)?|generat(?:e|ing)|creat(?:e|ing)|mak(?:e|ing)|render(?:ing)?)\b/i.test(said) || /(?:不要|别|无需|不需要)(?:再)?(?:画|绘制|生成|制作)/.test(said)) return false;
  if (HOW_TO.test(said) || CAPABILITY.test(said)) return false;
  if (EXISTING.test(said) || CHINESE_EXISTING.test(said)) return false;
  if (IDIOMS.test(said)) return false;
  return MADE_PICTURE.test(said) || DRAWN.test(said) || CHINESE_MAKE.test(said);
}

const PICTURE_NOUNS = /\b(?:charts?|graphs?|plots?|figures?|fig\.|diagrams?|maps?|images?|pictures?|photos?|photographs?|screenshots?|drawings?|sketch(?:es)?|slides?|scans?|legend|axis|axes)\b/i;
const CHINESE_PICTURE = /(图表|图片|图像|照片|地图|截图|示意图|曲线图|柱状图|饼图|折线图|剖面图|图例|坐标轴|幻灯片|插图|图中|图上|圖表|圖片|圖像|地圖|截圖|示意圖|圖例|圖中|圖上)/;

export function asksAboutPicture(question: string): boolean {
  return PICTURE_NOUNS.test(question) || CHINESE_PICTURE.test(question);
}
