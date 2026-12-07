import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchBrowser } from "./browser.js";
import {
  analyzeLocalSourceDir,
  detectAuthGate,
  dismissOpenOverlays,
  getSavedProductSessionPath,
  isLocalOrigin,
  isSafeActionLabel,
  performInteractiveLogin,
  tryAutoProvisionLocalSandbox,
  trySeedEmptyLocalWorkspace,
  waitForPageAsyncData,
} from "./explorer.js";
import { renderDirectorScriptMarkdown, saveStoryboard } from "./storyboard.js";
import type {
  BoundingRect,
  DemoStoryboard,
  DiscoveredScreen,
  FocusRegionPreset,
  ProductUnderstanding,
  SourceRepoContext,
  StoryboardAction,
  StoryboardStep,
  StudioOutroCard,
  StudioTitleCard,
} from "./types.js";
import {
  recordWebStoryboard,
  type RecordWebStoryboardResult,
} from "./web-recorder.js";

export interface StudioControlItem {
  ref: string;
  role: string;
  label: string;
  selector: string;
  placeholder?: string;
  category: string;
  rect: BoundingRect;
  safe: boolean;
}

export interface StudioLandmarkItem {
  kind: string;
  title: string;
  selector?: string;
  rect: BoundingRect;
  excerpt: string;
}

export interface StudioInspectionSnapshot {
  stepIndex: number;
  url: string;
  title: string;
  heroHeading: string;
  overlayState: "none" | "drawer" | "modal";
  overlayRect?: BoundingRect;
  screenshotPath: string;
  headings: string[];
  metrics: string[];
  landmarks: StudioLandmarkItem[];
  controls: StudioControlItem[];
  scroll: {
    containerKind: "drawer" | "main" | "window";
    scrollTop: number;
    maxScrollTop: number;
    canScrollDown: boolean;
  };
}

export interface RawModelDirectorPlan {
  productName?: string;
  tagline?: string;
  directorNotes?: string;
  introCard?: StudioTitleCard;
  outroCard?: StudioOutroCard;
  steps: Array<{
    id?: string;
    action: StoryboardAction;
    url?: string;
    selector?: string;
    fallbackText?: string;
    text?: string;
    pressKey?: string;
    scrollY?: number;
    durationMs?: number;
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
    chapterCard?: {
      badge?: string;
      title: string;
      subtitle?: string;
      durationMs?: number;
    };
    clearZoomAfter?: boolean;
    clearAfterType?: boolean;
  }>;
}

export interface StartStudioSessionOptions {
  url: string;
  outputDir: string;
  sourceDir?: string;
  productNameHint?: string;
  viewport?: { width: number; height: number };
  style?: "framed" | "clean";
  showCursor?: boolean;
  showCaptions?: boolean;
  channel?: string;
  overrideHome?: string;
  storageStatePath?: string;
  interactiveLogin?: boolean;
  autoProvisionLocal?: boolean;
  directedByLabel?: string;
  onStatus?: (msg: string) => void;
}

export interface ActiveStudioSession {
  baseUrl: string;
  token: string;
  studioCliPath: string;
  workDir: string;
  entryUrl: string;
  authBypassed: boolean;
  authMethod: ProductUnderstanding["authMethod"];
  authStorageStatePath?: string;
  sourceContext?: SourceRepoContext;
  getVisitedUnderstanding: (productNameOverride?: string, taglineOverride?: string) => ProductUnderstanding;
  getLastRecordingResult: () => {
    storyboard: DemoStoryboard;
    recording: RecordWebStoryboardResult;
    storyboardPath: string;
    scriptPath: string;
  } | null;
  normalizeAndRecordPlan: (rawPlan: RawModelDirectorPlan | DemoStoryboard, directedBy?: string) => Promise<{
    storyboard: DemoStoryboard;
    recording: RecordWebStoryboardResult;
    storyboardPath: string;
    scriptPath: string;
  }>;
  inspectCurrentPage: () => Promise<StudioInspectionSnapshot>;
  close: () => Promise<void>;
}

function formatSnapshotAsAgentMarkdown(snap: StudioInspectionSnapshot): string {
  const lines: string[] = [
    `## Live UI Snapshot #${snap.stepIndex}`,
    `- **URL**: ${snap.url}`,
    `- **Hero Heading**: ${snap.heroHeading} (Title: ${snap.title})`,
    `- **Active Overlay**: ${snap.overlayState}${
      snap.overlayRect
        ? ` (rect: x=${Math.round(snap.overlayRect.x)}, y=${Math.round(snap.overlayRect.y)}, w=${Math.round(snap.overlayRect.width)}, h=${Math.round(snap.overlayRect.height)})`
        : ""
    }`,
    `- **Screenshot**: ${snap.screenshotPath}`,
    `- **Scroll State**: ${snap.scroll.containerKind} scrollTop=${Math.round(snap.scroll.scrollTop)} / max=${Math.round(snap.scroll.maxScrollTop)} (canScrollDown=${snap.scroll.canScrollDown})`,
  ];

  if (snap.metrics.length > 0) {
    lines.push(`- **Visible Metrics / Badges**: ${snap.metrics.join("  |  ")}`);
  }
  if (snap.headings.length > 0) {
    lines.push(`- **Visible Headings**: ${snap.headings.join("  ·  ")}`);
  }

  if (snap.landmarks.length > 0) {
    lines.push("", "### Key Visual Sections & Bounding Boxes (for Optical Camera Zoom)");
    for (const lm of snap.landmarks) {
      const r = lm.rect;
      lines.push(
        `- [${lm.kind}] **"${lm.title}"** — rect={x:${Math.round(r.x)}, y:${Math.round(r.y)}, width:${Math.round(r.width)}, height:${Math.round(r.height)}}${lm.selector ? ` selector=\`${lm.selector}\`` : ""}\n  Excerpt: ${lm.excerpt}`
      );
    }
  }

  if (snap.controls.length > 0) {
    lines.push("", "### Interactive Controls (safe to use in `./studio click` / `./studio type` & storyboard steps)");
    for (const c of snap.controls.filter((ctrl) => ctrl.safe)) {
      const r = c.rect;
      lines.push(
        `- **${c.ref}** [${c.category}/${c.role}] "${c.label}"${c.placeholder ? ` (placeholder="${c.placeholder}")` : ""} — selector=\`${c.selector}\` (x:${Math.round(r.x)}, y:${Math.round(r.y)}, w:${Math.round(r.width)}, h:${Math.round(r.height)})`
      );
    }
  }

  return lines.join("\n");
}

