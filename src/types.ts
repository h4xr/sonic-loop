export type VideoAgentProvider =
  | "auto"
  | "copilot"
  | "agy"
  | "claude"
  | "heuristic";

export interface BoundingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FocusRegionPreset =
  | "full"
  | "main"
  | "drawer"
  | "modal"
  | "top_band"
  | "center"
  | "sidebar";

export interface StudioTitleCard {
  eyebrow?: string;
  title: string;
  subtitle: string;
  pillars?: string[];
  durationMs?: number;
}

export interface StudioOutroCard {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  highlights?: string[];
  ctaLabel?: string;
  durationMs?: number;
}

export type ControlCategory =
  | "nav"
  | "tab"
  | "theme"
  | "detail"
  | "action"
  | "input"
  | "auth";

export type ScreenKind =
  | "dashboard"
  | "workspace"
  | "list_detail"
  | "analytics"
  | "settings"
  | "auth"
  | "landing"
  | "modal";

export interface DiscoveredControl {
  ref: string;
  role: string;
  label: string;
  selector: string;
  href: string;
  inputType: string;
  isSafeToExplore: boolean;
  category?: ControlCategory;
  fieldLabel?: string;
  placeholder?: string;
  nameAttr?: string;
  inMainContent?: boolean;
}

export interface ScreenTransition {
  fromScreenId: string;
  actionType: "click" | "goto";
  label: string;
  selector: string;
  targetUrl?: string;
}

export interface DiscoveredScreen {
  id: string;
  url: string;
  pathname: string;
  title: string;
  heroHeading: string;
  headings: string[];
  summary: string;
  keyElements: string[];
  controls: DiscoveredControl[];
  demoInputSelector?: string;
  demoInputPlaceholder?: string;
  demoInputLabel?: string;
  sampleSearchTerm?: string;
  screenshotPath: string;
  reachedVia?: ScreenTransition;
  navigationPath?: ScreenTransition[];
  scrollHeight: number;
  scrollableHeight?: number;
  viewportHeight: number;
  screenKind?: ScreenKind;
  hasInspectorDrawer?: boolean;
  isEmptyState?: boolean;
  visualRichnessScore?: number;
  metrics?: string[];
  themeToggleSelector?: string;
  themeToggleLabel?: string;
  highlightTargetSelector?: string;
  highlightTargetLabel?: string;
  interactiveActionSelector?: string;
  interactiveActionLabel?: string;
  isAuthGate?: boolean;
}

export interface SourceRepoContext {
  sourceDir: string;
  packageName?: string;
  description?: string;
  readmeExcerpt?: string;
  readmeHighlights?: string[];
  detectedStack: string[];
}

export interface ProductUnderstanding {
  productName: string;
  tagline: string;
  targetType: "web" | "macos_app";
  targetRef: string;
  sourceContext?: SourceRepoContext;
  screens: DiscoveredScreen[];
  inferredFeatures: string[];
  marketingBullets: string[];
  authBypassed?: boolean;
  authMethod?: "existing_session" | "interactive_login" | "local_sandbox_provision" | "none";
  authStorageStatePath?: string;
  entryScreenUrl?: string;
  generatedAt: string;
}

export type StoryboardAction =
  | "goto"
  | "click"
  | "hover"
  | "type"
  | "scroll"
  | "wait"
  | "highlight"
  | "press"
  | "close_overlay"
  | "macos_click"
  | "macos_keystroke";

export interface StoryboardChapterCard {
  badge?: string;
  title: string;
  subtitle?: string;
  durationMs?: number;
}

export interface StoryboardStep {
  id: string;
  action: StoryboardAction;
  url?: string;
  selector?: string;
  fallbackText?: string;
  text?: string;
  pressKey?: string;
  scrollY?: number;
  durationMs: number;
  captionTitle?: string;
  captionSubtitle?: string;
  sceneBadge?: string;
  sceneHeadline?: string;
  sceneTag?: string;
  narration?: string;
  zoom?: number;
  focusSelector?: string;
  focusText?: string;
  focusRegion?: FocusRegionPreset;
  focusRect?: BoundingRect;
  spotlight?: boolean;
  chapterCard?: StoryboardChapterCard;
  clearZoomAfter?: boolean;
  clearAfterType?: boolean;
}

export interface DemoStoryboard {
  productName: string;
  tagline: string;
  targetType: "web" | "macos_app";
  targetRef: string;
  authStorageStatePath?: string;
  viewport: { width: number; height: number };
  outputResolution?: { width: number; height: number };
  style: "framed" | "clean";
  showCursor: boolean;
  showCaptions: boolean;
  showStudioHeader?: boolean;
  introCard?: StudioTitleCard;
  outroCard?: StudioOutroCard;
  directedBy?: string;
  directorNotes?: string;
  steps: StoryboardStep[];
  createdAt: string;
}

export interface RecordedCameraKeyframe {
  stepId: string;
  startMs: number;
  endMs: number;
  zoom: number;
  focusRect?: BoundingRect;
  spotlightRect?: BoundingRect;
  sceneBadge?: string;
  sceneHeadline?: string;
  sceneTag?: string;
  chapterCard?: StoryboardChapterCard;
}

export interface StepExecutionTelemetry {
  stepId: string;
  action: StoryboardAction;
  succeeded: boolean;
  detail?: string;
  startMs: number;
  endMs: number;
  resolvedBox?: BoundingRect;
}

export interface WebsiteVideoBundle {
  name: string;
  outputDir: string;
  rawVideoPath: string;
  mp4Path: string;
  webmPath: string;
  gifPath: string;
  posterPath: string;
  embedHtmlPath: string;
  storyboardPath: string;
  briefPath: string;
  scriptPath?: string;
  auditFilmstripPath?: string;
  directedBy?: string;
  durationSec: number;
  width: number;
  height: number;
  screensDiscovered: number;
}
