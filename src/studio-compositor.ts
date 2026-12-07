import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { launchBrowser } from "./browser.js";
import type {
  DemoStoryboard,
  RecordedCameraKeyframe,
  StudioOutroCard,
  StudioTitleCard,
} from "./types.js";

export interface RawCapturedFrame {
  filePath: string;
  timestampMs: number;
}

export interface StudioCompositorInput {
  storyboard: DemoStoryboard;
  frames: RawCapturedFrame[];
  cameraKeyframes: RecordedCameraKeyframe[];
  totalRecordingDurationMs: number;
  outputMasterMp4Path: string;
  auditFilmstripPath?: string;
  fps?: number;
  channel?: string;
}

interface CompositorTimelinePayload {
  width: number;
  height: number;
  fps: number;
  style: "framed" | "clean";
  showStudioHeader: boolean;
  productName: string;
  targetDisplayUrl: string;
  logicalViewport: { width: number; height: number };
  introCard: Required<StudioTitleCard> | null;
  outroCard: Required<StudioOutroCard> | null;
  frames: Array<{ url: string; tMs: number }>;
  cameraKeyframes: RecordedCameraKeyframe[];
  recordingDurationMs: number;
  totalOutputDurationMs: number;
}

function normalizeIntroCard(
  storyboard: DemoStoryboard
): Required<StudioTitleCard> | null {
  if (storyboard.style === "clean" && !storyboard.introCard) {
    return null;
  }
  const custom = storyboard.introCard;
  if (custom) {
    return {
      eyebrow: custom.eyebrow || "PRODUCT WALKTHROUGH",
      title: custom.title || storyboard.productName,
      subtitle: custom.subtitle || storyboard.tagline,
      pillars: (custom.pillars || []).slice(0, 3),
      durationMs: Math.max(1600, Math.min(4500, custom.durationMs ?? 2800)),
    };
  }
  return null;
}

function normalizeOutroCard(
  storyboard: DemoStoryboard
): Required<StudioOutroCard> | null {
  if (!storyboard.outroCard || !(storyboard as { showOutroCard?: boolean }).showOutroCard) {
    return null;
  }
  const c = storyboard.outroCard;
  return {
    eyebrow: c.eyebrow || storyboard.productName.toUpperCase(),
    title: c.title || storyboard.productName,
    subtitle: c.subtitle || storyboard.tagline,
    highlights: (c.highlights || []).slice(0, 3),
    ctaLabel: c.ctaLabel || storyboard.productName,
    durationMs: Math.max(1600, Math.min(4500, c.durationMs ?? 2600)),
  };
}

function formatDisplayUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return rawUrl.replace(/^https?:\/\//, "").slice(0, 48);
  }
}

function buildCompositorHtml(): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; background: #050814; overflow: hidden; }
    canvas { display: block; }
  </style>
