import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { launchBrowser } from "./browser.js";
import { renderStudioMasterVideo } from "./studio-compositor.js";
import type {
  BoundingRect,
  DemoStoryboard,
  RecordedCameraKeyframe,
  StepExecutionTelemetry,
  StoryboardStep,
} from "./types.js";

/**
 * Injected into every page navigation to render:
 * - A crisp macOS-style pointer cursor with subtle click ripple
 * - Optional lower-third caption pill (disabled by default for clean UI recordings)
 * - Inner-container-aware smooth scroll helper (supports slide-over drawers & SPA overflow panes)
 */
function buildStudioOverlayInitScript(showCursor: boolean, showCaptions: boolean): string {
  return `
(() => {
  const ensureOverlay = () => {
    const docEl = document.documentElement;
    if (!docEl || !document.body) return;
    if (document.getElementById("__stk_overlay_root")) return;

    const root = document.createElement("div");
    root.id = "__stk_overlay_root";
    root.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Inter',sans-serif;";

    const style = document.createElement("style");
    style.textContent = \`
      @keyframes __stk_ripple_anim {
        0% { transform: translate(-50%, -50%) scale(0.3); opacity: 0.85; }
        100% { transform: translate(-50%, -50%) scale(2.2); opacity: 0; }
      }
      #__stk_cursor {
        position: fixed;
        top: 0;
        left: 0;
        width: 24px;
        height: 24px;
        transform: translate(920px, 240px);
        will-change: transform;
        filter: drop-shadow(0 3px 8px rgba(15, 23, 42, 0.34));
        display: ${showCursor ? "block" : "none"};
        z-index: 2147483647;
      }
      #__stk_caption {
        position: fixed;
        left: 50%;
        bottom: 24px;
        transform: translateX(-50%) translateY(14px);
        opacity: 0;
        transition: opacity 260ms ease, transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
        background: rgba(11, 17, 32, 0.88);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.22);
        border-radius: 12px;
        padding: 10px 20px;
        max-width: 72%;
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.34);
        text-align: center;
        display: ${showCaptions ? "block" : "none"};
      }
      #__stk_caption.visible {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
      #__stk_caption_title {
        font-size: 15px;
        font-weight: 600;
        color: #ffffff;
        line-height: 1.25;
      }
      #__stk_caption_sub {
        margin-top: 3px;
        font-size: 12.5px;
        color: #cbd5e1;
        line-height: 1.35;
      }
    \`;
    root.appendChild(style);

    const cursor = document.createElement("div");
    cursor.id = "__stk_cursor";
    cursor.innerHTML = \`
      <svg viewBox="0 0 28 28" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
        <path d="M5 3L21.5 14.2L14 15.8L10.6 23L5 3Z" fill="#0f172a" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>
      </svg>
    \`;
    root.appendChild(cursor);

    const caption = document.createElement("div");
    caption.id = "__stk_caption";
    caption.innerHTML = '<div id="__stk_caption_title"></div><div id="__stk_caption_sub"></div>';
    root.appendChild(caption);

    docEl.appendChild(root);

    const findBestScrollContainer = () => {
      const isVisible = (el) => {
        const st = window.getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 160 && r.height > 140;
      };
      const isScrollable = (el) => {
        if (!isVisible(el)) return false;
        const st = window.getComputedStyle(el);
        return (st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 60;
      };
      // 1. Prioritize any open slide-over inspector drawer or modal dialog
      const overlays = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0')).filter(isVisible);
      for (const ov of overlays) {
        if (isScrollable(ov)) return ov;
        const inner = Array.from(ov.querySelectorAll("div, section, article")).filter(isScrollable);
        if (inner.length > 0) {
          inner.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
          return inner[0];
        }
      }
      // 2. Check main workspace scrollable pane
      const mainCandidates = Array.from(document.querySelectorAll("main, main div, section")).filter(isScrollable);
      if (mainCandidates.length > 0) {
        mainCandidates.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
        return mainCandidates[0];
      }
      return null;
    };

    window.__stkStudio = {
      moveCursor(x, y) {
        const c = document.getElementById("__stk_cursor");
        if (c) {
          const clampedX = Math.max(6, Math.min(window.innerWidth - 28, Math.round(x)));
          const clampedY = Math.max(6, Math.min(window.innerHeight - 28, Math.round(y)));
          c.style.transform = "translate(" + clampedX + "px, " + clampedY + "px)";
        }
      },
      pulseClick(x, y) {
        const r = document.createElement("div");
        r.style.cssText =
          "position:fixed;left:" + Math.round(x) + "px;top:" + Math.round(y) +
          "px;width:20px;height:20px;border-radius:50%;border:2px solid rgba(99,102,241,0.9);background:rgba(99,102,241,0.18);" +
          "animation:__stk_ripple_anim 420ms ease-out forwards;pointer-events:none;";
        root.appendChild(r);
        setTimeout(() => r.remove(), 450);
      },
      setCaption(title, subtitle) {
        const cap = document.getElementById("__stk_caption");
        const t = document.getElementById("__stk_caption_title");
        const s = document.getElementById("__stk_caption_sub");
        if (!cap || !t || !s) return;
        if (!title) {
          cap.classList.remove("visible");
          return;
        }
        t.textContent = title;
        s.textContent = subtitle || "";
        s.style.display = subtitle ? "block" : "none";
        cap.classList.add("visible");
      },
      smoothScrollTo(targetY, durationMs) {
        return new Promise((resolve) => {
          const container = findBestScrollContainer();
          const startY = container ? container.scrollTop : window.scrollY;
          const maxScroll = container
            ? Math.max(0, container.scrollHeight - container.clientHeight)
            : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          const clampedTarget = targetY === 0 ? 0 : Math.min(targetY, maxScroll);
          const delta = clampedTarget - startY;
          if (Math.abs(delta) < 4) {
            resolve();
            return;
          }
          const dur = Math.max(240, durationMs || 950);
          const start = Date.now();
          const timer = setInterval(() => {
            const p = Math.min(1, (Date.now() - start) / dur);
            const ease = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
            const nextPos = startY + delta * ease;
            if (container) {
              container.scrollTop = nextPos;
            } else {
              window.scrollTo(0, nextPos);
            }
            if (p >= 1) {
              clearInterval(timer);
              resolve();
            }
          }, 20);
        });
      }
    };
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureOverlay);
  } else {
    ensureOverlay();
  }
  setInterval(ensureOverlay, 250);
})();
`;
}

