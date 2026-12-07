import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getSonicLoopPaths, loadSonicLoopConfig } from "./config.js";
import { exploreWebProduct } from "./explorer.js";
import {
  listProductDemos,
  recordFromStoryboardFile,
  recordMacOsProductVideo,
  recordProductVideo,
} from "./recorder.js";
import { buildStoryboardFromUnderstanding, saveStoryboard } from "./storyboard.js";

const server = new McpServer({
  name: "sonic-loop",
  version: "0.1.0",
});

function textResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      },
    ],
  };
}

server.tool(
  "sonic_loop_record",
  "Autonomously navigate a running web/localhost product, write a narrative script + optical camera zoom plan via an AI CLI director (copilot, agy, or claude), and export 1080p MP4, WebM, GIF, poster PNG, audit filmstrip, and HTML5 embed snippet.",
  {
    url: z.string().describe("URL of the running product (e.g. http://localhost:3000)"),
    name: z.string().optional().describe("Product name"),
    sourceDir: z.string().optional().describe("Optional local repo path for extra product context"),
    outputDir: z.string().optional().describe("Optional output directory"),
    agent: z.enum(["auto", "copilot", "agy", "claude", "heuristic"]).optional(),
    model: z.string().optional(),
    voiceover: z.boolean().optional(),
    maxScreens: z.number().int().min(1).max(12).optional(),
    style: z.enum(["framed", "clean"]).optional(),
    interactiveLogin: z.boolean().optional(),
    storageStatePath: z.string().optional(),
    autoProvisionLocal: z.boolean().optional(),
    showCursor: z.boolean().optional(),
    showCaptions: z.boolean().optional(),
  },
  async (args) => {
    const res = await recordProductVideo(args);
    return textResult(res);
  }
);

server.tool(
  "sonic_loop_explore",
  "Autonomously explore a running web product to understand its screens and generate product-brief.md and an editable storyboard.json without recording video yet.",
  {
    url: z.string(),
    name: z.string().optional(),
    sourceDir: z.string().optional(),
    maxScreens: z.number().int().min(1).max(12).optional(),
    interactiveLogin: z.boolean().optional(),
    storageStatePath: z.string().optional(),
    autoProvisionLocal: z.boolean().optional(),
  },
  async ({
    url,
    name,
    sourceDir,
    maxScreens,
    interactiveLogin,
    storageStatePath,
    autoProvisionLocal,
  }) => {
    const paths = getSonicLoopPaths();
    const cfg = loadSonicLoopConfig();
    const outputDir = path.join(paths.demosDir, `explore-${Date.now()}`);
    const understanding = await exploreWebProduct({
      url,
      outputDir,
      sourceDir,
      maxScreens: maxScreens ?? 8,
      channel: cfg.browserChannel,
      productNameHint: name || cfg.defaultProductName || undefined,
      interactiveLogin,
      storageStatePath,
      autoProvisionLocal: autoProvisionLocal ?? true,
    });
    if (name) understanding.productName = name;
    const storyboard = buildStoryboardFromUnderstanding(understanding);
    const storyboardPath = saveStoryboard(
      storyboard,
      path.join(outputDir, "storyboard.json")
    );
    return textResult({
      understanding,
      storyboardPath,
      briefPath: path.join(outputDir, "product-brief.md"),
    });
  }
);

server.tool(
  "sonic_loop_render_storyboard",
  "Render and export website-ready 1080p video assets from an existing/customized storyboard.json file.",
  {
    storyboardPath: z.string(),
    outputDir: z.string().optional(),
    voiceover: z.boolean().optional(),
  },
  async ({ storyboardPath, outputDir, voiceover }) => {
    const res = await recordFromStoryboardFile(storyboardPath, {
      outputDir,
      voiceover,
    });
    return textResult(res);
  }
);

server.tool(
  "sonic_loop_record_macos",
  "Inspect a running native macOS desktop app window via Accessibility and record it into website-ready MP4, WebM, GIF, poster PNG, and HTML embed snippet.",
  {
    appName: z.string().describe("Exact macOS application name"),
    durationSec: z.number().int().min(3).max(90).optional(),
    clickButtons: z.array(z.string()).optional(),
    style: z.enum(["framed", "clean"]).optional(),
  },
  async (args) => {
    const res = await recordMacOsProductVideo(args);
    return textResult(res);
  }
);

server.tool(
  "sonic_loop_list_demos",
  "List all previously recorded Sonic Loop product demo videos and their asset paths.",
  {},
  async () => textResult(listProductDemos())
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("sonic-loop-mcp fatal error:", err);
  process.exit(1);
});