</head>
<body>
  <canvas id="stage"></canvas>
  <script>
    function easeInOutCubic(t) {
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    function easeOutCubic(t) {
      return 1 - Math.pow(1 - t, 3);
    }

    function clamp(v, lo, hi) {
      return Math.max(lo, Math.min(hi, v));
    }

    function roundRectPath(ctx, x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    function wrapLines(ctx, text, maxWidth, maxLines) {
      if (!text) return [];
      const words = String(text).trim().split(/\\s+/);
      const lines = [];
      let current = "";
      for (let i = 0; i < words.length; i++) {
        const candidate = current ? current + " " + words[i] : words[i];
        if (ctx.measureText(candidate).width <= maxWidth || !current) {
          current = candidate;
        } else {
          lines.push(current);
          current = words[i];
          if (lines.length >= maxLines - 1) {
            const rest = [current].concat(words.slice(i + 1)).join(" ");
            let trimmed = rest;
            while (trimmed.length > 4 && ctx.measureText(trimmed + "…").width > maxWidth) {
              trimmed = trimmed.slice(0, -1).trim();
            }
            lines.push(rest === trimmed ? trimmed : trimmed + "…");
            return lines;
          }
        }
      }
      if (current) lines.push(current);
      return lines.slice(0, maxLines);
    }

    function drawStudioBackdrop(ctx, W, H) {
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, "#050814");
      bg.addColorStop(0.52, "#0b1122");
      bg.addColorStop(1, "#070b17");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      const glowA = ctx.createRadialGradient(W * 0.22, H * 0.14, 10, W * 0.22, H * 0.14, W * 0.52);
      glowA.addColorStop(0, "rgba(79, 70, 229, 0.20)");
      glowA.addColorStop(1, "rgba(79, 70, 229, 0)");
      ctx.fillStyle = glowA;
      ctx.fillRect(0, 0, W, H);

      const glowB = ctx.createRadialGradient(W * 0.82, H * 0.86, 10, W * 0.82, H * 0.86, W * 0.48);
      glowB.addColorStop(0, "rgba(14, 165, 233, 0.14)");
      glowB.addColorStop(1, "rgba(14, 165, 233, 0)");
      ctx.fillStyle = glowB;
      ctx.fillRect(0, 0, W, H);

      // Subtle architectural grid lines
      ctx.save();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.035)";
      ctx.lineWidth = 1;
      for (let x = 80; x < W; x += 80) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
      }
      for (let y = 80; y < H; y += 80) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawStoryCard(ctx, W, H, card, alpha, progress, isOutro) {
      if (!card || alpha <= 0.005) return;
      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);

      // Subtle entrance lift
      const entrance = easeOutCubic(clamp(progress * 2.6, 0, 1));
      const liftY = (1 - entrance) * 20;

      // Full studio card surface
      drawStudioBackdrop(ctx, W, H);

      const fontStack = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', sans-serif";
      const centerX = W / 2;
      let cursorY = H * (card.pillars?.length || card.highlights?.length ? 0.30 : 0.36) + liftY;

      // Eyebrow pill
      const eyebrow = (card.eyebrow || "").trim();
      if (eyebrow) {
        ctx.font = "700 14px " + fontStack;
        const textW = ctx.measureText(eyebrow.toUpperCase()).width;
        const pillW = textW + 38;
        const pillH = 34;
        roundRectPath(ctx, centerX - pillW / 2, cursorY - 23, pillW, pillH, 17);
        ctx.fillStyle = "rgba(99, 102, 241, 0.16)";
        ctx.fill();
        ctx.strokeStyle = "rgba(129, 140, 248, 0.42)";
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.fillStyle = "#a5b4fc";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(eyebrow.toUpperCase(), centerX, cursorY - 6);
        cursorY += 58;
      }

      // Main Title
      ctx.font = "700 " + (isOutro ? "52px " : "62px ") + fontStack;
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const titleLines = wrapLines(ctx, card.title, W * 0.78, 2);
      for (const line of titleLines) {
        ctx.fillText(line, centerX, cursorY);
        cursorY += isOutro ? 62 : 72;
      }

      // Explanatory Subtitle
      if (card.subtitle) {
        cursorY += 14;
        ctx.font = "400 25px " + fontStack;
        ctx.fillStyle = "#cbd5e1";
        const subLines = wrapLines(ctx, card.subtitle, W * 0.68, 3);
        for (const line of subLines) {
          ctx.fillText(line, centerX, cursorY);
          cursorY += 36;
        }
      }

      // Pillars / Highlights chips (styled as clean capability badges, never numbered like slide agendas)
      const chips = (card.pillars || card.highlights || []).filter(Boolean).slice(0, 3);
      if (chips.length > 0) {
        cursorY += 40;
        ctx.font = "600 17px " + fontStack;
        const chipMetrics = chips.map((label) => {
          const clean = String(label).replace(/^0\\d\\s*[·.-]\\s*/, "").trim();
          const bulleted = "•  " + clean;
          const w = Math.min(480, ctx.measureText(bulleted).width + 44);
          return { text: bulleted, w };
        });
        const gap = 18;
        const totalW = chipMetrics.reduce((acc, c) => acc + c.w, 0) + gap * (chipMetrics.length - 1);
        let startX = centerX - totalW / 2;
        for (const chip of chipMetrics) {
          roundRectPath(ctx, startX, cursorY, chip.w, 48, 12);
          ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
          ctx.fill();
          ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
          ctx.lineWidth = 1.2;
          ctx.stroke();

          ctx.fillStyle = "#e2e8f0";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(chip.text, startX + chip.w / 2, cursorY + 24);
          startX += chip.w + gap;
        }
        cursorY += 72;
      }

      if (isOutro && card.ctaLabel) {
        cursorY += 18;
        ctx.font = "600 16px " + fontStack;
        ctx.fillStyle = "#94a3b8";
        ctx.textAlign = "center";
        ctx.fillText(card.ctaLabel, centerX, cursorY);
      }

      ctx.restore();
    }

    function resolveKeyframeTarget(kf, logicalW, logicalH) {
      let z = clamp(kf && kf.zoom ? kf.zoom : 1.0, 1.0, 1.95);
      let cx = logicalW / 2;
      let cy = logicalH / 2;
      const r = kf && kf.focusRect && kf.focusRect.width > 0 && kf.focusRect.height > 0
        ? kf.focusRect
        : null;
      const sp = kf && kf.spotlightRect && kf.spotlightRect.width > 0 && kf.spotlightRect.height > 0
        ? kf.spotlightRect
        : null;

      if (r && z > 1.01) {
        // Never zoom tighter horizontally than the target container + breathing margin,
        // preventing left/right text slicing on wide workspace tables & pipeline strips
        // while keeping full 1.45x-1.85x zoom on drawers, modals, and cards.
        if (r.width < logicalW * 0.96) {
          const maxFitZoomX = logicalW / Math.min(logicalW, r.width + 32);
          z = clamp(Math.min(z, Math.max(1.0, maxFitZoomX)), 1.0, 1.95);
        }
      }

      const viewW = logicalW / z;
      const viewH = logicalH / z;

      if (r) {
        cx = r.x + r.width / 2;
        if (r.height <= viewH - 24) {
          cy = r.y + r.height / 2;
        } else if (sp && sp.y >= r.y - 20 && sp.y + sp.height <= r.y + r.height + 20) {
          cy = clamp(
            sp.y + sp.height / 2,
            Math.max(viewH / 2, r.y + viewH / 2 - 20),
            Math.min(logicalH - viewH / 2, r.y + r.height - viewH / 2 + 20)
          );
        } else {
          // Tall card/section: frame from its top header downward rather than slicing its title
          cy = r.y + Math.min(r.height / 2, viewH * 0.48);
        }
      }

      cx = clamp(cx, viewW / 2, logicalW - viewW / 2);
      cy = clamp(cy, viewH / 2, logicalH - viewH / 2);
      return { zoom: z, cx, cy, kf };
    }

    function sampleCameraAndNarrative(keyframes, recTimeMs, logicalW, logicalH) {
      if (!keyframes || keyframes.length === 0) {
        return {
          zoom: 1.0,
          cx: logicalW / 2,
          cy: logicalH / 2,
          sceneBadge: "",
          sceneHeadline: "",
          sceneTag: "",
          spotlightRect: null,
          spotlightAlpha: 0,
          chapterCard: null,
          chapterAlpha: 0,
        };
      }

      let activeIdx = 0;
      for (let i = 0; i < keyframes.length; i++) {
        if (recTimeMs >= keyframes[i].startMs) {
          activeIdx = i;
        } else {
          break;
        }
      }

      const currKf = keyframes[activeIdx];
      const prevKf = activeIdx > 0 ? keyframes[activeIdx - 1] : null;
      const targetCurr = resolveKeyframeTarget(currKf, logicalW, logicalH);
      const targetPrev = prevKf
        ? resolveKeyframeTarget(prevKf, logicalW, logicalH)
        : { zoom: 1.0, cx: logicalW / 2, cy: logicalH / 2 };

      const transitionMs = 640;
      const elapsedInStep = Math.max(0, recTimeMs - currKf.startMs);
      const t = prevKf ? easeInOutCubic(clamp(elapsedInStep / transitionMs, 0, 1)) : 1;

      const zoom = targetPrev.zoom + (targetCurr.zoom - targetPrev.zoom) * t;
      const cx = targetPrev.cx + (targetCurr.cx - targetPrev.cx) * t;
      const cy = targetPrev.cy + (targetCurr.cy - targetPrev.cy) * t;

      // Spotlight callout ring fades in smoothly after zoom settles and fades out gently
      let spotlightAlpha = 0;
      if (currKf.spotlightRect) {
        const fadeIn = clamp((elapsedInStep - 260) / 280, 0, 1);
        const fadeOut = clamp((currKf.endMs - recTimeMs) / 300, 0, 1);
        spotlightAlpha = Math.min(fadeIn, fadeOut) * 0.88;
      }

      // Optional mid-video chapter intertitle overlay
      let chapterCard = null;
      let chapterAlpha = 0;
      if (currKf.chapterCard && currKf.chapterCard.title) {
        const chDur = clamp(currKf.chapterCard.durationMs || 1550, 900, 2600);
        if (elapsedInStep <= chDur) {
          chapterCard = currKf.chapterCard;
          const cIn = clamp(elapsedInStep / 240, 0, 1);
          const cOut = clamp((chDur - elapsedInStep) / 280, 0, 1);
          chapterAlpha = Math.min(cIn, cOut);
        }
      }

      return {
        zoom,
        cx,
        cy,
        sceneBadge: currKf.sceneBadge || "",
        sceneHeadline: currKf.sceneHeadline || "",
        sceneTag: currKf.sceneTag || "",
        spotlightRect: currKf.spotlightRect || null,
        spotlightAlpha,
        chapterCard,
        chapterAlpha,
      };
    }

    function drawTopNarrativeBar(ctx, W, state) {
      if (!state.sceneHeadline) return;
      const fontStack = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', sans-serif";
      const barX = 116;
      const barY = 18;
      const barW = W - barX * 2;
      const barH = 66;

      ctx.save();
      roundRectPath(ctx, barX, barY, barW, barH, 16);
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.fill();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      let textStartX = barX + 22;
      const midY = barY + barH / 2;

      if (state.sceneBadge) {
        const badgeText = state.sceneBadge.toUpperCase();
        ctx.font = "700 12.5px " + fontStack;
        const bw = ctx.measureText(badgeText).width + 24;
        roundRectPath(ctx, textStartX, midY - 15, bw, 30, 8);
        ctx.fillStyle = "rgba(79, 70, 229, 0.28)";
        ctx.fill();
        ctx.strokeStyle = "rgba(129, 140, 248, 0.48)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = "#c7d2fe";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, textStartX + bw / 2, midY + 0.5);
        textStartX += bw + 16;
      }

      let rightReservedW = 22;
      if (state.sceneTag) {
        ctx.font = "600 13px " + fontStack;
        const tw = ctx.measureText(state.sceneTag).width + 24;
        const tagX = barX + barW - 20 - tw;
        roundRectPath(ctx, tagX, midY - 15, tw, 30, 8);
        ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
        ctx.fill();
        ctx.strokeStyle = "rgba(52, 211, 153, 0.36)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = "#6ee7b7";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(state.sceneTag, tagX + tw / 2, midY + 0.5);
        rightReservedW = tw + 38;
      }

      const maxHeadlineW = Math.max(240, barX + barW - rightReservedW - textStartX);
      ctx.font = "600 20px " + fontStack;
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const lines = wrapLines(ctx, state.sceneHeadline, maxHeadlineW, 1);
      if (lines[0]) {
        ctx.fillText(lines[0], textStartX, midY + 0.5);
      }
      ctx.restore();
    }

    function drawBrowserFrame(ctx, W, H, payload, img, camState) {
      const logicalW = payload.logicalViewport.width;
      const logicalH = payload.logicalViewport.height;
      const aspect = logicalW / logicalH;

      let vpX = 0;
      let vpY = 0;
      let vpW = W;
      let vpH = H;

      if (payload.style === "framed") {
        const hasHeader = payload.showStudioHeader && Boolean(camState.sceneHeadline);
        const topTop = hasHeader ? 98 : 34;
        const bottomMargin = 22;
        const chromeH = 34;
        const availH = H - topTop - bottomMargin - chromeH;
        const availW = W - 120;
        vpH = Math.min(availH, Math.round(availW / aspect));
        vpW = Math.round(vpH * aspect);
        vpX = Math.round((W - vpW) / 2);
        vpY = topTop + chromeH;

        const winX = vpX;
        const winY = topTop;
        const winW = vpW;
        const winH = vpH + chromeH;

        // Window drop shadow
        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.58)";
        ctx.shadowBlur = 46;
        ctx.shadowOffsetY = 20;
        roundRectPath(ctx, winX, winY, winW, winH, 14);
        ctx.fillStyle = "#0f172a";
        ctx.fill();
        ctx.restore();

        // macOS dark window titlebar
        ctx.save();
        roundRectPath(ctx, winX, winY, winW, winH, 14);
        ctx.clip();

        ctx.fillStyle = "#0f172a";
        ctx.fillRect(winX, winY, winW, chromeH);
        ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(winX, winY + chromeH - 0.5);
        ctx.lineTo(winX + winW, winY + chromeH - 0.5);
        ctx.stroke();

        // Traffic light dots
        const dots = [
          { dx: 18, color: "#ef4444" },
          { dx: 36, color: "#f59e0b" },
          { dx: 54, color: "#10b981" },
        ];
        for (const d of dots) {
          ctx.beginPath();
          ctx.arc(winX + d.dx, winY + chromeH / 2, 5.2, 0, Math.PI * 2);
          ctx.fillStyle = d.color;
          ctx.fill();
        }

        // Centered address/title pill
        const addrText = payload.productName + "  —  " + payload.targetDisplayUrl;
        const fontStack = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', sans-serif";
        ctx.font = "500 12px " + fontStack;
        const pillW = Math.min(460, Math.max(220, ctx.measureText(addrText).width + 36));
        roundRectPath(ctx, winX + (winW - pillW) / 2, winY + 6, pillW, chromeH - 12, 6);
        ctx.fillStyle = "rgba(30, 41, 59, 0.75)";
        ctx.fill();
        ctx.fillStyle = "#94a3b8";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(addrText, winX + winW / 2, winY + chromeH / 2 + 0.5);

        // Optical Camera Draw inside clipped viewport
        ctx.beginPath();
        ctx.rect(vpX, vpY, vpW, vpH);
        ctx.clip();
      } else {
        ctx.save();
      }

      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const scaleX = img.naturalWidth / logicalW;
        const scaleY = img.naturalHeight / logicalH;
        const viewLogicalW = logicalW / camState.zoom;
        const viewLogicalH = logicalH / camState.zoom;
        const srcLogicalX = clamp(camState.cx - viewLogicalW / 2, 0, logicalW - viewLogicalW);
        const srcLogicalY = clamp(camState.cy - viewLogicalH / 2, 0, logicalH - viewLogicalH);

        const sx = srcLogicalX * scaleX;
        const sy = srcLogicalY * scaleY;
        const sw = viewLogicalW * scaleX;
        const sh = viewLogicalH * scaleY;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, sx, sy, sw, sh, vpX, vpY, vpW, vpH);

        // Optional Spotlight Focus Callout Ring mapped through optical camera transform
        if (camState.spotlightRect && camState.spotlightAlpha > 0.02) {
          const r = camState.spotlightRect;
          const rx = vpX + ((r.x - srcLogicalX) / viewLogicalW) * vpW;
          const ry = vpY + ((r.y - srcLogicalY) / viewLogicalH) * vpH;
          const rw = (r.width / viewLogicalW) * vpW;
          const rh = (r.height / viewLogicalH) * vpH;

          ctx.save();
          ctx.globalAlpha = camState.spotlightAlpha;
          ctx.shadowColor = "rgba(99, 102, 241, 0.55)";
          ctx.shadowBlur = 18;
          roundRectPath(ctx, rx - 4, ry - 4, rw + 8, rh + 8, 10);
          ctx.strokeStyle = "rgba(129, 140, 248, 0.92)";
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.restore();
        }
      }

      ctx.restore();

      // Subtle outer border on the rounded window
      if (payload.style === "framed") {
        const hasHeader = payload.showStudioHeader && Boolean(camState.sceneHeadline);
        const topTop = hasHeader ? 98 : 34;
        const chromeH = 34;
        ctx.save();
        roundRectPath(ctx, vpX, topTop, vpW, vpH + chromeH, 14);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.restore();
      }
    }

    window.__runStudioCompositor = async function(payload, sinkUrl) {
      const canvas = document.getElementById("stage");
      canvas.width = payload.width;
      canvas.height = payload.height;
      const ctx = canvas.getContext("2d", { alpha: false });

      const frames = payload.frames;
      const totalFrames = Math.max(1, Math.round((payload.totalOutputDurationMs / 1000) * payload.fps));
      const introDur = payload.introCard ? payload.introCard.durationMs : 0;
      const outroDur = payload.outroCard ? payload.outroCard.durationMs : 0;
      const crossfadeMs = 360;

      // Sliding LRU image cache so we never run out of memory even on 60s Retina tours
      const imageCache = new Map();
      async function getFrameImage(idx) {
        const clampedIdx = clamp(idx, 0, frames.length - 1);
        if (imageCache.has(clampedIdx)) return imageCache.get(clampedIdx);
        const img = new Image();
        img.decoding = "sync";
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
          img.src = frames[clampedIdx].url;
        });
        imageCache.set(clampedIdx, img);
        if (imageCache.size > 24) {
          const oldest = imageCache.keys().next().value;
          imageCache.delete(oldest);
        }
        return img;
      }

      function findSourceFrameIndex(recTimeMs) {
        let lo = 0;
        let hi = frames.length - 1;
        let best = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (frames[mid].tMs <= recTimeMs) {
            best = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        return best;
      }

      let chunkBuffers = [];
      let chunkBytes = 0;
      async function flushChunk() {
        if (chunkBuffers.length === 0) return;
        const merged = new Uint8Array(chunkBytes);
        let offset = 0;
        for (const arr of chunkBuffers) {
          merged.set(arr, offset);
          offset += arr.byteLength;
        }
        chunkBuffers = [];
        chunkBytes = 0;
        const res = await fetch(sinkUrl, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: merged,
        });
        if (!res.ok) throw new Error("Failed writing frame chunk to compositor sink");
      }

      for (let f = 0; f < totalFrames; f++) {
        const outMs = (f / payload.fps) * 1000;
        const W = payload.width;
        const H = payload.height;

        // Determine recording timeline position
        const recStartOutMs = Math.max(0, introDur - crossfadeMs);
        const recTimeMs = clamp(outMs - recStartOutMs, 0, payload.recordingDurationMs);

        // Preload next frame opportunistically
        const srcIdx = findSourceFrameIndex(recTimeMs);
        const img = await getFrameImage(srcIdx);

        if (payload.style === "framed") {
          drawStudioBackdrop(ctx, W, H);
        } else {
          ctx.fillStyle = "#050814";
          ctx.fillRect(0, 0, W, H);
        }

        const camState = sampleCameraAndNarrative(
          payload.cameraKeyframes,
          recTimeMs,
          payload.logicalViewport.width,
          payload.logicalViewport.height
        );

        if (payload.style === "framed" && payload.showStudioHeader) {
          drawTopNarrativeBar(ctx, W, camState);
        }

        drawBrowserFrame(ctx, W, H, payload, img, camState);

        // Mid-recording chapter card overlay (if step specified one)
        if (camState.chapterCard && camState.chapterAlpha > 0.01) {
          drawStoryCard(
            ctx,
            W,
            H,
            {
              eyebrow: camState.chapterCard.badge || "WORKFLOW",
              title: camState.chapterCard.title,
              subtitle: camState.chapterCard.subtitle || "",
              pillars: [],
            },
            camState.chapterAlpha * 0.96,
            1,
            false
          );
        }

        // Intro Card + crossfade into recording
        if (payload.introCard && outMs < introDur) {
          const alpha =
            outMs < introDur - crossfadeMs
              ? 1
              : clamp((introDur - outMs) / crossfadeMs, 0, 1);
          drawStoryCard(
            ctx,
            W,
            H,
            payload.introCard,
            alpha,
            outMs / introDur,
            false
          );
        }

        // Outro Card + crossfade at end
        const outroStartMs = payload.totalOutputDurationMs - outroDur;
        if (payload.outroCard && outroDur > 0 && outMs >= outroStartMs) {
          const elapsedOutro = outMs - outroStartMs;
          const alpha = clamp(elapsedOutro / crossfadeMs, 0, 1);
          drawStoryCard(
            ctx,
            W,
            H,
            payload.outroCard,
            alpha,
            elapsedOutro / outroDur,
            true
          );
        }

        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
        const ab = await blob.arrayBuffer();
        const u8 = new Uint8Array(ab);
        chunkBuffers.push(u8);
        chunkBytes += u8.byteLength;

        if (chunkBuffers.length >= 24) {
          await flushChunk();
        }
      }

      await flushChunk();
      return { renderedFrames: totalFrames };
    };
  </script>