interface CursorState {
  x: number;
  y: number;
}

async function syncVisualCursor(page: Page, x: number, y: number): Promise<void> {
  await page
    .evaluate(
      ({ cx, cy }) => {
        const api = (window as unknown as { __stkStudio?: { moveCursor: (x: number, y: number) => void } })
          .__stkStudio;
        api?.moveCursor(cx, cy);
      },
      { cx: x, cy: y }
    )
    .catch(() => {});
}

async function glideCursorTo(
  page: Page,
  cursor: CursorState,
  targetX: number,
  targetY: number,
  durationMs = 320
): Promise<void> {
  const startX = cursor.x;
  const startY = cursor.y;
  const dist = Math.hypot(targetX - startX, targetY - startY);
  if (dist < 6) {
    cursor.x = targetX;
    cursor.y = targetY;
    await page.mouse.move(targetX, targetY).catch(() => {});
    await syncVisualCursor(page, targetX, targetY);
    return;
  }

  const steps = Math.max(8, Math.min(16, Math.round(durationMs / 22)));
  const stepDelay = Math.max(14, Math.round(durationMs / steps));
  // Slight natural arc perpendicular to travel vector so pointer motion feels human
  const arcOffset = Math.min(18, dist * 0.04);

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const arc = Math.sin(Math.PI * t) * arcOffset;
    const nx = startX + (targetX - startX) * ease;
    const ny = startY + (targetY - startY) * ease - arc;
    await page.mouse.move(nx, ny).catch(() => {});
    await syncVisualCursor(page, nx, ny);
    await page.waitForTimeout(stepDelay);
  }
  cursor.x = targetX;
  cursor.y = targetY;
}

async function pulseCursorClick(page: Page, x: number, y: number): Promise<void> {
  await page
    .evaluate(
      ({ cx, cy }) => {
        const api = (window as unknown as { __stkStudio?: { pulseClick: (x: number, y: number) => void } })
          .__stkStudio;
        api?.pulseClick(cx, cy);
      },
      { cx: x, cy: y }
    )
    .catch(() => {});
}

