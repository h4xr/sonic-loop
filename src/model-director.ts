import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderDirectorScriptMarkdown } from "./storyboard.js";
import type { ActiveStudioSession, RawModelDirectorPlan } from "./studio-session.js";
import type {
  DemoStoryboard,
  ProductUnderstanding,
  VideoAgentProvider,
} from "./types.js";
import type { RecordWebStoryboardResult } from "./web-recorder.js";

export type ConcreteCliAgent = "copilot" | "agy" | "claude";

export interface AgentCliInvocationOptions {
  prompt: string;
  workDir: string;
  sourceDir?: string;
  model?: string;
}

export interface ModelDirectorOptions {
  agent?: VideoAgentProvider;
  model?: string;
  timeoutMs?: number;
  customAgentBins?: Partial<Record<ConcreteCliAgent, string>>;
  onStatus?: (message: string) => void;
}

export interface ModelDirectorResult {
  providerUsed: ConcreteCliAgent | "heuristic";
  storyboard: DemoStoryboard;
  recording: RecordWebStoryboardResult;
  storyboardPath: string;
  scriptPath: string;
  understanding: ProductUnderstanding;
  agentStdout?: string;
}

const QUOTA_OR_AUTH_FAILURE_PATTERN =
  /\b(hit your .* limit|weekly limit|rate limit|quota exceeded|insufficient_quota|not logged in|please log in|authentication required|unauthorized|invalid api key)\b/i;

export function resolveAgentCliBinary(
  provider: ConcreteCliAgent,
  customBins?: Partial<Record<ConcreteCliAgent, string>>
): string | null {
  const explicit = customBins?.[provider];
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }

  const envKey = `STARTUP_TOOLKIT_${provider.toUpperCase()}_BIN`;
  const envVal = process.env[envKey];
  if (envVal && fs.existsSync(envVal)) {
    return envVal;
  }

  const pathDirs = (process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean);
  const extraDirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), ".local/bin"),
  ];

  for (const dir of [...pathDirs, ...extraDirs]) {
    const candidate = path.join(dir, provider);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && (stat.mode & 0o111) !== 0) {
        return candidate;
      }
    } catch {
      // continue scanning
    }
  }
  return null;
}

export function listAvailableAgentClis(
  customBins?: Partial<Record<ConcreteCliAgent, string>>
): Array<{ provider: ConcreteCliAgent; binaryPath: string }> {
  const order: ConcreteCliAgent[] = ["copilot", "agy", "claude"];
  const found: Array<{ provider: ConcreteCliAgent; binaryPath: string }> = [];
  for (const p of order) {
    const bin = resolveAgentCliBinary(p, customBins);
    if (bin) found.push({ provider: p, binaryPath: bin });
  }
  return found;
}

export function buildAgentCliArgs(
  provider: ConcreteCliAgent,
  opts: AgentCliInvocationOptions
): string[] {
  const dirs = [path.resolve(opts.workDir)];
  if (opts.sourceDir && fs.existsSync(opts.sourceDir)) {
    dirs.push(path.resolve(opts.sourceDir));
  }

  if (provider === "copilot") {
    const args = [
      "-p",
      opts.prompt,
      "--allow-all",
      "--disable-builtin-mcps",
      "-s",
    ];
    for (const d of dirs) args.push("--add-dir", d);
    if (opts.model) args.push("--model", opts.model);
    return args;
  }

  if (provider === "agy") {
    const args = ["-p", opts.prompt, "--dangerously-skip-permissions"];
    for (const d of dirs) args.push("--add-dir", d);
    if (opts.model) args.push("--model", opts.model);
    return args;
  }

  // claude (Claude Code CLI)
  const args = [
    "-p",
    opts.prompt,
    "--dangerously-skip-permissions",
    "--no-session-persistence",
  ];
  for (const d of dirs) args.push("--add-dir", d);
  if (opts.model) args.push("--model", opts.model);
  return args;
}