function buildStudioHelperScript(baseUrl: string, token: string): string {
  return `#!/usr/bin/env node
/**
 * Interactive Product Video Studio CLI for AI Model Directors (copilot / agy / claude).
 * Commands:
 *   ./studio context
 *   ./studio inspect
 *   ./studio click "<ref-or-selector-or-text>"
 *   ./studio type "<ref-or-selector>" "<text>"
 *   ./studio scroll <scrollY>
 *   ./studio press <key>
 *   ./studio close-overlay
 *   ./studio goto <url>
 *   ./studio record <director-plan.json>
 */
const fs = require("node:fs");
const path = require("node:path");

const BASE = ${JSON.stringify(baseUrl)};
const TOKEN = ${JSON.stringify(token)};

async function call(endpoint, body = {}) {
  const res = await fetch(BASE + endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Studio-Token": TOKEN,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    console.error("Studio error:", data.error || res.statusText);
    process.exit(1);
  }
  return data;
}

(async () => {
  const rawArgs = process.argv.slice(2);
  const wantJson = rawArgs.includes("--json");
  const args = rawArgs.filter((a) => a !== "--json");
  const [cmd, arg1, arg2] = args;

  const emit = (out) => {
    if (wantJson) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(out.markdown || JSON.stringify(out, null, 2));
    }
  };

  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(\`Studio Director Commands:
  ./studio context                        Show product & repo README context + plan schema
  ./studio inspect                        Capture screenshot & list visible sections, metrics, and controls
  ./studio click "<ref|selector|text>"    Click a control (e.g. c3, button:has-text("Verified"), or row)
  ./studio type "<ref|selector>" "<text>" Type text into an input field
  ./studio scroll <targetY>               Scroll active drawer or main page to Y offset (e.g. 420, 0)
  ./studio press <key>                    Press keyboard key (e.g. Escape, Enter)
  ./studio close-overlay                  Close any open modal or slide-over drawer
  ./studio goto "<url>"                   Navigate back to entry URL or specific route
  ./studio record <director-plan.json>    Validate plan, record 2x Retina 1080p video & output audit report\`);
    process.exit(0);
  }

  if (cmd === "context") {
    emit(await call("/context"));
  } else if (cmd === "inspect") {
    emit(await call("/inspect"));
  } else if (cmd === "click") {
    if (!arg1) throw new Error("Usage: ./studio click <ref|selector|text>");
    emit(await call("/click", { target: arg1 }));
  } else if (cmd === "type") {
    if (!arg1) throw new Error("Usage: ./studio type <ref|selector> <text>");
    emit(await call("/type", { target: arg1, text: arg2 ?? "" }));
  } else if (cmd === "scroll") {
    emit(await call("/scroll", { scrollY: Number(arg1 || 420) }));
  } else if (cmd === "press") {
    emit(await call("/press", { key: arg1 || "Escape" }));
  } else if (cmd === "close-overlay") {
    emit(await call("/close-overlay"));
  } else if (cmd === "goto") {
    emit(await call("/goto", { url: arg1 || "" }));
  } else if (cmd === "record") {
    if (!arg1) throw new Error("Usage: ./studio record <director-plan.json>");
    const planPath = path.resolve(arg1);
    const raw = JSON.parse(fs.readFileSync(planPath, "utf8"));
    emit(await call("/record", { plan: raw, planPath }));
  } else {
    console.error("Unknown studio command:", cmd);
    process.exit(1);
  }
})().catch((err) => {
  console.error("Studio CLI failed:", err && err.message ? err.message : String(err));
  process.exit(1);
});
`;
}