async function isViewShowingLoadingState(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      const mainTxt = document.querySelector("main")?.textContent || document.body?.textContent || "";
      return /\bLoading\s+[^.!?\n]{2,75}(?:\.\.\.|…)/i.test(mainTxt);
    })
    .catch(() => false);
}

async function waitUntilViewSettled(page: Page, maxWaitMs = 8_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  let cleanCount = 0;
  while (Date.now() < deadline) {
    if (!(await isViewShowingLoadingState(page))) {
      cleanCount++;
      if (cleanCount >= 2) return;
      await page.waitForTimeout(180);
    } else {
      cleanCount = 0;
      await page.waitForTimeout(200);
    }
  }
}

async function dismissActiveModalIfObscuring(
  page: Page,
  cursor: CursorState,
  targetSelector?: string
): Promise<void> {
  if (targetSelector && /\[role="dialog"\]|\.fixed\.inset-0/i.test(targetSelector)) return;
  const hasBackdrop = (await page
    .evaluate(
      `(() => {
        const overlays = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0'));
        return overlays.some((el) => {
          const st = window.getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > window.innerWidth * 0.35 && r.height > window.innerHeight * 0.25;
        });
      })()`
    )
    .catch(() => false)) as boolean;
  if (!hasBackdrop) return;

  const closeSelectors = [
    'button[aria-label*="close" i]',
    '[role="dialog"] button[aria-label*="close" i]',
    '.fixed.inset-0 button[aria-label*="close" i]',
    '[role="dialog"] button:has-text("Cancel")',
    '.fixed.inset-0 button:has-text("Cancel")',
  ];
  for (const sel of closeSelectors) {
    const loc = page.locator(sel).first();
    if (await loc.isVisible().catch(() => false)) {
      const box = await loc.boundingBox();
      if (box) {
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        await glideCursorTo(page, cursor, cx, cy, 240);
        await pulseCursorClick(page, cx, cy);
      }
      await loc.click({ timeout: 1_500 }).catch(() => {});
      await page.waitForTimeout(260);
      return;
    }
  }

  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(220);
}

async function resolveStepLocator(page: Page, step: StoryboardStep) {
  if (step.selector) {
    const loc = page.locator(step.selector).first();
    if (await loc.isVisible().catch(() => false)) {
      return loc;
    }
  }
  if (step.fallbackText) {
    const byButton = page.getByRole("button", { name: step.fallbackText, exact: false }).first();
    if (await byButton.isVisible().catch(() => false)) return byButton;
    const byLink = page.getByRole("link", { name: step.fallbackText, exact: false }).first();
    if (await byLink.isVisible().catch(() => false)) return byLink;
    const byText = page.getByText(step.fallbackText, { exact: false }).first();
    if (await byText.isVisible().catch(() => false)) return byText;
  }
  return null;
}

async function setPageCaption(page: Page, enabled: boolean, title?: string, subtitle?: string) {
  if (!enabled) return;
  await page
    .evaluate(
      ({ t, s }) => {
        const api = (window as unknown as { __stkStudio?: { setCaption: (a?: string, b?: string) => void } }).__stkStudio;
        api?.setCaption(t, s);
      },
      { t: title, s: subtitle }
    )
    .catch(() => {});
}

interface CapturedFrame {
  filePath: string;
  timestampMs: number;
}

