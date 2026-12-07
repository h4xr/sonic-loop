import fs from "node:fs";
import path from "node:path";
import {
  appendDemoRecord,
  getSonicLoopPaths,
  listDemoRecords,
  loadSonicLoopConfig,
  type ProductDemoRecord,
} from "./config.js";
import { exploreWebProduct } from "./explorer.js";
import { exploreAndRecordMacOsApp } from "./macos-recorder.js";
import {
  type ConcreteCliAgent,
  runModelDrivenStudioDirector,
} from "./model-director.js";
import { exportWebsiteVideoBundle } from "./postprocess.js";
import {
  buildStoryboardFromUnderstanding,
  loadStoryboard,
  renderDirectorScriptMarkdown,
  saveStoryboard,
} from "./storyboard.js";
import { startInteractiveStudioSession } from "./studio-session.js";
import type {
  DemoStoryboard,
  ProductUnderstanding,
  VideoAgentProvider,
  WebsiteVideoBundle,
} from "./types.js";
import { recordWebStoryboard } from "./web-recorder.js";

function slugifyName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "product-demo"
  );
}

export function listProductDemos(overrideHome?: string): ProductDemoRecord[] {
  return listDemoRecords(overrideHome);
}

export interface RecordWebProductOptions {
  url: string;
  name?: string;
  sourceDir?: string;
  outputDir?: string;
  maxScreens?: number;
  style?: "framed" | "clean";
  showCursor?: boolean;
  showCaptions?: boolean;
  viewport?: { width: number; height: number };
  generateWebm?: boolean;
  generateGif?: boolean;
  voiceover?: boolean;
  voiceName?: string;
  agent?: VideoAgentProvider;
  model?: string;
  customAgentBins?: Partial<Record<ConcreteCliAgent, string>>;
  interactiveLogin?: boolean;
  storageStatePath?: string;
  autoProvisionLocal?: boolean;
  overrideHome?: string;
  onStatus?: (message: string) => void;
}

/**
 * Sonic Loop — Autonomous Product Video Director & Recorder:
 * 1. Launches an authenticated 2x Retina Interactive Studio Session (auto-clearing local auth & empty states)
 * 2. Invokes an AI Model Director (`copilot`, `agy`, or `claude` CLI — with automatic quota failover) to actively
 *    explore the live UI, author an explanatory narrative script + optical camera zoom plan, and orchestrate recording
 * 3. Renders a 1920x1080 30fps Studio Master (Intro Title Card + Non-Obstructing Studio Narrative Header + Smooth Optical Zoom)
 * 4. Exports website-ready MP4, WebM, GIF, Poster PNG, Director Script MD, Audit Filmstrip & HTML5 embed snippet
 */
export async function recordProductVideo(options: RecordWebProductOptions): Promise<{
  understanding: ProductUnderstanding;
  storyboard: DemoStoryboard;
  bundle: WebsiteVideoBundle;
  record: ProductDemoRecord;
}> {
  const cfg = loadSonicLoopConfig(options.overrideHome);
  const paths = getSonicLoopPaths(options.overrideHome);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const label = slugifyName(options.name || cfg.defaultProductName || "product");
  const outputDir = options.outputDir
    ? path.resolve(options.outputDir)
    : path.join(paths.demosDir, `${stamp}-${label}`);
  fs.mkdirSync(outputDir, { recursive: true });

  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const style = options.style ?? "framed";
  const showCursor = options.showCursor ?? true;
  const showCaptions = options.showCaptions ?? false;

  const effectiveAgent: VideoAgentProvider =
    options.agent ??
    (process.env.NODE_TEST_CONTEXT && !options.customAgentBins
      ? "heuristic"
      : cfg.videoAgent ?? "auto");

  if (effectiveAgent !== "heuristic") {
    const session = await startInteractiveStudioSession({
      url: options.url,
      outputDir,
      sourceDir: options.sourceDir,
      productNameHint: options.name || cfg.defaultProductName || undefined,
      viewport,
      style,
      showCursor,
      showCaptions,
      channel: cfg.browserChannel,
      overrideHome: options.overrideHome,
      storageStatePath: options.storageStatePath,
      interactiveLogin: options.interactiveLogin,
      autoProvisionLocal: options.autoProvisionLocal ?? true,
      onStatus: options.onStatus,
    });

    let directed: Awaited<ReturnType<typeof runModelDrivenStudioDirector>> = null;
    try {
      directed = await runModelDrivenStudioDirector(session, {
        agent: effectiveAgent,
        model: options.model || cfg.videoModel || undefined,
        customAgentBins: options.customAgentBins,
        onStatus: options.onStatus,
      });
    } finally {
      await session.close();
    }

    if (directed) {
      const briefPath = path.join(outputDir, "product-brief.md");
      const bundle = await exportWebsiteVideoBundle({
        rawVideoPath: directed.recording.rawVideoPath,
        outputDir,
        productName: directed.storyboard.productName,
        style: directed.storyboard.style,
        alreadyComposited: directed.recording.alreadyComposited,
        introDurationMs: directed.storyboard.introCard?.durationMs,
        generateWebm: options.generateWebm,
        generateGif: options.generateGif,
        voiceover: options.voiceover,
        voiceName: options.voiceName,
        storyboard: directed.storyboard,
        cameraKeyframes: directed.recording.cameraKeyframes,
        storyboardPath: directed.storyboardPath,
        briefPath,
        scriptPath: directed.scriptPath,
        auditFilmstripPath: directed.recording.auditFilmstripPath,
        directedBy: directed.providerUsed,
        screensDiscovered: directed.understanding.screens.length,
      });
      const record = appendDemoRecord("web", options.url, bundle, options.overrideHome);
      return {
        understanding: directed.understanding,
        storyboard: directed.storyboard,
        bundle,
        record,
      };
    }
  }

  // Heuristic / offline fallback (uses the exact same 2x Retina 1080p Optical-Zoom Studio Compositor)
  const understanding = await exploreWebProduct({
    url: options.url,
    outputDir,
    sourceDir: options.sourceDir,
    maxScreens: options.maxScreens ?? 8,
    viewport,
    channel: cfg.browserChannel,
    productNameHint: options.name || cfg.defaultProductName || undefined,
    storageStatePath: options.storageStatePath,
    interactiveLogin: options.interactiveLogin,
    autoProvisionLocal: options.autoProvisionLocal ?? true,
    overrideHome: options.overrideHome,
    onStatus: options.onStatus,
  });

  if (options.name) {
    understanding.productName = options.name;
  }

  const storyboard = buildStoryboardFromUnderstanding(understanding, {
    viewport,
    style,
    showCursor,
    showCaptions,
  });
  const storyboardPath = saveStoryboard(storyboard, path.join(outputDir, "storyboard.json"));
  const scriptPath = path.join(outputDir, "director-script.md");
  fs.writeFileSync(scriptPath, renderDirectorScriptMarkdown(storyboard), "utf8");

  const recorded = await recordWebStoryboard(storyboard, outputDir, cfg.browserChannel);

  const briefPath = path.join(outputDir, "product-brief.md");
  const bundle = await exportWebsiteVideoBundle({
    rawVideoPath: recorded.rawVideoPath,
    outputDir,
    productName: understanding.productName,
    style: storyboard.style,
    alreadyComposited: recorded.alreadyComposited,
    introDurationMs: storyboard.introCard?.durationMs,
    generateWebm: options.generateWebm,
    generateGif: options.generateGif,
    voiceover: options.voiceover,
    voiceName: options.voiceName,
    storyboard,
    cameraKeyframes: recorded.cameraKeyframes,
    storyboardPath,
    briefPath,
    scriptPath,
    auditFilmstripPath: recorded.auditFilmstripPath,
    directedBy: "heuristic",
    screensDiscovered: understanding.screens.length,
  });

  const record = appendDemoRecord("web", options.url, bundle, options.overrideHome);
  return { understanding, storyboard, bundle, record };
}