export function buildDirectorPrompt(session: ActiveStudioSession): string {
  const planFilePath = path.join(session.workDir, "director-plan.json");
  return `You are an elite YC / Screen-Studio Product Video Director.
Your job is to explore a live running product, understand what makes it genuinely valuable, write an explanatory narrative script + optical-camera choreography plan, and orchestrate a crisp 1920x1080 studio product video where UI details SHOW UP LARGE AND CLEAR and EXPLAIN THE PRODUCT.

Working directory: ${session.workDir}
Authenticated Product Entry URL: ${session.entryUrl}
Interactive Studio CLI: ./studio  (located at ${session.studioCliPath})
Target Plan Output File: ${planFilePath}

=====================================================================
STEP-BY-STEP WORKFLOW (FOLLOW ALL 4 PHASES)
=====================================================================

PHASE 1 — UNDERSTAND THE PRODUCT & INITIAL WORKSPACE
Run:
  ./studio context
  ./studio inspect
Read the repository README context and inspect the initial live workspace. Understand:
- What core problem does this product solve, and for whom?
- What is its technical architecture or core differentiator (e.g. distributed trace correlation, multi-stage verification pipeline, real-time telemetry, AI workflow engine)?
- What real data/runs/metrics are currently visible?

PHASE 2 — ACTIVELY EXPLORE THE LIVE UI (4 to 8 targeted commands)
Use \`./studio\` to explore the highest-signal screens, filters, detail drawers, and workflows:
  ./studio click "<ref-or-selector-or-text>"
  ./studio scroll <scrollY>
  ./studio close-overlay
  ./studio goto "${session.entryUrl}"
Exploration guidelines:
- Click into a populated run / project / item rather than staying on generic top-level summaries or settings pages.
- Look for high-conviction proof: pipeline stages, high-precision filters (e.g. filtering to Verified / Critical items instead of noisy lists), deep slide-over inspector drawers, compiled traces, code citations, verification/falsification proof, and primary creation modals (e.g. Analyze Repo / New Scan).
- When a slide-over drawer or detail page opens and \`canScrollDown=true\`, run \`./studio scroll 420\` to see what deeper proof sections appear below the fold!
- Pay attention to the exact \`selector\` strings and landmark \`rect\` / \`overlayState\` ("drawer", "modal") reported by \`./studio\` — you will use these in your script!
- NEVER click destructive actions (delete, logout, reset, billing).

PHASE 3 — AUTHOR \`${planFilePath}\` (NARRATIVE SCRIPT + OPTICAL CAMERA ZOOM)
Write valid JSON to \`${planFilePath}\` using this exact structure:
{
  "productName": "Exact Product Name",
  "tagline": "Crisp 1-sentence value proposition (max 95 chars)",
  "directorNotes": "2-3 sentences explaining the narrative arc you chose.",
  "introCard": {
    "eyebrow": "CATEGORY · CORE ENGINE",
    "title": "Exact Product Name",
    "subtitle": "Clear 1-sentence explanation of how the product works and why it matters.",
    "pillars": [
      "First Concrete Technical Pillar",
      "Second Concrete Differentiator",
      "Third Concrete Outcome"
    ],
    "durationMs": 2400
  },
  "steps": [
    {
      "id": "step-01-overview",
      "action": "goto",
      "url": "${session.entryUrl}",
      "durationMs": 2300,
      "zoom": 1.0,
      "focusRegion": "full",
      "sceneBadge": "01 · COMMAND CENTER",
      "sceneHeadline": "Explain what this workspace gives the user in plain, compelling language",
      "sceneTag": "Short Metric Pill",
      "narration": "Spoken-style 1-sentence explanation for the script."
    }
  ]
}

CRITICAL DIRECTING RULES SO THINGS SHOW UP WELL & EXPLAIN THE PRODUCT:
1. SELF-CONTAINED RECORDING TIMELINE & NO TRAILING SLIDES:
   - Recording starts in a fresh browser at \`${session.entryUrl}\`. Step 1 MUST be \`"action": "goto", "url": "${session.entryUrl}"\`, and every subsequent \`click\` / \`type\` / \`scroll\` / \`close_overlay\` must follow a valid sequence from that starting state!
   - NEVER add an \`outroCard\` or mid-video \`chapterCard\` slide — only \`introCard\` opens the video, and the rest of the video MUST remain 100% on live product UI with no extra slides!
   - NEVER end the video on an unclosed/unsubmitted modal or half-filled form. If you demonstrate a setup/launch modal (e.g. "Analyze GitHub Repo" / "New Project"), show it early in the story (e.g. right after the overview to illustrate how a run is configured) and close it (\`close_overlay\`), OR close any open modal/drawer before the final step so the video finishes on a rich, settled product UI view (like the completed run summary, funnel/audit view, or full dashboard) that holds cleanly and loops seamlessly!
2. USE OPTICAL CAMERA ZOOM GENEROUSLY (\`zoom\`: 1.32 to 1.68):
   - Full-page 1.0x capture makes table text, pipeline diagrams, and side drawers look tiny!
   - Use \`"zoom": 1.0, "focusRegion": "full"\` ONLY on the opening overview shot (and optional brief transitions).
   - When showing a pipeline bar or top metrics/filter bar: set \`"zoom": 1.48\` with \`"focusText": "<exact section heading>"\` or \`"focusRegion": "top_band"\`, plus \`"spotlight": true\`. Prefer \`focusRegion\` and \`focusText\` over raw \`focusRect\` pixel coordinates so wide tables/funnels are never horizontally cropped on the left or right!
   - When a slide-over inspector drawer is open: ALWAYS set \`"focusRegion": "drawer", "zoom": 1.46\` so the camera pans right onto the drawer and eliminates the dead dimmed backdrop on the left! When scrolling inside the drawer (\`"action": "scroll", "scrollY": 420\`), keep \`"focusRegion": "drawer", "zoom": 1.46\`!
   - When a modal dialog is open: ALWAYS set \`"focusRegion": "modal", "zoom": 1.42\`!
   - When typing into an input: only type a realistic value (for filters, ONLY type a term you verified matches visible rows!).
   - Before clicking background navigation after opening a modal or drawer, include \`{ "action": "close_overlay", "durationMs": 900 }\` (or click a modal Cancel/Close button) so transitions stay clean.
3. EXPLAIN THE PRODUCT IN \`sceneHeadline\` + \`sceneBadge\` + \`sceneTag\`:
   - \`sceneHeadline\` is rendered in a sleek Studio Header ABOVE the browser window (never covering the UI!).
   - NEVER write useless DOM descriptions like "Click Verified button" or "Dashboard table".
   - ALWAYS write insight-driven product explanations (max 92 chars), e.g.:
     "6-stage trace pipeline narrows 1.4M spans down to 3 verified root causes"
     "Distributed call trace pinpoints lock contention across service hops"
     "Automated blast-radius check validates canary rollback before deploy"
4. AIM FOR 8 TO 13 STEPS (~24s to 36s total) covering a cohesive 4-5 scene story arc. Supported actions: \`"goto"\`, \`"click"\`, \`"hover"\`, \`"highlight"\`, \`"type"\`, \`"scroll"\`, \`"press"\`, \`"close_overlay"\`, \`"wait"\`.

PHASE 4 — ORCHESTRATE RECORDING & VERIFY TELEMETRY
Once \`${planFilePath}\` is saved, run:
  ./studio record ${planFilePath}
Check the Step Execution Telemetry printed by \`./studio record\`:
- If ANY step reports \`[MISS]\`, fix the selector/sequence in \`${planFilePath}\` and run \`./studio record ${planFilePath}\` again!
- View the generated \`audit-filmstrip.png\` path if you have image-viewing capability to verify that zoomed UI panels are crisp, centered, and legible.
When satisfied, print a brief 3-sentence summary of the narrative arc you directed.`;
}