export function normalizeModelPlanToStoryboard(
  rawPlan: RawModelDirectorPlan | DemoStoryboard,
  defaults: {
    productName: string;
    tagline: string;
    targetUrl: string;
    authStorageStatePath?: string;
    viewport: { width: number; height: number };
    style: "framed" | "clean";
    showCursor: boolean;
    showCaptions: boolean;
    directedBy: string;
  }
): DemoStoryboard {
  const productName = (rawPlan.productName || defaults.productName || "Product").trim();
  const tagline = (rawPlan.tagline || defaults.tagline || productName).trim();
  const rawSteps = Array.isArray(rawPlan.steps) ? rawPlan.steps : [];
  if (rawSteps.length === 0) {
    throw new Error("Director plan must contain at least 1 step in `steps`.");
  }

  const normalizedSteps: StoryboardStep[] = rawSteps.map((s, idx) => {
    const id = s.id || `step-${String(idx + 1).padStart(2, "0")}`;
    const validActions: StoryboardAction[] = [
      "goto",
      "click",
      "hover",
      "type",
      "scroll",
      "wait",
      "highlight",
      "press",
      "close_overlay",
    ];
    const action: StoryboardAction = validActions.includes(s.action) ? s.action : "wait";

    // Block any unsafe destructive selector/text automatically
    if (
      (action === "click" || action === "type") &&
      !isSafeActionLabel(`${s.fallbackText || ""} ${s.selector || ""}`, s.url || "")
    ) {
      throw new Error(
        `Blocked unsafe destructive action in step ${id}: ${s.fallbackText || s.selector}`
      );
    }

    const minDur = action === "type" ? 1200 : action === "scroll" ? 1300 : 900;
    const durationMs = Math.max(minDur, Math.min(8000, Number(s.durationMs || 1800)));

    return {
      id,
      action,
      url: action === "goto" ? s.url || defaults.targetUrl : s.url,
      selector: s.selector,
      fallbackText: s.fallbackText,
      text: s.text,
      pressKey: s.pressKey,
      scrollY: s.scrollY,
      durationMs,
      sceneBadge: s.sceneBadge,
      sceneHeadline: s.sceneHeadline,
      sceneTag: s.sceneTag,
      narration: s.narration,
      zoom: s.zoom !== undefined ? Math.max(1.0, Math.min(1.88, Number(s.zoom))) : undefined,
      focusSelector: s.focusSelector,
      focusText: s.focusText,
      focusRegion: s.focusRegion,
      focusRect: s.focusRect,
      spotlight: s.spotlight,
      chapterCard: s.chapterCard,
      clearZoomAfter: s.clearZoomAfter,
      clearAfterType: s.clearAfterType,
    };
  });

  // Guarantee step 1 opens the target entry URL so recording always starts deterministically
  if (normalizedSteps[0].action !== "goto") {
    normalizedSteps.unshift({
      id: "step-00-open",
      action: "goto",
      url: defaults.targetUrl,
      durationMs: 2000,
      zoom: 1.0,
      focusRegion: "full",
      sceneBadge: normalizedSteps[0].sceneBadge || "01 · OVERVIEW",
      sceneHeadline:
        normalizedSteps[0].sceneHeadline || `${productName} — ${tagline}`,
      sceneTag: normalizedSteps[0].sceneTag,
    });
  } else if (!normalizedSteps[0].url) {
    normalizedSteps[0].url = defaults.targetUrl;
  }

  const style = defaults.style;
  return {
    productName,
    tagline,
    targetType: "web",
    targetRef: defaults.targetUrl,
    authStorageStatePath: defaults.authStorageStatePath,
    viewport: defaults.viewport,
    outputResolution:
      style === "framed" ? { width: 1920, height: 1080 } : { width: 1920, height: 1200 },
    style,
    showCursor: defaults.showCursor,
    showCaptions: defaults.showCaptions,
    showStudioHeader: style === "framed",
    introCard:
      rawPlan.introCard ??
      (style === "framed"
        ? {
            eyebrow: "PRODUCT TOUR",
            title: productName,
            subtitle: tagline,
            pillars: [],
            durationMs: 2400,
          }
        : undefined),
    outroCard: undefined,
    directedBy: defaults.directedBy,
    directorNotes: "directorNotes" in rawPlan ? rawPlan.directorNotes : undefined,
    steps: normalizedSteps,
    createdAt: new Date().toISOString(),
  };
}

