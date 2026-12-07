import path from "node:path";
import { Command } from "commander";
import {
  getSonicLoopPaths,
  loadSonicLoopConfig,
  saveSonicLoopConfig,
} from "./config.js";
import { exploreWebProduct } from "./explorer.js";
import {
  listProductDemos,
  recordFromStoryboardFile,
  recordMacOsProductVideo,
  recordProductVideo,
} from "./recorder.js";
import {
  buildStoryboardFromUnderstanding,
  saveStoryboard,
} from "./storyboard.js";
import type { VideoAgentProvider } from "./types.js";

function printOut(data: unknown, asJson?: boolean): void {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(data);
}

const program = new Command();

program
  .name("sonic-loop")
  .description("Sonic Loop — An autonomous product video director and recorder")
  .version("0.1.0")
  .option("--home <dir>", "Override Sonic Loop home directory (default: ~/.sonic-loop)")
  .option("--json", "Emit structured JSON output");

program
  .command("record")
  .alias("auto-video")
  .description(
    "Autonomously explore a running product, write a narrative script + optical zoom plan, and export a 1080p website video bundle"
  )
  .requiredOption("--url <url>", "Running product URL (e.g. http://localhost:3000)")
  .option("--name <name>", "Product name")
  .option("--source <dir>", "Optional local source code directory for deeper product context")
  .option("--out <dir>", "Custom output directory")
  .option(
    "--agent <agent>",
    "AI CLI director: auto | copilot | agy | claude | heuristic"
  )
  .option("--model <model>", "Optional model ID passed to copilot, agy, or claude CLI")
  .option("--voiceover", "Synthesize macOS voiceover narration synced to scene transitions")
  .option("--voice <name>", "macOS voice name for --voiceover (default: Samantha)")
  .option("--max-screens <n>", "Max screens to explore in heuristic fallback mode", "8")
  .option("--style <style>", "Video framing style: framed | clean", "framed")
  .option(
    "--login",
    "Open visible Chrome to sign in to a populated workspace first (saves session for future runs)"
  )
  .option(
    "--storage-state <path>",
    "Path to Playwright storageState JSON with authenticated cookies/localStorage"
  )
  .option(
    "--no-auto-provision",
    "Disable automatic local sandbox tenant/account signup on localhost auth gates"
  )
  .option("--no-cursor", "Disable animated cursor overlay")
  .option(
    "--captions",
    "Enable optional lower-third caption pills (off by default; Studio Header provides non-obstructing explanation)"
  )
  .option("--no-webm", "Skip WebM encoding")
  .option("--no-gif", "Skip GIF preview encoding")
  .action(async (opts) => {
    const g = program.opts();
    const res = await recordProductVideo({
      url: opts.url,
      name: opts.name,
      sourceDir: opts.source,
      outputDir: opts.out,
      agent: opts.agent as VideoAgentProvider | undefined,
      model: opts.model,
      voiceover: Boolean(opts.voiceover),
      voiceName: opts.voice,
      maxScreens: Number(opts.maxScreens),
      style: opts.style === "clean" ? "clean" : "framed",
      interactiveLogin: Boolean(opts.login),
      storageStatePath: opts.storageState,
      autoProvisionLocal: opts.autoProvision !== false,
      showCursor: opts.cursor !== false,
      showCaptions: Boolean(opts.captions),
      generateWebm: opts.webm !== false,
      generateGif: opts.gif !== false,
      overrideHome: g.home,
      onStatus: g.json ? undefined : (msg) => console.log(`→ ${msg}`),
    });

    if (g.json) return printOut(res, true);
    console.log(
      `\nSonic Loop Video Ready! (${res.bundle.durationSec}s, ${res.bundle.width}x${res.bundle.height})`
    );
    console.log(
      `  Product:    ${res.understanding.productName} — ${res.understanding.tagline}`
    );
    if (res.bundle.directedBy) {
      console.log(`  Directed:   ${res.bundle.directedBy}`);
    }
    if (res.understanding.authBypassed) {
      console.log(
        `  Auth Gate:  Cleared automatically (${res.understanding.authMethod})`
      );
    }
    console.log(`  Screens:    ${res.understanding.screens.length} discovered`);
    console.log(`  MP4:        ${res.bundle.mp4Path}`);
    if (res.bundle.webmPath) console.log(`  WebM:       ${res.bundle.webmPath}`);
    if (res.bundle.gifPath) console.log(`  GIF:        ${res.bundle.gifPath}`);
    console.log(`  Poster:     ${res.bundle.posterPath}`);
    console.log(`  HTML Embed: ${res.bundle.embedHtmlPath}`);
    if (res.bundle.scriptPath) console.log(`  Script:     ${res.bundle.scriptPath}`);
    if (res.bundle.auditFilmstripPath) {
      console.log(`  Filmstrip:  ${res.bundle.auditFilmstripPath}`);
    }
    console.log(`  Storyboard: ${res.bundle.storyboardPath}`);
    console.log(`  Brief:      ${res.bundle.briefPath}\n`);
  });