async function runCliProcess(
  binaryPath: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  onStatus?: (msg: string) => void
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(binaryPath, args, {
      cwd,
      env: {
        ...process.env,
        NO_COLOR: "1",
        CI: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      onStatus?.(`Agent CLI timed out after ${Math.round(timeoutMs / 1000)}s — wrapping up...`);
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 3_000);
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout,
        stderr: `${stderr}\n${err.message}`,
        timedOut,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
  });
}

/**
 * Runs an AI Model Director (`copilot`, `agy`, or `claude` CLI) against an active
 * Interactive Studio Session so the model explores the live UI, writes the script &
 * camera plan, and orchestrates the 1080p Retina recording.
 */
export async function runModelDrivenStudioDirector(
  session: ActiveStudioSession,
  options: ModelDirectorOptions = {}
): Promise<ModelDirectorResult | null> {
  const requested = options.agent ?? "auto";
  if (requested === "heuristic") {
    return null;
  }

  const onStatus = options.onStatus || (() => {});
  const timeoutMs = options.timeoutMs ?? 420_000;
  const planFilePath = path.join(session.workDir, "director-plan.json");

  const candidates: Array<{ provider: ConcreteCliAgent; binaryPath: string }> = [];
  if (requested === "auto") {
    candidates.push(...listAvailableAgentClis(options.customAgentBins));
  } else {
    const bin = resolveAgentCliBinary(requested, options.customAgentBins);
    if (!bin) {
      throw new Error(
        `Requested video director CLI "${requested}" was not found in PATH. Install "${requested}" or use --agent auto.`
      );
    }
    candidates.push({ provider: requested, binaryPath: bin });
  }

  if (candidates.length === 0) {
    return null;
  }

  const prompt = buildDirectorPrompt(session);
  const errors: string[] = [];

  for (const candidate of candidates) {
    onStatus(
      `Launching AI Video Director via \`${candidate.provider}\` CLI to explore UI, write script & orchestrate recording...`
    );
    const args = buildAgentCliArgs(candidate.provider, {
      prompt,
      workDir: session.workDir,
      sourceDir: session.sourceContext?.sourceDir,
      model: options.model || undefined,
    });

    const procResult = await runCliProcess(
      candidate.binaryPath,
      args,
      session.workDir,
      timeoutMs,
      onStatus
    );

    const combinedOutput = `${procResult.stdout}\n${procResult.stderr}`.trim();

    // Case 1: The model already invoked `./studio record director-plan.json` during its session!
    const existingRec = session.getLastRecordingResult();
    if (existingRec && fs.existsSync(existingRec.recording.rawVideoPath)) {
      existingRec.storyboard.directedBy = candidate.provider;
      fs.writeFileSync(
        existingRec.storyboardPath,
        JSON.stringify(existingRec.storyboard, null, 2),
        "utf8"
      );
      fs.writeFileSync(
        existingRec.scriptPath,
        renderDirectorScriptMarkdown(existingRec.storyboard),
        "utf8"
      );
      const understanding = session.getVisitedUnderstanding(
        existingRec.storyboard.productName,
        existingRec.storyboard.tagline
      );
      onStatus(
        `\`${candidate.provider}\` Director completed live exploration, script & 1080p Retina recording (${existingRec.storyboard.steps.length} steps).`
      );
      return {
        providerUsed: candidate.provider,
        storyboard: existingRec.storyboard,
        recording: existingRec.recording,
        storyboardPath: existingRec.storyboardPath,
        scriptPath: existingRec.scriptPath,
        understanding,
        agentStdout: procResult.stdout.trim(),
      };
    }

    // Case 2: The model wrote `director-plan.json` on disk; validate & execute recording now
    if (fs.existsSync(planFilePath)) {
      try {
        const rawPlan = JSON.parse(
          fs.readFileSync(planFilePath, "utf8")
        ) as RawModelDirectorPlan;
        const recorded = await session.normalizeAndRecordPlan(
          rawPlan,
          candidate.provider
        );
        const understanding = session.getVisitedUnderstanding(
          recorded.storyboard.productName,
          recorded.storyboard.tagline
        );
        onStatus(
          `\`${candidate.provider}\` Director authored plan (${recorded.storyboard.steps.length} steps) — 1080p Retina master recorded.`
        );
        return {
          providerUsed: candidate.provider,
          storyboard: recorded.storyboard,
          recording: recorded.recording,
          storyboardPath: recorded.storyboardPath,
          scriptPath: recorded.scriptPath,
          understanding,
          agentStdout: procResult.stdout.trim(),
        };
      } catch (planErr) {
        errors.push(
          `${candidate.provider} wrote invalid director-plan.json: ${
            planErr instanceof Error ? planErr.message : String(planErr)
          }`
        );
      }
    } else if (QUOTA_OR_AUTH_FAILURE_PATTERN.test(combinedOutput)) {
      const firstLine = combinedOutput.split(/\r?\n/)[0]?.slice(0, 140) || "quota/auth limit";
      onStatus(`\`${candidate.provider}\` reported quota/auth limit (${firstLine}) — trying next available CLI...`);
      errors.push(`${candidate.provider}: ${firstLine}`);
    } else {
      errors.push(
        `${candidate.provider} exited (${procResult.exitCode}) without producing director-plan.json: ${combinedOutput.slice(0, 220)}`
      );
    }

    // If user explicitly requested a single provider (not `auto`), surface the error clearly
    if (requested !== "auto") {
      throw new Error(
        `Model director "${requested}" did not complete recording: ${errors.join("; ")}`
      );
    }
  }

  onStatus(
    `All CLI agents unavailable (${errors.join(" | ")}) — falling back to built-in heuristic director.`
  );
  return null;
}