export interface RecordWebStoryboardResult {
  rawVideoPath: string;
  alreadyComposited: boolean;
  auditFilmstripPath: string;
  durationSec: number;
  width: number;
  height: number;
  telemetry: StepExecutionTelemetry[];
  cameraKeyframes: RecordedCameraKeyframe[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

async function resolveFocusBoxOnPage(
  page: Page,
  step: StoryboardStep,
  actionBox: BoundingRect | undefined,
  viewport: { width: number; height: number }
): Promise<{
  focusRect?: BoundingRect;
  spotlightRect?: BoundingRect;
  zoom: number;
}> {
  if (step.focusRegion === "full" || step.zoom === 1) {
    return {
      focusRect: { x: 0, y: 0, width: viewport.width, height: viewport.height },
      zoom: 1.0,
    };
  }

  let rect: BoundingRect | undefined = step.focusRect;
  let exactTargetRect: BoundingRect | undefined;

  if (!rect && step.focusSelector) {
    const loc = page.locator(step.focusSelector).first();
    if (await loc.isVisible().catch(() => false)) {
      const box = await loc.boundingBox().catch(() => null);
      if (box && box.width > 8 && box.height > 8) {
        exactTargetRect = box;
        rect = box;
      }
    }
  }

  if (!rect && step.focusText) {
    const found = (await page
      .evaluate(
        ({ query }) => {
          function isVisible(el: Element) {
            const st = window.getComputedStyle(el);
            if (
              st.display === "none" ||
              st.visibility === "hidden" ||
              parseFloat(st.opacity || "1") === 0
            ) {
              return false;
            }
            const r = el.getBoundingClientRect();
            return r.width > 12 && r.height > 12;
          }
          const needle = query.toLowerCase().trim();
          const candidates = Array.from(
            document.querySelectorAll(
              "h1, h2, h3, h4, section, article, [role='dialog'], tr, button, div, span"
            )
          ).filter(isVisible);

          let bestMatch: Element | null = null;
          let bestLen = Infinity;
          for (const el of candidates) {
            const txt = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
            if (txt.includes(needle) && txt.length < bestLen) {
              bestLen = txt.length;
              bestMatch = el;
            }
          }
          if (!bestMatch) return null;
          const exact = bestMatch.getBoundingClientRect();
          // Climb to nearest meaningful semantic container so we frame the full proof card/panel
          let card: Element | null = bestMatch;
          while (card && card !== document.body) {
            const r = card.getBoundingClientRect();
            if (r.width >= 280 && r.height >= 84 && r.width <= window.innerWidth * 0.94) {
              return {
                container: { x: r.x, y: r.y, width: r.width, height: r.height },
                exact: { x: exact.x, y: exact.y, width: exact.width, height: exact.height },
              };
            }
            card = card.parentElement;
          }
          return {
            container: { x: exact.x, y: exact.y, width: exact.width, height: exact.height },
            exact: { x: exact.x, y: exact.y, width: exact.width, height: exact.height },
          };
        },
        { query: step.focusText }
      )
      .catch(() => null)) as { container: BoundingRect; exact: BoundingRect } | null;

    if (found) {
      rect = found.container;
      exactTargetRect = found.exact;
    }
  }

  if (!rect && step.focusRegion) {
    const regionRect = (await page
      .evaluate(
        ({ region, isScrollAction, scrollTargetY }) => {
          function isVisible(el: Element) {
            const st = window.getComputedStyle(el);
            if (
              st.display === "none" ||
              st.visibility === "hidden" ||
              parseFloat(st.opacity || "1") === 0
            ) {
              return false;
            }
            const r = el.getBoundingClientRect();
            return r.width > 40 && r.height > 40;
          }
          const W = window.innerWidth;
          const H = window.innerHeight;

          if (region === "drawer" || region === "modal") {
            const dialogs = Array.from(
              document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0 > div')
            ).filter((el) => {
              if (!isVisible(el)) return false;
              const r = el.getBoundingClientRect();
              return r.width >= 280 && r.width <= W * 0.92 && r.height >= 160;
            });
            if (dialogs.length > 0) {
              const r = dialogs[dialogs.length - 1].getBoundingClientRect();
              if (region === "drawer" && r.height > H * 0.78) {
                const bandH = Math.round(H * 0.64);
                const bandY = isScrollAction && (scrollTargetY || 0) > 120
                  ? Math.round(H * 0.24)
                  : Math.round(H * 0.04);
                return { x: r.x, y: bandY, width: r.width, height: bandH };
              }
              return { x: r.x, y: r.y, width: r.width, height: r.height };
            }
          }

          if (region === "top_band") {
            const main = document.querySelector("main, [role='main']");
            const mr = main ? main.getBoundingClientRect() : { x: 220, y: 0, width: W - 220, height: H };
            return { x: mr.x, y: 40, width: mr.width, height: Math.round(H * 0.44) };
          }
          if (region === "main") {
            const main = document.querySelector("main, [role='main']");
            if (main && isVisible(main)) {
              const r = main.getBoundingClientRect();
              return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, H) };
            }
          }
          if (region === "sidebar") {
            const nav = document.querySelector("aside, nav");
            if (nav && isVisible(nav)) {
              const r = nav.getBoundingClientRect();
              return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, H) };
            }
          }
          if (region === "center") {
            return { x: W * 0.18, y: H * 0.15, width: W * 0.64, height: H * 0.68 };
          }
          return null;
        },
        {
          region: step.focusRegion,
          isScrollAction: step.action === "scroll",
          scrollTargetY: step.scrollY ?? 0,
        }
      )
      .catch(() => null)) as BoundingRect | null;
    if (regionRect) {
      rect = regionRect;
    }
  }

  if (!rect && step.zoom && step.zoom > 1.04 && actionBox) {
    rect = actionBox;
    exactTargetRect = actionBox;
  }

  let zoom = step.zoom ?? 1.0;
  if (!step.zoom && rect) {
    // Compute natural Screen-Studio-style framing zoom based on target rect dimensions
    const fitW = (viewport.width * 0.84) / Math.max(360, rect.width);
    const fitH = (viewport.height * 0.82) / Math.max(240, rect.height);
    zoom = Number(clamp(Math.min(fitW, fitH), 1.18, 1.68).toFixed(2));
  } else {
    zoom = clamp(zoom, 1.0, 1.88);
  }

  const spotlightRect = step.spotlight
    ? exactTargetRect || actionBox || rect
    : undefined;

  return { focusRect: rect, spotlightRect, zoom };
}