export async function recordFromStoryboardFile(
  storyboardPath: string,
  options: {
    outputDir?: string;
    overrideHome?: string;
    generateWebm?: boolean;
    generateGif?: boolean;
    voiceover?: boolean;
    voiceName?: string;
  } = {}
): Promise<{ bundle: WebsiteVideoBundle; record: ProductDemoRecord }> {
  const cfg = loadSonicLoopConfig(options.overrideHome);
  const paths = getSonicLoopPaths(options.overrideHome);
  const storyboard = loadStoryboard(storyboardPath);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outputDir = options.outputDir
    ? path.resolve(options.outputDir)
    : path.join(paths.demosDir, `${stamp}-${slugifyName(storyboard.productName)}`);
  fs.mkdirSync(outputDir, { recursive: true });

  const scriptPath = path.join(outputDir, "director-script.md");
  fs.writeFileSync(scriptPath, renderDirectorScriptMarkdown(storyboard), "utf8");

  const recorded = await recordWebStoryboard(storyboard, outputDir, cfg.browserChannel);

  const bundle = await exportWebsiteVideoBundle({
    rawVideoPath: recorded.rawVideoPath,
    outputDir,
    productName: storyboard.productName,
    style: storyboard.style,
    alreadyComposited: recorded.alreadyComposited,
    introDurationMs: storyboard.introCard?.durationMs,
    generateWebm: options.generateWebm,
    generateGif: options.generateGif,
    voiceover: options.voiceover,
    voiceName: options.voiceName,
    storyboard,
    cameraKeyframes: recorded.cameraKeyframes,
    storyboardPath: path.resolve(storyboardPath),
    scriptPath,
    auditFilmstripPath: recorded.auditFilmstripPath,
    directedBy: storyboard.directedBy || "custom-storyboard",
    screensDiscovered: storyboard.steps.length,
  });

  const record = appendDemoRecord("web", storyboard.targetRef, bundle, options.overrideHome);
  return { bundle, record };
}

export async function recordMacOsProductVideo(options: {
  appName: string;
  durationSec?: number;
  clickButtons?: string[];
  style?: "framed" | "clean";
  outputDir?: string;
  overrideHome?: string;
}): Promise<{
  understanding: ProductUnderstanding;
  bundle: WebsiteVideoBundle;
  record: ProductDemoRecord;
}> {
  const paths = getSonicLoopPaths(options.overrideHome);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outputDir = options.outputDir
    ? path.resolve(options.outputDir)
    : path.join(paths.demosDir, `${stamp}-${slugifyName(options.appName)}`);

  const { understanding, rawVideoPath } = await exploreAndRecordMacOsApp({
    appName: options.appName,
    outputDir,
    durationSec: options.durationSec ?? 12,
    clickButtonLabels: options.clickButtons,
  });

  const bundle = await exportWebsiteVideoBundle({
    rawVideoPath,
    outputDir,
    productName: options.appName,
    style: options.style ?? "framed",
    briefPath: path.join(outputDir, "product-brief.md"),
    screensDiscovered: understanding.screens.length,
  });

  const record = appendDemoRecord("macos_app", options.appName, bundle, options.overrideHome);
  return { understanding, bundle, record };
}