</body>
</html>`;
}

/**
 * Generates a crisp 12-panel timestamped audit contact sheet from a rendered MP4
 * so both the Model Director and human developer can inspect readability & pacing.
 */
export async function generateAuditFilmstrip(
  mp4Path: string,
  filmstripOutPath: string,
  durationSec: number
): Promise<string> {
  const safeDur = Math.max(2, durationSec);
  const fpsExpr = `12/${safeDur.toFixed(2)}`;
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", [
      "-y",
      "-i",
      mp4Path,
      "-vf",
      `fps=${fpsExpr},scale=640:-1:flags=lanczos,drawtext=text='%{pts\\:hms}':x=14:y=h-th-12:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.75:boxborderw=5,tile=3x4:padding=8:margin=8:color=#0f172a`,
      "-frames:v",
      "1",
      filmstripOutPath,
    ]);
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += String(d);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg filmstrip failed (${code}): ${stderr.slice(-400)}`));
    });
  });
  return filmstripOutPath;
}

/**
 * Renders the 2x Retina captured frames + optical camera pan/zoom timeline +
 * non-obstructing Studio Narrative Header + Intro/Outro story cards into a
 * crisp 1920x1080 (framed) or 1920x1200 (clean) 30fps H.264 master MP4.
 */
export async function renderStudioMasterVideo(
  input: StudioCompositorInput
): Promise<{ masterMp4Path: string; durationSec: number; width: number; height: number }> {
  const fps = input.fps ?? 30;
  const style = input.storyboard.style ?? "framed";
  const defaultRes =
    style === "framed"
      ? { width: 1920, height: 1080 }
      : { width: 1920, height: 1200 };
  const outWidth = Math.floor((input.storyboard.outputResolution?.width ?? defaultRes.width) / 2) * 2;
  const outHeight = Math.floor((input.storyboard.outputResolution?.height ?? defaultRes.height) / 2) * 2;

  const introCard = normalizeIntroCard(input.storyboard);
  const outroCard = normalizeOutroCard(input.storyboard);
  const crossfadeMs = 360;
  const introEffectiveMs = introCard ? Math.max(0, introCard.durationMs - crossfadeMs) : 0;
  const outroEffectiveMs = outroCard ? Math.max(0, outroCard.durationMs - crossfadeMs) : 0;
  const recordingDurationMs = Math.max(1200, input.totalRecordingDurationMs);
  const totalOutputDurationMs = introEffectiveMs + recordingDurationMs + outroEffectiveMs;

  const firstTs = input.frames[0]?.timestampMs ?? 0;
  const tmpMasterPath = `${input.outputMasterMp4Path}.tmp.${process.pid}.${Date.now()}.mp4`;

  // Spawn ffmpeg MJPEG stdin encoder into a temporary file, then atomically rename on clean exit
  const ffmpegProc = spawn(
    "ffmpeg",
    [
      "-y",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-framerate",
      String(fps),
      "-i",
      "-",
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "17",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      tmpMasterPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] }
  );

  let ffmpegStderr = "";
  ffmpegProc.stderr.on("data", (chunk) => {
    ffmpegStderr += String(chunk);
  });

  const ffmpegExitPromise = new Promise<void>((resolve, reject) => {
    ffmpegProc.on("error", reject);
    ffmpegProc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Studio compositor ffmpeg exited with ${code}: ${ffmpegStderr.slice(-500)}`));
    });
  });

  // Local HTTP server serves raw Retina frames AND receives MJPEG output chunks into ffmpeg stdin
  const frameMap = new Map<string, string>();
  input.frames.forEach((f, idx) => {
    frameMap.set(`/frames/${idx}.jpg`, f.filePath);
  });

  const compositorHtml = buildCompositorHtml();
  const server = http.createServer((req, res) => {
    const reqUrl = req.url || "/";
    if (req.method === "GET" && reqUrl === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(compositorHtml);
      return;
    }
    if (req.method === "GET" && frameMap.has(reqUrl)) {
      const fp = frameMap.get(reqUrl)!;
      try {
        const data = fs.readFileSync(fp);
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Cache-Control": "public, max-age=3600",
        });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    if (req.method === "POST" && reqUrl === "/sink") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const buf = Buffer.concat(chunks);
        const ok = ffmpegProc.stdin.write(buf);
        if (ok) {
          res.writeHead(200);
          res.end("ok");
        } else {
          ffmpegProc.stdin.once("drain", () => {
            res.writeHead(200);
            res.end("ok");
          });
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const payload: CompositorTimelinePayload = {
    width: outWidth,
    height: outHeight,
    fps,
    style,
    showStudioHeader: input.storyboard.showStudioHeader ?? (style === "framed"),
    productName: input.storyboard.productName,
    targetDisplayUrl: formatDisplayUrl(input.storyboard.targetRef),
    logicalViewport: input.storyboard.viewport,
    introCard,
    outroCard,
    frames: input.frames.map((f, idx) => ({
      url: `${baseUrl}/frames/${idx}.jpg`,
      tMs: Math.max(0, f.timestampMs - firstTs),
    })),
    cameraKeyframes: input.cameraKeyframes,
    recordingDurationMs,
    totalOutputDurationMs,
  };

  const browser = await launchBrowser({
    headless: true,
    channel: input.channel ?? "chrome",
  });

  try {
    const context = await browser.newContext({
      viewport: { width: outWidth, height: outHeight },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.evaluate(
      async ({ timeline, sink }) => {
        const fn = (window as unknown as {
          __runStudioCompositor: (p: unknown, s: string) => Promise<{ renderedFrames: number }>;
        }).__runStudioCompositor;
        return fn(timeline, sink);
      },
      { timeline: payload, sink: `${baseUrl}/sink` }
    );
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    ffmpegProc.stdin.end();
    server.close();
  }

  try {
    await ffmpegExitPromise;
    fs.renameSync(tmpMasterPath, input.outputMasterMp4Path);
  } catch (err) {
    fs.rmSync(tmpMasterPath, { force: true });
    throw err;
  }

  const durationSec = Number((totalOutputDurationMs / 1000).toFixed(2));
  if (input.auditFilmstripPath) {
    await generateAuditFilmstrip(
      input.outputMasterMp4Path,
      input.auditFilmstripPath,
      durationSec
    ).catch(() => {});
  }

  return {
    masterMp4Path: input.outputMasterMp4Path,
    durationSec,
    width: outWidth,
    height: outHeight,
  };
}