export async function startInteractiveStudioSession(
  options: StartStudioSessionOptions
): Promise<ActiveStudioSession> {
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const channel = options.channel ?? "chrome";
  const onStatus = options.onStatus || (() => {});

  const normalizedUrl = /^https?:\/\//i.test(options.url)
    ? options.url
    : `http://${options.url}`;
  const origin = new URL(normalizedUrl).origin;
  const sourceContext = options.sourceDir
    ? analyzeLocalSourceDir(options.sourceDir)
    : undefined;

  const studioDir = path.join(options.outputDir, ".studio");
  const studioFramesDir = path.join(options.outputDir, "screens");
  fs.mkdirSync(studioDir, { recursive: true });
  fs.mkdirSync(studioFramesDir, { recursive: true });

  const savedSessionPath = getSavedProductSessionPath(normalizedUrl, options.overrideHome);
  const demoAuthStatePath = path.join(options.outputDir, "auth-state.json");
  let activeStorageStatePath =
    options.storageStatePath && fs.existsSync(options.storageStatePath)
      ? options.storageStatePath
      : fs.existsSync(savedSessionPath)
        ? savedSessionPath
        : undefined;

  let authBypassed = false;
  let authMethod: ProductUnderstanding["authMethod"] = activeStorageStatePath
    ? "existing_session"
    : "none";

  if (options.interactiveLogin) {
    const ok = await performInteractiveLogin(
      normalizedUrl,
      channel,
      viewport,
      savedSessionPath,
      onStatus
    );
    if (ok) {
      activeStorageStatePath = savedSessionPath;
      authBypassed = true;
      authMethod = "interactive_login";
    }
  }

  const browser: Browser = await launchBrowser({ headless: true, channel });
  const context: BrowserContext = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    ...(activeStorageStatePath ? { storageState: activeStorageStatePath } : {}),
  });
  const page: Page = await context.newPage();
  page.setDefaultTimeout(12_000);

  await page.goto(normalizedUrl, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 3_500 }).catch(() => {});
  await waitForPageAsyncData(page, 6_000);
  await page.waitForTimeout(350);

  // Automatically clear localhost auth gates & empty-workspace seeding before handing session to the Model
  const initialGate = await detectAuthGate(page);
  if (initialGate.isAuthGate && (options.autoProvisionLocal ?? isLocalOrigin(normalizedUrl))) {
    onStatus("Clearing local auth gate for Studio Director session...");
    const escaped = await tryAutoProvisionLocalSandbox(
      page,
      options.productNameHint || sourceContext?.packageName || "Product"
    );
    if (escaped) {
      authBypassed = true;
      authMethod = "local_sandbox_provision";
      await context.storageState({ path: demoAuthStatePath });
      fs.chmodSync(demoAuthStatePath, 0o600);
      fs.copyFileSync(demoAuthStatePath, savedSessionPath);
      fs.chmodSync(savedSessionPath, 0o600);
      activeStorageStatePath = demoAuthStatePath;
    }
  } else if (activeStorageStatePath && !initialGate.isAuthGate) {
    await context.storageState({ path: demoAuthStatePath }).catch(() => {});
    if (fs.existsSync(demoAuthStatePath)) {
      fs.chmodSync(demoAuthStatePath, 0o600);
      activeStorageStatePath = demoAuthStatePath;
    }
  }

  if (isLocalOrigin(normalizedUrl) && (options.autoProvisionLocal ?? true)) {
    const seeded = await trySeedEmptyLocalWorkspace(page, onStatus);
    if (seeded) {
      await page.goto(normalizedUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
      await waitForPageAsyncData(page, 6_000);
      await context.storageState({ path: demoAuthStatePath }).catch(() => {});
      if (fs.existsSync(demoAuthStatePath)) {
        fs.chmodSync(demoAuthStatePath, 0o600);
        fs.copyFileSync(demoAuthStatePath, savedSessionPath);
        fs.chmodSync(savedSessionPath, 0o600);
        activeStorageStatePath = demoAuthStatePath;
      }
    }
  }

  const entryUrl = page.url();
  let inspectCounter = 0;
  let lastControls: StudioControlItem[] = [];
  const visitedScreens = new Map<string, DiscoveredScreen>();
  let lastRecordingResult: {
    storyboard: DemoStoryboard;
    recording: RecordWebStoryboardResult;
    storyboardPath: string;
    scriptPath: string;
  } | null = null;

  const inspectCurrentPage = async (): Promise<StudioInspectionSnapshot> => {
    await waitForPageAsyncData(page, 6_500);
    const stepIdx = ++inspectCounter;
    const screenshotPath = path.join(
      studioFramesDir,
      `studio-${String(stepIdx).padStart(2, "0")}.png`
    );
    await page.screenshot({ path: screenshotPath });

    const dom = (await page.evaluate(
      `((allowedOrigin) => {
        function isVisible(el) {
          const st = window.getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 4 && r.height > 4;
        }

        function buildSelector(el) {
          const tag = el.tagName.toLowerCase();
          const id = el.getAttribute("id");
          if (id && /^[a-zA-Z][\\w-]*$/.test(id)) return "#" + id;
          const testId = el.getAttribute("data-testid") || el.getAttribute("data-test");
          if (testId) return '[data-testid="' + testId + '"]';
          const aria = el.getAttribute("aria-label");
          if (aria && aria.length < 64) return tag + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
          if (tag === "input" || tag === "textarea") {
            const name = el.getAttribute("name");
            if (name) return tag + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
            const ph = el.getAttribute("placeholder");
            if (ph && ph.length < 64) return tag + '[placeholder="' + ph.replace(/"/g, '\\\\"') + '"]';
            return tag;
          }
          if (tag === "tr") {
            const tbody = el.closest("tbody");
            if (tbody) {
              const rows = Array.from(tbody.querySelectorAll(":scope > tr"));
              const rIdx = rows.indexOf(el) + 1;
              if (rIdx > 0) return "main tbody tr:nth-of-type(" + rIdx + ")";
            }
          }
          const txt = (el.innerText || "").replace(/\\s+/g, " ").trim();
          if (txt && txt.length > 0 && txt.length < 52) {
            if (el.getAttribute("role") === "tab") {
              return '[role="tab"]:has-text("' + txt.replace(/"/g, '\\\\"') + '")';
            }
            if (el.closest('[role="dialog"], [aria-modal="true"]')) {
              return '[role="dialog"] ' + tag + ':has-text("' + txt.replace(/"/g, '\\\\"') + '")';
            }
            if (el.closest("aside")) return 'aside ' + tag + ':has-text("' + txt.replace(/"/g, '\\\\"') + '")';
            if (el.closest("nav")) return 'nav ' + tag + ':has-text("' + txt.replace(/"/g, '\\\\"') + '")';
            if (el.closest("main")) return 'main ' + tag + ':has-text("' + txt.replace(/"/g, '\\\\"') + '")';
            return tag + ':has-text("' + txt.replace(/"/g, '\\\\"') + '")';
          }
          return tag;
        }

        const activeDialog = Array.from(
          document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0 > div')
        ).find((el) => {
          if (!isVisible(el)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 300 && r.width <= 1280 && r.height >= 160;
        });

        let overlayState = "none";
        let overlayRect = undefined;
        if (activeDialog) {
          const dr = activeDialog.getBoundingClientRect();
          overlayRect = { x: dr.x, y: dr.y, width: dr.width, height: dr.height };
          const isDrawer =
            dr.height >= window.innerHeight * 0.80 &&
            (dr.right >= window.innerWidth - 24 || dr.left <= 24) &&
            dr.width <= window.innerWidth * 0.82;
          overlayState = isDrawer ? "drawer" : "modal";
        }

        const root = activeDialog || document.querySelector("main, [role='main']") || document.body;
        const headings = Array.from(root.querySelectorAll("h1, h2, h3, h4"))
          .filter(isVisible)
          .map((h) => (h.textContent || "").replace(/\\s+/g, " ").trim())
          .filter((t) => t.length > 1 && t.length < 110)
          .slice(0, 14);
        const heroHeading = headings[0] || document.title;

        // Extract visible metric cards & key counts
        const metrics = [];
        for (const el of Array.from(root.querySelectorAll("div, section, article, li")).filter(isVisible)) {
          const r = el.getBoundingClientRect();
          if (r.width < 80 || r.width > 420 || r.height < 42 || r.height > 170) continue;
          const txt = (el.innerText || "").replace(/\\s+/g, " ").trim();
          if (txt.length >= 4 && txt.length <= 68 && /\\d/.test(txt) && !metrics.includes(txt)) {
            metrics.push(txt);
            if (metrics.length >= 8) break;
          }
        }

        // Extract semantic landmarks with bounding boxes so the model can pick exact optical zoom frames
        const landmarks = [];
        const seenLandmarkTitles = new Set();
        if (activeDialog && overlayRect) {
          landmarks.push({
            kind: overlayState,
            title: heroHeading,
            selector: '[role="dialog"]',
            rect: overlayRect,
            excerpt: (activeDialog.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 220),
          });
        }
        const sectionCandidates = Array.from(
          root.querySelectorAll("section, article, table, [role='region'], div")
        ).filter((el) => {
          if (!isVisible(el)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 280 && r.height >= 72 && r.height <= 680 && r.bottom > 40 && r.top < window.innerHeight - 20;
        });
        for (const sec of sectionCandidates) {
          if (landmarks.length >= 9) break;
          const headingEl = sec.querySelector("h1, h2, h3, h4, th, strong");
          const title = ((headingEl ? headingEl.textContent : "") || "").replace(/\\s+/g, " ").trim().slice(0, 68);
          if (!title || title.length < 3 || seenLandmarkTitles.has(title)) continue;
          const excerpt = (sec.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 190);
          if (excerpt.length < 18) continue;
          seenLandmarkTitles.add(title);
          const r = sec.getBoundingClientRect();
          landmarks.push({
            kind: sec.tagName.toLowerCase() === "table" ? "table" : "section",
            title,
            selector: sec.id ? "#" + sec.id : undefined,
            rect: { x: r.x, y: r.y, width: r.width, height: r.height },
            excerpt,
          });
        }

        // Controls
        const query =
          '[role="tab"], [role="menuitem"], button, a[href], input[type="search"], input[type="text"], input[type="url"], input:not([type]), textarea, tbody tr';
        const rawEls = activeDialog
          ? [
              ...Array.from(activeDialog.querySelectorAll(query)),
              ...Array.from(document.querySelectorAll("aside a, aside button, nav a, nav button")),
            ]
          : Array.from(document.querySelectorAll("aside a, aside button, nav a, nav button, " + query));

        const controls = [];
        const seenSel = new Set();
        let cIdx = 1;
        for (const el of rawEls) {
          if (controls.length >= 48) break;
          if (!isVisible(el)) continue;
          if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
          const tag = el.tagName.toLowerCase();
          if (tag === "a" && el.href && el.href.startsWith("http")) {
            try {
              if (new URL(el.href).origin !== allowedOrigin) continue;
            } catch {
              continue;
            }
          }
          const r = el.getBoundingClientRect();
          if (r.width < 12 || r.height < 12) continue;
          const placeholder = el.getAttribute("placeholder") || "";
          const rawLabel = (
            el.innerText ||
            el.getAttribute("aria-label") ||
            placeholder ||
            el.getAttribute("name") ||
            ""
          )
            .replace(/\\s+/g, " ")
            .trim()
            .slice(0, 76);
          if (!rawLabel && tag !== "input" && tag !== "textarea") continue;

          const selector = buildSelector(el);
          const dedupeKey = selector + "::" + rawLabel;
          if (seenSel.has(dedupeKey)) continue;
          seenSel.add(dedupeKey);

          const category =
            tag === "input" || tag === "textarea"
              ? "input"
              : tag === "tr"
                ? "row"
                : el.getAttribute("role") === "tab"
                  ? "tab"
                  : el.closest("aside, nav")
                    ? "nav"
                    : "button";

          controls.push({
            ref: "c" + cIdx++,
            role: el.getAttribute("role") || tag,
            label: rawLabel || placeholder || tag,
            selector,
            placeholder: placeholder || undefined,
            category,
            rect: { x: r.x, y: r.y, width: r.width, height: r.height },
            href: tag === "a" ? el.href || "" : "",
          });
        }

        // Scrollable state
        const isScrollable = (el) => {
          if (!isVisible(el)) return false;
          const st = window.getComputedStyle(el);
          return (st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 50;
        };
        let scrollEl = null;
        let containerKind = "window";
        if (activeDialog) {
          if (isScrollable(activeDialog)) {
            scrollEl = activeDialog;
            containerKind = "drawer";
          } else {
            const inner = Array.from(activeDialog.querySelectorAll("div, section, article")).filter(isScrollable);
            if (inner.length > 0) {
              inner.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
              scrollEl = inner[0];
              containerKind = "drawer";
            }
          }
        }
        if (!scrollEl) {
          const mainScrolls = Array.from(document.querySelectorAll("main, main div, section")).filter(isScrollable);
          if (mainScrolls.length > 0) {
            mainScrolls.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
            scrollEl = mainScrolls[0];
            containerKind = "main";
          }
        }

        const scrollTop = scrollEl ? scrollEl.scrollTop : window.scrollY;
        const maxScrollTop = scrollEl
          ? Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
          : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);

        return {
          url: window.location.href,
          pathname: window.location.pathname,
          title: document.title,
          heroHeading,
          overlayState,
          overlayRect,
          headings,
          metrics,
          landmarks,
          controls,
          scroll: {
            containerKind,
            scrollTop,
            maxScrollTop,
            canScrollDown: maxScrollTop - scrollTop > 40,
          },
        };
      })(${JSON.stringify(origin)})`
    )) as {
      url: string;
      pathname: string;
      title: string;
      heroHeading: string;
      overlayState: "none" | "drawer" | "modal";
      overlayRect?: BoundingRect;
      headings: string[];
      metrics: string[];
      landmarks: StudioLandmarkItem[];
      controls: Array<Omit<StudioControlItem, "safe"> & { href?: string }>;
      scroll: StudioInspectionSnapshot["scroll"];
    };

    const enrichedControls: StudioControlItem[] = dom.controls.map((c) => ({
      ref: c.ref,
      role: c.role,
      label: c.label,
      selector: c.selector,
      placeholder: c.placeholder,
      category: c.category,
      rect: c.rect,
      safe: isSafeActionLabel(c.label, c.href || ""),
    }));
    lastControls = enrichedControls;

    // Record into visitedScreens so ProductUnderstanding & product-brief.md reflect the exploration
    const visitKey = `${dom.pathname}::${dom.overlayState}::${dom.heroHeading}`;
    if (!visitedScreens.has(visitKey)) {
      visitedScreens.set(visitKey, {
        id: `screen-${String(visitedScreens.size + 1).padStart(2, "0")}`,
        url: dom.url,
        pathname: dom.pathname,
        title: dom.title,
        heroHeading: dom.heroHeading,
        headings: dom.headings,
        summary: dom.landmarks[0]?.excerpt || dom.heroHeading,
        keyElements: dom.landmarks.map((l) => l.title).slice(0, 8),
        controls: enrichedControls.map((c) => ({
          ref: c.ref,
          role: c.role,
          label: c.label,
          selector: c.selector,
          href: "",
          inputType: c.category === "input" ? "text" : "",
          isSafeToExplore: c.safe,
        })),
        screenshotPath,
        scrollHeight: viewport.height + dom.scroll.maxScrollTop,
        scrollableHeight: viewport.height + dom.scroll.maxScrollTop,
        viewportHeight: viewport.height,
        hasInspectorDrawer: dom.overlayState === "drawer",
        metrics: dom.metrics,
      });
    }

    return {
      stepIndex: stepIdx,
      url: dom.url,
      title: dom.title,
      heroHeading: dom.heroHeading,
      overlayState: dom.overlayState,
      overlayRect: dom.overlayRect,
      screenshotPath,
      headings: dom.headings,
      metrics: dom.metrics,
      landmarks: dom.landmarks,
      controls: enrichedControls,
      scroll: dom.scroll,
    };
  };

  const resolveInteractiveTarget = async (target: string) => {
    const trimmed = target.trim();
    const byRef = lastControls.find((c) => c.ref.toLowerCase() === trimmed.toLowerCase());
    const selectorToTry = byRef ? byRef.selector : trimmed;
    const labelCheck = byRef ? byRef.label : trimmed;
    if (!isSafeActionLabel(labelCheck, "")) {
      throw new Error(`Refusing unsafe/destructive control: "${labelCheck}"`);
    }

    const directLoc = page.locator(selectorToTry).first();
    if (await directLoc.isVisible().catch(() => false)) {
      return { loc: directLoc, resolvedSelector: selectorToTry, label: byRef?.label || trimmed };
    }
    const byBtn = page.getByRole("button", { name: trimmed, exact: false }).first();
    if (await byBtn.isVisible().catch(() => false)) {
      return { loc: byBtn, resolvedSelector: `button:has-text("${trimmed}")`, label: trimmed };
    }
    const byTxt = page.getByText(trimmed, { exact: false }).first();
    if (await byTxt.isVisible().catch(() => false)) {
      return { loc: byTxt, resolvedSelector: trimmed, label: trimmed };
    }
    throw new Error(`Target not visible on current page: "${trimmed}"`);
  };

  let activeRecordPromise: Promise<unknown> | null = null;
  const normalizeAndRecordPlan = async (
    rawPlan: RawModelDirectorPlan | DemoStoryboard,
    directedBy = options.directedByLabel || "model-director"
  ) => {
    const run = async () => {
    const defaultName =
      options.productNameHint ||
      sourceContext?.packageName ||
      Array.from(visitedScreens.values())[0]?.title?.split(/[—|-]/)[0]?.trim() ||
      "Product";
    const defaultTagline =
      sourceContext?.description ||
      sourceContext?.readmeHighlights?.[0] ||
      Array.from(visitedScreens.values())[0]?.summary ||
      defaultName;

    const storyboard = normalizeModelPlanToStoryboard(rawPlan, {
      productName: defaultName,
      tagline: defaultTagline,
      targetUrl: entryUrl,
      authStorageStatePath: activeStorageStatePath,
      viewport,
      style: options.style ?? "framed",
      showCursor: options.showCursor ?? true,
      showCaptions: options.showCaptions ?? false,
      directedBy,
    });

    const storyboardPath = saveStoryboard(
      storyboard,
      path.join(options.outputDir, "storyboard.json")
    );
    const scriptPath = path.join(options.outputDir, "director-script.md");
    fs.writeFileSync(scriptPath, renderDirectorScriptMarkdown(storyboard), "utf8");

    onStatus(`Recording 2x Retina 1080p Studio Tour (${storyboard.steps.length} choreographed steps)...`);
    const recording = await recordWebStoryboard(storyboard, options.outputDir, channel);

      lastRecordingResult = {
        storyboard,
        recording,
        storyboardPath,
        scriptPath,
      };
      return lastRecordingResult;
    };
    const p = run();
    activeRecordPromise = p;
    try {
      return await p;
    } finally {
      if (activeRecordPromise === p) activeRecordPromise = null;
    }
  };

  const token = crypto.randomBytes(16).toString("hex");
  const server = http.createServer(async (req, res) => {
    if (req.headers["x-studio-token"] !== token) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized studio token" }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    await new Promise<void>((r) => req.on("end", r));
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};

    try {
      const route = req.url || "/";
      if (route === "/context") {
        const md = [
          `# Product Video Studio Context`,
          `- **Authenticated Entry URL**: ${entryUrl}`,
          `- **Product Name Hint**: ${options.productNameHint || sourceContext?.packageName || "(infer from UI & README)"}`,
          ...(sourceContext
            ? [
                `- **Source Repo**: ${sourceContext.sourceDir}`,
                `- **Detected Stack**: ${sourceContext.detectedStack.join(", ") || "web"}`,
                ...(sourceContext.description ? [`- **Repo Description**: ${sourceContext.description}`] : []),
                "",
                "## Source Repository README Excerpt",
                sourceContext.readmeExcerpt || "(none)",
              ]
            : []),
        ].join("\n");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, entryUrl, markdown: md }));
        return;
      }

      if (route === "/inspect") {
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: snap,
            markdown: formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/click") {
        const { loc, resolvedSelector } = await resolveInteractiveTarget(String(body.target || ""));
        await loc.scrollIntoViewIfNeeded().catch(() => {});
        await loc.click({ timeout: 4_000 });
        await page.waitForTimeout(250);
        await waitForPageAsyncData(page, 7_500);
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            resolvedSelector,
            snapshot: snap,
            markdown: `Clicked \`${resolvedSelector}\`.\n\n` + formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/type") {
        const { loc, resolvedSelector } = await resolveInteractiveTarget(String(body.target || ""));
        await loc.scrollIntoViewIfNeeded().catch(() => {});
        await loc.click({ timeout: 3_000 }).catch(() => {});
        await loc.fill(String(body.text ?? ""));
        await page.waitForTimeout(300);
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            resolvedSelector,
            snapshot: snap,
            markdown:
              `Typed "${body.text ?? ""}" into \`${resolvedSelector}\`.\n\n` +
              formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/scroll") {
        const targetY = Number(body.scrollY ?? 420);
        await page.evaluate((y) => {
          const isVisible = (el: Element) => {
            const st = window.getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 160 && r.height > 140;
          };
          const isScrollable = (el: Element) => {
            if (!isVisible(el)) return false;
            const st = window.getComputedStyle(el);
            return (st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 50;
          };
          const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0')).filter(isVisible);
          for (const d of dialogs) {
            if (isScrollable(d)) {
              d.scrollTop = y;
              return;
            }
            const inner = Array.from(d.querySelectorAll("div, section, article")).filter(isScrollable);
            if (inner.length > 0) {
              inner.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
              inner[0].scrollTop = y;
              return;
            }
          }
          const mainCands = Array.from(document.querySelectorAll("main, main div, section")).filter(isScrollable);
          if (mainCands.length > 0) {
            mainCands.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
            mainCands[0].scrollTop = y;
            return;
          }
          window.scrollTo(0, y);
        }, targetY);
        await page.waitForTimeout(260);
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: snap,
            markdown: `Scrolled to Y=${targetY}.\n\n` + formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/press") {
        const key = String(body.key || "Escape");
        await page.keyboard.press(key);
        await page.waitForTimeout(250);
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: snap,
            markdown: `Pressed \`${key}\`.\n\n` + formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/close-overlay") {
        await dismissOpenOverlays(page);
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: snap,
            markdown: `Closed active overlay/drawer.\n\n` + formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/goto") {
        const dest = body.url ? String(body.url) : entryUrl;
        if (new URL(dest, entryUrl).origin !== origin) {
          throw new Error(`External navigation blocked: ${dest}`);
        }
        await page.goto(new URL(dest, entryUrl).toString(), { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
        await waitForPageAsyncData(page, 6_000);
        const snap = await inspectCurrentPage();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: snap,
            markdown: `Navigated to ${dest}.\n\n` + formatSnapshotAsAgentMarkdown(snap),
          })
        );
        return;
      }

      if (route === "/record") {
        const result = await normalizeAndRecordPlan(body.plan);
        const missed = result.recording.telemetry.filter((t) => !t.succeeded);
        const lines = [
          `## Studio Recording Complete`,
          `- **Status**: ${missed.length === 0 ? "ALL STEPS SUCCEEDED" : `${missed.length} STEP(S) MISSED TARGET`}`,
          `- **Master Video**: ${result.recording.rawVideoPath} (${result.recording.width}x${result.recording.height}, ${result.recording.durationSec}s)`,
          `- **12-Panel Audit Filmstrip**: ${result.recording.auditFilmstripPath}`,
          `- **Director Script**: ${result.scriptPath}`,
          `- **Storyboard JSON**: ${result.storyboardPath}`,
          "",
          "### Step Execution Telemetry",
          ...result.recording.telemetry.map(
            (t) =>
              `- [${t.succeeded ? "OK" : "MISS"}] \`${t.stepId}\` (${t.action}, ${((t.endMs - t.startMs) / 1000).toFixed(1)}s): ${t.detail || ""}`
          ),
        ];
        if (missed.length > 0) {
          lines.push(
            "",
            "NOTE: One or more steps missed their target selector. Fix the selector/flow in your plan JSON and run `./studio record` again so every beat lands cleanly."
          );
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, markdown: lines.join("\n"), missedCount: missed.length }));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Unknown studio endpoint ${route}` }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const studioCliPath = path.join(options.outputDir, "studio");
  fs.writeFileSync(studioCliPath, buildStudioHelperScript(baseUrl, token), "utf8");
  fs.chmodSync(studioCliPath, 0o755);

  // Capture initial screen snapshot so visitedScreens always has at least the entry screen
  await inspectCurrentPage();

  return {
    baseUrl,
    token,
    studioCliPath,
    workDir: options.outputDir,
    entryUrl,
    authBypassed,
    authMethod,
    authStorageStatePath: activeStorageStatePath,
    sourceContext,
    getVisitedUnderstanding(productNameOverride?: string, taglineOverride?: string): ProductUnderstanding {
      const screens = Array.from(visitedScreens.values());
      const productName =
        productNameOverride ||
        lastRecordingResult?.storyboard.productName ||
        options.productNameHint ||
        sourceContext?.packageName ||
        screens[0]?.title?.split(/[—|-]/)[0]?.trim() ||
        "Product";
      const tagline =
        taglineOverride ||
        lastRecordingResult?.storyboard.tagline ||
        sourceContext?.description ||
        sourceContext?.readmeHighlights?.[0] ||
        screens[0]?.summary ||
        productName;
      const inferredFeatures = Array.from(
        new Set([
          ...(lastRecordingResult?.storyboard.introCard?.pillars || []),
          ...screens.map((s) => s.heroHeading).filter(Boolean),
        ])
      ).slice(0, 8);

      const briefLines = [
        `# ${productName} — Autonomous Product Brief`,
        "",
        `**Tagline:** ${tagline}`,
        `**Target URL:** ${entryUrl}`,
        `**Screens Explored:** ${screens.length}`,
        ...(lastRecordingResult?.storyboard.directedBy
          ? [`**Video Directed By:** ${lastRecordingResult.storyboard.directedBy}`]
          : []),
        "",
        "## Core Product Capabilities",
        ...inferredFeatures.map((f) => `- ${f}`),
        "",
        "## Explored Views",
        ...screens.map((s) => `- **${s.heroHeading}** (\`${s.pathname}\`): ${s.summary}`),
        "",
      ];
      fs.writeFileSync(path.join(options.outputDir, "product-brief.md"), briefLines.join("\n"), "utf8");

      return {
        productName,
        tagline,
        targetType: "web",
        targetRef: normalizedUrl,
        sourceContext,
        screens,
        inferredFeatures,
        marketingBullets: lastRecordingResult?.storyboard.outroCard?.highlights || inferredFeatures.slice(0, 4),
        authBypassed,
        authMethod,
        authStorageStatePath: activeStorageStatePath,
        entryScreenUrl: entryUrl,
        generatedAt: new Date().toISOString(),
      };
    },
    getLastRecordingResult() {
      return lastRecordingResult;
    },
    normalizeAndRecordPlan,
    inspectCurrentPage,
    async close() {
      if (activeRecordPromise) {
        await activeRecordPromise.catch(() => {});
      }
      server.close();
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
      if (fs.existsSync(studioCliPath)) {
        fs.unlinkSync(studioCliPath);
      }
      fs.rmSync(studioDir, { recursive: true, force: true });
    },
  };
}
