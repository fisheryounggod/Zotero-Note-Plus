export const ADDON_CONFIG = {
  addonName: typeof __ADDON_NAME__ !== "undefined" ? __ADDON_NAME__ : "Notes-Plus（笔记加强）",
  addonID: typeof __ADDON_ID__ !== "undefined" ? __ADDON_ID__ : "notes-plus@fisher.zotero",
  addonRef: typeof __ADDON_REF__ !== "undefined" ? __ADDON_REF__ : "notesplus",
  addonInstance: typeof __ADDON_INSTANCE__ !== "undefined" ? __ADDON_INSTANCE__ : "NotesPlus",
  prefsPrefix: typeof __PREFS_PREFIX__ !== "undefined" ? __PREFS_PREFIX__ : "extensions.zotero.notesplus",
  version: typeof __ADDON_VERSION__ !== "undefined" ? __ADDON_VERSION__ : "1.0.0",
} as const;

export type MarginDisplayMode = "left" | "both" | "right" | "off";

export const MARGIN_DISPLAY_MODES: readonly MarginDisplayMode[] = [
  "both",
  "right",
  "left",
  "off",
];

export const MARGIN_MODE_LABELS: Record<MarginDisplayMode, string> = {
  both: "双侧边注",
  right: "右侧边注",
  left: "左侧边注",
  off: "关闭边注",
};

export type AnnotationKind =
  | "highlight"
  | "underline"
  | "note"
  | "text"
  | "image"
  | "ink";

export const ALL_ANNOTATION_TYPES: readonly AnnotationKind[] = [
  "highlight",
  "underline",
  "note",
  "text",
  "image",
  "ink",
];

export const ANNOTATION_TYPE_LABELS: Record<AnnotationKind | "zotero-note" | "log", string> = {
  highlight: "高亮",
  underline: "下划线",
  note: "便签",
  text: "文本",
  image: "区域截图",
  ink: "墨迹/直线",
  "zotero-note": "条目笔记",
  log: "日志",
};

export interface ColorMeta {
  hex: string;
  id: string;
  label: string;
}

export const ZOTERO_COLORS: readonly ColorMeta[] = [
  { hex: "#ffd400", id: "yellow", label: "黄色" },
  { hex: "#ff6666", id: "red", label: "红色" },
  { hex: "#5fb236", id: "green", label: "绿色" },
  { hex: "#2ea8e5", id: "blue", label: "蓝色" },
  { hex: "#a28ae5", id: "purple", label: "紫色" },
  { hex: "#e56eee", id: "magenta", label: "品红" },
  { hex: "#f19837", id: "orange", label: "橙色" },
  { hex: "#aaaaaa", id: "gray", label: "灰色" },
];

export function normalizeHexColor(color?: string | null): string {
  if (!color || typeof color !== "string") return "#ffd400";
  const trimmed = color.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  const byId = ZOTERO_COLORS.find((c) => c.id === trimmed);
  return byId ? byId.hex : "#ffd400";
}

export function getColorLabel(hex?: string | null): string {
  const normalized = normalizeHexColor(hex);
  const found = ZOTERO_COLORS.find((c) => c.hex === normalized);
  return found ? found.label : normalized;
}

export interface FontOption {
  id: string;
  label: string;
  stack: string;
}

export const SUMMARY_FONTS: readonly FontOption[] = [
  {
    id: "system",
    label: "系统默认",
    stack: 'system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
  },
  {
    id: "songti",
    label: "宋体 / Serif",
    stack: '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif',
  },
  {
    id: "kaiti",
    label: "楷体",
    stack: '"Kaiti SC", "STKaiti", "KaiTi", serif',
  },
  {
    id: "fangsong",
    label: "仿宋",
    stack: '"STFangsong", "FangSong", serif',
  },
  {
    id: "heiti",
    label: "黑体 / Sans",
    stack: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    id: "mono",
    label: "等宽 / Mono",
    stack: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
];

export function resolveFontStack(fontId?: string): string {
  const found = SUMMARY_FONTS.find((f) => f.id === fontId);
  return found ? found.stack : SUMMARY_FONTS[0].stack;
}

export const DEFAULT_PREFS = {
  marginMode: "both" as MarginDisplayMode,
  marginLeftPercent: 20,
  marginRightPercent: 20,
  marginFontSize: 13,
  marginShowEmptyCards: true,
  marginTypes: {
    highlight: true,
    underline: true,
    note: true,
    text: true,
    image: true,
    ink: true,
  } as Record<AnnotationKind, boolean>,
  autoDisableNoteImageText: true,
  hideSidebarInk: true,
  straightInkDefault: false,
  inkMarkerDefault: false,
  inkMarkerOpacity: 35,
  inkMarkerColor: "#ffd400",
  inkMarkerSize: 9,
  straightInkColor: "#5fb236",
  straightInkSize: 2,
  circleInkColor: "#000000",
  circleInkSize: 2,
  normalInkColor: "",
  normalInkSize: 2,
  markdownPreview: true,
  toolTags: {} as Record<string, string[]>,
  summaryFontFamily: "system",
  summaryFontSize: 14,
  summaryPageSize: 50,
  summaryIncludeNotes: true,
  summaryFiltersCollapsed: false,
  summaryPinnedKeys: [] as string[],
};