/**
 * Records a 2x Retina guided product tour (2880x1800) with live optical camera
 * bounding-box tracking, human-eased cursor glides, virtual-clock loading compression,
 * and composites the final 1920x1080 Studio Master MP4 + 12-panel audit filmstrip.
 */
export async function recordWebStoryboard(
  storyboard: DemoStoryboard,
  outputDir: string,
  channel = "chrome"
): Promise<RecordWebStoryboardResult> {
  const framesDir = path.join(outputDir, "raw-frames");
  fs.mkdirSync(framesDir, { recursive: true });
  const rawVideoPath = path.join(outputDir, "studio-master.mp4");
  const auditFilmstripPath = path.join(outputDir, "audit-filmstrip.png");

  const browser = await launchBrowser({ headless: true, channel });
  const frames: CapturedFrame[] = [];
  const cameraKeyframes: RecordedCameraKeyframe[] = [];
  const telemetry: StepExecutionTelemetry[] = [];

  let frameCounter = 0;
  let pausedDurationMs = 0;
  let isCapturePaused = false;
  const recordingEpochMs = Date.now();
  const virtualElapsedMs = () => Math.max(0, Date.now() - recordingEpochMs - pausedDurationMs);

  let activeSceneBadge = "";
  let activeSceneHeadline = "";
  let activeSceneTag = "";

  const captureExplicitFrame = async (page: Page) => {
    const framePath = path.join(framesDir, `frame-${String(++frameCounter).padStart(5, "0")}.jpg`);
    await page.screenshot({ path: framePath, type: "jpeg", quality: 96, scale: "device" });
    frames.push({ filePath: framePath, timestampMs: virtualElapsedMs() });
  };

  try {
    const hasStorageState =
      storyboard.authStorageStatePath && fs.existsSync(storyboard.authStorageStatePath);
    const context = await browser.newContext({
      viewport: storyboard.viewport,
      deviceScaleFactor: 2,
      ...(hasStorageState ? { storageState: storyboard.authStorageStatePath } : {}),
    });

    await context.addInitScript(
      buildStudioOverlayInitScript(storyboard.showCursor, storyboard.showCaptions)
    );

    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await page.setViewportSize(storyboard.viewport);

    const cursor: CursorState = {
      x: Math.round(storyboard.viewport.width * 0.66),
      y: Math.round(storyboard.viewport.height * 0.28),
    };

    const recordStepKeyframe = async (
      step: StoryboardStep,
      stepStartMs: number,
      stepEndMs: number,
      actionBox?: BoundingRect
    ) => {
      if (step.sceneBadge !== undefined) activeSceneBadge = step.sceneBadge;
      if (step.sceneHeadline !== undefined) activeSceneHeadline = step.sceneHeadline;
      if (step.sceneTag !== undefined) activeSceneTag = step.sceneTag;
      if (!activeSceneHeadline && step.captionTitle) {
        activeSceneHeadline = step.captionSubtitle
          ? `${step.captionTitle} — ${step.captionSubtitle}`
          : step.captionTitle;
      }

      const cam = await resolveFocusBoxOnPage(page, step, actionBox, storyboard.viewport);
      if (step.clearZoomAfter && stepEndMs - stepStartMs > 1200) {
        const unzoomAt = stepEndMs - 520;
        cameraKeyframes.push({
          stepId: step.id,
          startMs: stepStartMs,
          endMs: unzoomAt,
          zoom: cam.zoom,
          focusRect: cam.focusRect,
          spotlightRect: cam.spotlightRect,
          sceneBadge: activeSceneBadge,
          sceneHeadline: activeSceneHeadline,
          sceneTag: activeSceneTag,
          chapterCard: step.chapterCard,
        });
        cameraKeyframes.push({
          stepId: `${step.id}-unzoom`,
          startMs: unzoomAt,
          endMs: stepEndMs,
          zoom: 1.0,
          focusRect: {
            x: 0,
            y: 0,
            width: storyboard.viewport.width,
            height: storyboard.viewport.height,
          },
          sceneBadge: activeSceneBadge,
          sceneHeadline: activeSceneHeadline,
          sceneTag: activeSceneTag,
        });
      } else {
        cameraKeyframes.push({
          stepId: step.id,
          startMs: stepStartMs,
          endMs: stepEndMs,
          zoom: cam.zoom,
          focusRect: cam.focusRect,
          spotlightRect: cam.spotlightRect,
          sceneBadge: activeSceneBadge,
          sceneHeadline: activeSceneHeadline,
          sceneTag: activeSceneTag,
          chapterCard: step.chapterCard,
        });
      }
    };

    // Pre-load the opening screen BEFORE starting CDP screencast so frame 1 is guaranteed
    // to be 2x Retina, fully hydrated, and at exact target viewport dimensions.
    let startIndex = 0;
    const firstStep = storyboard.steps[0];
    if (firstStep && firstStep.action === "goto" && firstStep.url) {
      const pauseStart = Date.now();
      await page.goto(firstStep.url, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
      await waitUntilViewSettled(page, 6_000);
      await page.waitForTimeout(220);
      pausedDurationMs += Date.now() - pauseStart;

      await syncVisualCursor(page, cursor.x, cursor.y);
      if (firstStep.captionTitle) {
        await setPageCaption(page, storyboard.showCaptions, firstStep.captionTitle, firstStep.captionSubtitle);
      }
      await captureExplicitFrame(page);
      startIndex = 1;
    }

    const cdp = await context.newCDPSession(page);
    cdp.on("Page.screencastFrame", async (event) => {
      if (!isCapturePaused) {
        const idx = ++frameCounter;
        const framePath = path.join(framesDir, `frame-${String(idx).padStart(5, "0")}.jpg`);
        try {
          fs.writeFileSync(framePath, Buffer.from(event.data, "base64"));
          frames.push({
            filePath: framePath,
            timestampMs: virtualElapsedMs(),
          });
        } catch {
          // Ignore transient write errors during shutdown
        }
      }
      await cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => {});
    });

    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 95,
      maxWidth: storyboard.viewport.width * 2,
      maxHeight: storyboard.viewport.height * 2,
      everyNthFrame: 1,
    });

    if (startIndex === 1 && firstStep) {
      const sStart = virtualElapsedMs();
      await page.waitForTimeout(firstStep.durationMs);
      await captureExplicitFrame(page);
      const sEnd = virtualElapsedMs();
      await recordStepKeyframe(firstStep, sStart, sEnd);
      telemetry.push({
        stepId: firstStep.id,
        action: firstStep.action,
        succeeded: true,
        detail: `Loaded ${firstStep.url}`,
        startMs: sStart,
        endMs: sEnd,
      });
    }

    for (let sIdx = startIndex; sIdx < storyboard.steps.length; sIdx++) {
      const step = storyboard.steps[sIdx];
      const stepStartMs = virtualElapsedMs();
      let succeeded = true;
      let detail = "";
      let resolvedActionBox: BoundingRect | undefined;

      if (step.action === "goto" && step.url) {
        const pauseStart = Date.now();
        isCapturePaused = true;
        await page.goto(step.url, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
        await waitUntilViewSettled(page, 5_000);
        await page.waitForTimeout(180);
        pausedDurationMs += Date.now() - pauseStart;
        isCapturePaused = false;
        await syncVisualCursor(page, cursor.x, cursor.y);
        if (step.captionTitle) {
          await setPageCaption(page, storyboard.showCaptions, step.captionTitle, step.captionSubtitle);
        }
        await captureExplicitFrame(page);
        await page.waitForTimeout(step.durationMs);
        detail = `Navigated to ${step.url}`;
      } else if (step.action === "click" || step.action === "hover" || step.action === "highlight") {
        if (step.action === "click") {
          await dismissActiveModalIfObscuring(page, cursor, step.selector);
        }
        const loc = await resolveStepLocator(page, step);
        if (loc) {
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          const box = await loc.boundingBox();
          if (box) {
            resolvedActionBox = box;
            const clickX =
              box.width > 420
                ? box.x + Math.min(180, box.width * 0.22)
                : box.x + box.width / 2;
            const clickY = box.y + box.height / 2;

            await glideCursorTo(page, cursor, clickX, clickY, 340);

            if (step.action === "click") {
              await pulseCursorClick(page, clickX, clickY);
              await loc.click({ timeout: 3_500 }).catch(() => {});
              await page.waitForTimeout(140);

              if (await isViewShowingLoadingState(page)) {
                const loadPauseStart = Date.now();
                isCapturePaused = true;
                await waitUntilViewSettled(page, 8_500);
                await page.waitForTimeout(140);
                pausedDurationMs += Date.now() - loadPauseStart;
                isCapturePaused = false;
              } else {
                await page.waitForLoadState("networkidle", { timeout: 900 }).catch(() => {});
                await page.waitForTimeout(140);
              }

              if (clickX < 250) {
                await glideCursorTo(
                  page,
                  cursor,
                  Math.round(storyboard.viewport.width * 0.62),
                  Math.max(180, Math.min(460, Math.round(clickY + 24))),
                  240
                );
              }
            }
            detail = `${step.action} on ${step.selector || step.fallbackText}`;
          } else {
            succeeded = false;
            detail = `Target had no visible bounding box: ${step.selector || step.fallbackText}`;
          }
        } else {
          succeeded = false;
          detail = `Locator not visible: ${step.selector || step.fallbackText}`;
        }
        if (step.captionTitle) {
          await setPageCaption(page, storyboard.showCaptions, step.captionTitle, step.captionSubtitle);
        }
        await captureExplicitFrame(page);
        const holdStart = virtualElapsedMs();
        await page.waitForTimeout(step.durationMs);
        await captureExplicitFrame(page);
        const stepEndMs = virtualElapsedMs();
        await recordStepKeyframe(step, Math.min(stepStartMs, holdStart), stepEndMs, resolvedActionBox);
        telemetry.push({
          stepId: step.id,
          action: step.action,
          succeeded,
          detail,
          startMs: stepStartMs,
          endMs: stepEndMs,
          resolvedBox: resolvedActionBox,
        });
        continue;
      } else if (step.action === "type") {
        const loc = await resolveStepLocator(page, step);
        if (step.captionTitle) {
          await setPageCaption(page, storyboard.showCaptions, step.captionTitle, step.captionSubtitle);
        }
        if (loc) {
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          const box = await loc.boundingBox();
          if (box) {
            resolvedActionBox = box;
            const cx = box.x + Math.min(box.width * 0.28, 76);
            const cy = box.y + box.height / 2;
            await glideCursorTo(page, cursor, cx, cy, 300);
            await pulseCursorClick(page, cx, cy);
            await loc.click().catch(() => {});

            const parkX = Math.min(storyboard.viewport.width - 60, box.x + Math.min(box.width + 24, 340));
            const parkY = Math.min(storyboard.viewport.height - 80, box.y + box.height + 18);
            await glideCursorTo(page, cursor, parkX, parkY, 200);
          } else {
            await loc.click().catch(() => {});
          }
          await loc.fill("").catch(() => {});
          if (step.text) {
            await page.keyboard.type(step.text, { delay: 42 });
          }
          await captureExplicitFrame(page);
          detail = `Typed "${step.text || ""}" into ${step.selector || step.fallbackText}`;
        } else {
          succeeded = false;
          detail = `Input not visible: ${step.selector || step.fallbackText}`;
        }
        await page.waitForTimeout(step.durationMs);
        if (step.clearAfterType && loc) {
          await loc.fill("").catch(() => {});
          await page.waitForTimeout(300);
          await captureExplicitFrame(page);
        }
      } else if (step.action === "scroll") {
        if (step.captionTitle) {
          await setPageCaption(page, storyboard.showCaptions, step.captionTitle, step.captionSubtitle);
        }
        const scrollPaneX = Math.round(storyboard.viewport.width * 0.72);
        const scrollPaneY = Math.round(storyboard.viewport.height * 0.44);
        await glideCursorTo(page, cursor, scrollPaneX, scrollPaneY, 220);

        const targetY = step.scrollY ?? 450;
        const scrollDur = Math.min(1150, Math.max(520, step.durationMs - 380));
        await page
          .evaluate(
            ({ y, dur }) => {
              const api = (window as unknown as {
                __stkStudio?: { smoothScrollTo: (y: number, dur: number) => Promise<void> };
              }).__stkStudio;
              return api ? api.smoothScrollTo(y, dur) : window.scrollTo(0, y);
            },
            { y: targetY, dur: scrollDur }
          )
          .catch(() => {});
        await captureExplicitFrame(page);
        await page.waitForTimeout(Math.max(300, step.durationMs - scrollDur));
        detail = `Scrolled to Y=${targetY}`;
      } else if (step.action === "press") {
        const key = step.pressKey || step.text || "Escape";
        await page.keyboard.press(key).catch(() => {});
        await page.waitForTimeout(Math.max(240, step.durationMs));
        await captureExplicitFrame(page);
        detail = `Pressed ${key}`;
      } else if (step.action === "close_overlay") {
        await dismissActiveModalIfObscuring(page, cursor);
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(Math.max(240, step.durationMs));
        await captureExplicitFrame(page);
        detail = "Closed active overlay/drawer";
      } else if (step.action === "wait") {
        if (step.captionTitle) {
          await setPageCaption(page, storyboard.showCaptions, step.captionTitle, step.captionSubtitle);
        }
        await captureExplicitFrame(page);
        await page.waitForTimeout(step.durationMs);
        detail = `Held view for ${step.durationMs}ms`;
      }

      await captureExplicitFrame(page);
      const stepEndMs = virtualElapsedMs();
      await recordStepKeyframe(step, stepStartMs, stepEndMs, resolvedActionBox);
      telemetry.push({
        stepId: step.id,
        action: step.action,
        succeeded,
        detail,
        startMs: stepStartMs,
        endMs: stepEndMs,
        resolvedBox: resolvedActionBox,
      });
    }

    await captureExplicitFrame(page);
    await cdp.send("Page.stopScreencast").catch(() => {});
    await context.close();
  } finally {
    await browser.close();
  }

  if (frames.length === 0) {
    throw new Error("No video frames were captured during product recording.");
  }

  const totalRecordingDurationMs = Math.max(
    1500,
    (frames[frames.length - 1]?.timestampMs ?? 1500) - (frames[0]?.timestampMs ?? 0) + 450
  );

  const composited = await renderStudioMasterVideo({
    storyboard,
    frames,
    cameraKeyframes,
    totalRecordingDurationMs,
    outputMasterMp4Path: rawVideoPath,
    auditFilmstripPath,
    fps: 30,
    channel,
  });

  fs.rmSync(framesDir, { recursive: true, force: true });

  return {
    rawVideoPath: composited.masterMp4Path,
    alreadyComposited: true,
    auditFilmstripPath,
    durationSec: composited.durationSec,
    width: composited.width,
    height: composited.height,
    telemetry,
    cameraKeyframes,
  };
}