program
  .command("explore")
  .description(
    "Explore & understand a running web product, outputting product-brief.md + editable storyboard.json"
  )
  .requiredOption("--url <url>", "Running product URL")
  .option("--name <name>", "Product name")
  .option("--source <dir>", "Optional local source directory")
  .option("--out <dir>", "Output directory")
  .option("--max-screens <n>", "Max screens to explore", "8")
  .option("--login", "Open visible Chrome to sign in first")
  .option("--storage-state <path>", "Optional Playwright storageState JSON")
  .option("--no-auto-provision", "Disable automatic local sandbox provisioning")
  .action(async (opts) => {
    const g = program.opts();
    const paths = getSonicLoopPaths(g.home);
    const cfg = loadSonicLoopConfig(g.home);
    const outputDir = opts.out
      ? path.resolve(opts.out)
      : path.join(paths.demosDir, `explore-${Date.now()}`);

    const understanding = await exploreWebProduct({
      url: opts.url,
      outputDir,
      sourceDir: opts.source,
      maxScreens: Number(opts.maxScreens),
      channel: cfg.browserChannel,
      productNameHint: opts.name || cfg.defaultProductName || undefined,
      interactiveLogin: Boolean(opts.login),
      storageStatePath: opts.storageState,
      autoProvisionLocal: opts.autoProvision !== false,
      overrideHome: g.home,
      onStatus: g.json ? undefined : (msg) => console.log(`→ ${msg}`),
    });

    if (opts.name) understanding.productName = opts.name;
    const storyboard = buildStoryboardFromUnderstanding(understanding);
    const storyboardPath = saveStoryboard(
      storyboard,
      path.join(outputDir, "storyboard.json")
    );
    const briefPath = path.join(outputDir, "product-brief.md");

    if (g.json) {
      return printOut({ understanding, storyboardPath, briefPath }, true);
    }
    console.log(
      `\nExplored ${understanding.screens.length} screens for "${understanding.productName}"`
    );
    console.log(`  Product Brief: ${briefPath}`);
    console.log(`  Storyboard:    ${storyboardPath}\n`);
  });

program
  .command("render <storyboardPath>")
  .alias("record-storyboard")
  .description("Render a 1080p website video bundle from an existing storyboard.json")
  .option("--out <dir>", "Custom output directory")
  .option("--voiceover", "Synthesize macOS voiceover narration")
  .option("--voice <name>", "macOS voice name for --voiceover")
  .option("--no-webm", "Skip WebM encoding")
  .option("--no-gif", "Skip GIF preview encoding")
  .action(async (storyboardPath, opts) => {
    const g = program.opts();
    const res = await recordFromStoryboardFile(storyboardPath, {
      outputDir: opts.out,
      overrideHome: g.home,
      voiceover: Boolean(opts.voiceover),
      voiceName: opts.voice,
      generateWebm: opts.webm !== false,
      generateGif: opts.gif !== false,
    });
    if (g.json) return printOut(res, true);
    console.log(
      `\nRendered Storyboard -> ${res.bundle.mp4Path} (${res.bundle.durationSec}s, ${res.bundle.width}x${res.bundle.height})\n`
    );
  });

program
  .command("macos")
  .description("Inspect a running native macOS desktop app window and record a website-ready demo bundle")
  .requiredOption("--app <appName>", "Exact macOS application name (e.g. 'MyMacApp')")
  .option("--duration <sec>", "Recording duration in seconds", "12")
  .option("--click <labels...>", "Optional button labels to click during recording")
  .option("--style <style>", "Video framing style: framed | clean", "framed")
  .option("--out <dir>", "Custom output directory")
  .action(async (opts) => {
    const g = program.opts();
    const res = await recordMacOsProductVideo({
      appName: opts.app,
      durationSec: Number(opts.duration),
      clickButtons: opts.click,
      style: opts.style === "clean" ? "clean" : "framed",
      outputDir: opts.out,
      overrideHome: g.home,
    });
    if (g.json) return printOut(res, true);
    console.log(`\nRecorded macOS App "${opts.app}" -> ${res.bundle.mp4Path}\n`);
  });

program
  .command("list")
  .description("List previously recorded product demo videos")
  .action(() => {
    const g = program.opts();
    const demos = listProductDemos(g.home);
    if (g.json) return printOut(demos, true);
    if (demos.length === 0) {
      console.log("No recorded demos yet. Run `sonic-loop record --url <url>` to create one.");
      return;
    }
    console.log(`Recorded Demos (${demos.length}):\n`);
    for (const d of demos) {
      console.log(
        `- #${d.id} ${d.name} (${d.durationSec}s, ${d.directedBy || "auto"}) -> ${d.mp4Path}`
      );
    }
  });

program
  .command("config")
  .description("View or update Sonic Loop defaults (agent, model, browserChannel)")
  .option("--agent <agent>", "Default AI director: auto | copilot | agy | claude | heuristic")
  .option("--model <model>", "Default model ID")
  .option("--browser <channel>", "Default Playwright browser channel (e.g. chrome, chromium)")
  .option("--product-name <name>", "Default product name")
  .action((opts) => {
    const g = program.opts();
    const updates: Record<string, unknown> = {};
    if (opts.agent !== undefined) updates.videoAgent = opts.agent;
    if (opts.model !== undefined) updates.videoModel = opts.model;
    if (opts.browser !== undefined) updates.browserChannel = opts.browser;
    if (opts.productName !== undefined) updates.defaultProductName = opts.productName;

    const cfg =
      Object.keys(updates).length > 0
        ? saveSonicLoopConfig(updates, g.home)
        : loadSonicLoopConfig(g.home);
    printOut(JSON.stringify(cfg, null, 2));
  });

program.parseAsync(process.argv).catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${msg}`);
  process.exit(1);
});
