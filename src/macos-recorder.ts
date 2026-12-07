import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { renderProductBriefMarkdown } from "./explorer.js";
import type { ProductUnderstanding } from "./types.js";

const execFileAsync = promisify(execFile);

export interface MacWindowInfo {
  appName: string;
  windowTitle: string;
  x: number;
  y: number;
  width: number;
  height: number;
  uiElements: string[];
}

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Inspects a running native macOS application window using AppleScript & System Events Accessibility.
 */
export async function inspectMacOsApp(appName: string): Promise<MacWindowInfo> {
  const safeName = escapeAppleScriptString(appName);
  const script = `
    tell application "${safeName}" to activate
    delay 0.5
    tell application "System Events"
      tell process "${safeName}"
        set frontmost to true
        if (count of windows) is 0 then
          error "No open window found for ${safeName}"
        end if
        set w to front window
        set wTitle to name of w
        set {wx, wy} to position of w
        set {ww, wh} to size of w
        set uiLabels to {}
        try
          repeat with b in (buttons of w)
            try
              set lbl to name of b
              if lbl is not missing value and lbl is not "" then set end of uiLabels to ("button:" & lbl)
            end try
          end repeat
        end try
        try
          repeat with st in (static texts of w)
            try
              set lbl to value of st
              if lbl is not missing value and lbl is not "" then set end of uiLabels to ("text:" & lbl)
            end try
          end repeat
        end try
        set AppleScript's text item delimiters to "||"
        return (wTitle & ":::" & wx & "," & wy & "," & ww & "," & wh & ":::" & (uiLabels as string))
      end tell
    end tell
  `;

  try {
    const { stdout } = await execFileAsync("osascript", ["-e", script], { timeout: 15_000 });
    const [windowTitle = appName, boundsRaw = "0,0,1280,800", elementsRaw = ""] = stdout
      .trim()
      .split(":::");
    const [x, y, width, height] = boundsRaw.split(",").map((n) => Math.max(0, Math.round(Number(n) || 0)));
    const uiElements = elementsRaw
      .split("||")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 40);

    return {
      appName,
      windowTitle,
      x,
      y,
      width: width || 1280,
      height: height || 800,
      uiElements,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Unable to inspect native macOS app "${appName}": ${msg}\n` +
        `Tip: Make sure "${appName}" is open, and grant Terminal / Copilot Accessibility & Screen Recording permissions in System Settings > Privacy & Security.`
    );
  }
}

export async function exploreAndRecordMacOsApp(options: {
  appName: string;
  outputDir: string;
  durationSec?: number;
  clickButtonLabels?: string[];
}): Promise<{ understanding: ProductUnderstanding; rawVideoPath: string }> {
  const durationSec = Math.max(3, Math.min(120, options.durationSec ?? 12));
  fs.mkdirSync(options.outputDir, { recursive: true });
  const screensDir = path.join(options.outputDir, "screens");
  fs.mkdirSync(screensDir, { recursive: true });

  const info = await inspectMacOsApp(options.appName);
  const region = `${info.x},${info.y},${info.width},${info.height}`;
  const screenshotPath = path.join(screensDir, "screen-01.png");
  const rawVideoPath = path.join(options.outputDir, "raw-macos.mov");

  // Capture initial window screenshot
  await execFileAsync("screencapture", ["-x", "-R", region, screenshotPath], {
    timeout: 10_000,
  }).catch(() => {});

  // Start native macOS region screen recording in parallel with optional automated UI button clicks
  const recordPromise = execFileAsync(
    "screencapture",
    ["-x", "-v", "-R", region, "-V", String(durationSec), rawVideoPath],
    { timeout: (durationSec + 15) * 1000 }
  );

  if (options.clickButtonLabels && options.clickButtonLabels.length > 0) {
    const safeName = escapeAppleScriptString(options.appName);
    const delayEach = Math.max(1, Math.floor((durationSec - 2) / options.clickButtonLabels.length));
    for (const btnLabel of options.clickButtonLabels) {
      await new Promise((r) => setTimeout(r, delayEach * 1000));
      const safeBtn = escapeAppleScriptString(btnLabel);
      await execFileAsync("osascript", [
        "-e",
        `tell application "System Events" to tell process "${safeName}" to click button "${safeBtn}" of front window`,
      ]).catch(() => {});
    }
  }

  await recordPromise;

  const understanding: ProductUnderstanding = {
    productName: options.appName,
    tagline: info.windowTitle || `${options.appName} macOS Application`,
    targetType: "macos_app",
    targetRef: options.appName,
    screens: [
      {
        id: "screen-01",
        url: `macos://${options.appName}`,
        pathname: "/",
        title: info.windowTitle,
        heroHeading: info.windowTitle || options.appName,
        headings: info.uiElements
          .filter((e) => e.startsWith("text:"))
          .map((e) => e.slice(5))
          .slice(0, 8),
        summary: `Native macOS window "${info.windowTitle}" (${info.width}x${info.height}) with ${info.uiElements.length} discovered accessibility elements.`,
        keyElements: info.uiElements.slice(0, 12),
        controls: info.uiElements
          .filter((e) => e.startsWith("button:"))
          .map((e, idx) => ({
            ref: `m${idx + 1}`,
            role: "button",
            label: e.slice(7),
            selector: e.slice(7),
            href: "",
            inputType: "",
            isSafeToExplore: true,
          })),
        screenshotPath,
        scrollHeight: info.height,
        viewportHeight: info.height,
      },
    ],
    inferredFeatures: info.uiElements.slice(0, 8),
    marketingBullets: [
      `**${options.appName}** — Native macOS experience captured directly from window "${info.windowTitle}".`,
    ],
    generatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(options.outputDir, "product-understanding.json"),
    JSON.stringify(understanding, null, 2),
    "utf8"
  );
  fs.writeFileSync(
    path.join(options.outputDir, "product-brief.md"),
    renderProductBriefMarkdown(understanding),
    "utf8"
  );

  return { understanding, rawVideoPath };
}
