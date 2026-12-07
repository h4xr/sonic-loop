import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  DemoStoryboard,
  RecordedCameraKeyframe,
  WebsiteVideoBundle,
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface ProbeInfo {
  durationSec: number;
  width: number;
  height: number;
}

export async function probeVideo(videoPath: string): Promise<ProbeInfo> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height:format=duration",
    "-of",
    "json",
    videoPath,
  ]);
  const parsed = JSON.parse(stdout);
  const stream = parsed.streams?.[0] || {};
  const duration = Number(parsed.format?.duration || 0);
  return {
    durationSec: Number.isFinite(duration) ? Number(duration.toFixed(2)) : 0,
    width: Number(stream.width || 0),
    height: Number(stream.height || 0),
  };
}

export interface ExportWebsiteAssetsOptions {
  rawVideoPath: string;
  outputDir: string;
  productName: string;
  style?: "framed" | "clean";
  alreadyComposited?: boolean;
  introDurationMs?: number;
  trimStartSec?: number;
  generateWebm?: boolean;
  generateGif?: boolean;
  voiceover?: boolean;
  voiceName?: string;
  storyboard?: DemoStoryboard;
  cameraKeyframes?: RecordedCameraKeyframe[];
  storyboardPath?: string;
  briefPath?: string;
  scriptPath?: string;
  auditFilmstripPath?: string;
  directedBy?: string;
  screensDiscovered?: number;
}

async function synthesizeOptionalVoiceoverTrack(
  outputDir: string,
  storyboard: DemoStoryboard,
  cameraKeyframes: RecordedCameraKeyframe[] | undefined,
  totalDurationSec: number,
  voiceName = "Samantha"
): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  const audioTmpDir = path.join(outputDir, ".vo-tmp");
  fs.mkdirSync(audioTmpDir, { recursive: true });

  const introOffsetMs = storyboard.introCard
    ? Math.max(0, (storyboard.introCard.durationMs ?? 2800) - 360)
    : 0;

  const segments: Array<{ startMs: number; text: string }> = [];
  if (storyboard.introCard) {
    segments.push({
      startMs: 180,
      text: `${storyboard.introCard.title}. ${storyboard.introCard.subtitle}`,
    });
  }

  let lastSpoken = "";
  for (let i = 0; i < storyboard.steps.length; i++) {
    const step = storyboard.steps[i];
    const spoken = (step.narration || step.sceneHeadline || "").trim();
    if (!spoken || spoken === lastSpoken) continue;
    lastSpoken = spoken;
    const kf = cameraKeyframes?.find((k) => k.stepId === step.id);
    const stepStart = kf ? kf.startMs : i * 2600;
    segments.push({
      startMs: introOffsetMs + stepStart + 160,
      text: spoken,
    });
  }

  if (segments.length === 0) {
    fs.rmSync(audioTmpDir, { recursive: true, force: true });
    return null;
  }

  try {
    const clipPaths: Array<{ file: string; delayMs: number }> = [];
    for (let idx = 0; idx < segments.length; idx++) {
      const seg = segments[idx];
      if (seg.startMs / 1000 >= totalDurationSec - 0.8) break;
      const aiffPath = path.join(audioTmpDir, `seg-${idx}.aiff`);
      await execFileAsync("say", ["-v", voiceName, "-r", "184", "-o", aiffPath, seg.text]);
      clipPaths.push({ file: aiffPath, delayMs: Math.max(0, Math.round(seg.startMs)) });
    }
    if (clipPaths.length === 0) return null;

    const mixedM4a = path.join(audioTmpDir, "voiceover.m4a");
    const inputs: string[] = [];
    const filterParts: string[] = [];
    clipPaths.forEach((c, idx) => {
      inputs.push("-i", c.file);
      filterParts.push(`[${idx}:a]adelay=${c.delayMs}|${c.delayMs}[a${idx}]`);
    });
    const mixInputs = clipPaths.map((_, idx) => `[a${idx}]`).join("");
    filterParts.push(
      `${mixInputs}amix=inputs=${clipPaths.length}:normalize=0,apad,atrim=0:${totalDurationSec.toFixed(2)}[aout]`
    );

    await execFileAsync("ffmpeg", [
      "-y",
      ...inputs,
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[aout]",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      mixedM4a,
    ]);
    const finalVoPath = path.join(outputDir, "voiceover.m4a");
    fs.copyFileSync(mixedM4a, finalVoPath);
    return finalVoPath;
  } catch {
    return null;
  } finally {
    fs.rmSync(audioTmpDir, { recursive: true, force: true });
  }
}

/**
 * Post-processes a product recording using ffmpeg into polished website-ready assets:
 * - product-demo.mp4  (1920x1080 Full HD H.264, yuv420p, +faststart)
 * - product-demo.webm (VP8 multi-threaded web video)
 * - product-demo.gif  (2-pass palette-optimized animated preview GIF for emails/READMEs)
 * - poster.png        (crisp 1080p video thumbnail frame)
 * - embed-snippet.html (drop-in HTML5 responsive <video> embed + preview page)
 */
export async function exportWebsiteVideoBundle(
  options: ExportWebsiteAssetsOptions
): Promise<WebsiteVideoBundle> {
  fs.mkdirSync(options.outputDir, { recursive: true });
  const style = options.style ?? "framed";
  const trimStart = options.trimStartSec ?? 0;

  const mp4Path = path.join(options.outputDir, "product-demo.mp4");
  const webmPath = path.join(options.outputDir, "product-demo.webm");
  const gifPath = path.join(options.outputDir, "product-demo.gif");
  const posterPath = path.join(options.outputDir, "poster.png");
  const embedHtmlPath = path.join(options.outputDir, "embed-snippet.html");

  const rawProbe = await probeVideo(options.rawVideoPath).catch(() => ({
    durationSec: 0,
    width: 1920,
    height: 1080,
  }));
  const effectiveDuration = Math.max(1, rawProbe.durationSec - trimStart);
  const fadeOutStart = Math.max(0.5, effectiveDuration - 0.42).toFixed(2);
  const fadeChain =
    effectiveDuration >= 2.2
      ? `fade=t=in:st=0:d=0.26,fade=t=out:st=${fadeOutStart}:d=0.38`
      : "";

  const vfFilter = options.alreadyComposited
    ? `scale=trunc(iw/2)*2:trunc(ih/2)*2${fadeChain ? `,${fadeChain}` : ""}`
    : style === "framed"
      ? `scale=1280:-2:flags=lanczos,pad=iw+80:ih+80:40:40:color=#0b1120,scale=trunc(iw/2)*2:trunc(ih/2)*2${fadeChain ? `,${fadeChain}` : ""}`
      : `scale=1440:-2:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2${fadeChain ? `,${fadeChain}` : ""}`;

  const trimArgs = trimStart > 0 ? ["-ss", String(trimStart)] : [];

  const voTrackPath =
    options.voiceover && options.storyboard
      ? await synthesizeOptionalVoiceoverTrack(
          options.outputDir,
          options.storyboard,
          options.cameraKeyframes,
          effectiveDuration,
          options.voiceName || "Samantha"
        )
      : null;

  // 1. H.264 MP4 (primary 1080p website & launch asset)
  await execFileAsync("ffmpeg", [
    "-y",
    ...trimArgs,
    "-i",
    options.rawVideoPath,
    ...(voTrackPath ? ["-i", voTrackPath] : []),
    "-vf",
    vfFilter,
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "17",
    "-pix_fmt",
    "yuv420p",
    ...(voTrackPath ? ["-c:a", "aac", "-b:a", "160k", "-shortest"] : ["-an"]),
    "-movflags",
    "+faststart",
    mp4Path,
  ]);

  const probe = await probeVideo(mp4Path);

  // 2. Crisp poster frame (grabbed right after any Intro Title Card settles onto the live UI!)
  const introSec = (options.introDurationMs ?? 0) / 1000;
  const posterTime =
    introSec > 0 && probe.durationSec > introSec + 1.4
      ? Math.min(probe.durationSec - 0.6, introSec + 1.1)
      : Math.max(0.85, Math.min(2.2, probe.durationSec * 0.16));
  await execFileAsync("ffmpeg", [
    "-y",
    "-ss",
    posterTime.toFixed(2),
    "-i",
    mp4Path,
    "-frames:v",
    "1",
    "-q:v",
    "2",
    posterPath,
  ]);

  // 3. Optional WebM (VP8 high-bitrate 1080p web video)
  let finalWebmPath = "";
  if (options.generateWebm !== false) {
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      mp4Path,
      "-c:v",
      "libvpx",
      "-b:v",
      "3.2M",
      "-crf",
      "20",
      "-deadline",
      "realtime",
      "-cpu-used",
      "5",
      "-threads",
      "4",
      ...(voTrackPath ? ["-c:a", "libvorbis", "-q:a", "4"] : ["-an"]),
      webmPath,
    ]);
    finalWebmPath = webmPath;
  }

  // 4. Optional high-quality 2-pass palette GIF (max 16s preview for emails/READMEs)
  let finalGifPath = "";
  if (options.generateGif !== false) {
    const palettePath = path.join(options.outputDir, ".palette.png");
    const gifDur = Math.min(16, Math.max(2, probe.durationSec));
    await execFileAsync("ffmpeg", [
      "-y",
      "-t",
      gifDur.toFixed(2),
      "-i",
      mp4Path,
      "-vf",
      "fps=10,scale=960:-1:flags=lanczos,palettegen=stats_mode=diff",
      palettePath,
    ]);
    await execFileAsync("ffmpeg", [
      "-y",
      "-t",
      gifDur.toFixed(2),
      "-i",
      mp4Path,
      "-i",
      palettePath,
      "-lavfi",
      "fps=10,scale=960:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3",
      gifPath,
    ]);
    if (fs.existsSync(palettePath)) fs.unlinkSync(palettePath);
    finalGifPath = gifPath;
  }

  // 5. Drop-in Website HTML5 <video> Embed Snippet + Standalone Preview
  const escapedTitle = options.productName.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const embedHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapedTitle} — Website Product Video Preview</title>
  <style>
    body { margin: 0; padding: 48px 24px; background: #020617; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, sans-serif; display: flex; flex-direction: column; align-items: center; }
    .demo-frame { max-width: 1200px; width: 100%; border-radius: 18px; overflow: hidden; box-shadow: 0 30px 90px rgba(99,102,241,0.28); border: 1px solid rgba(255,255,255,0.12); }
    video { width: 100%; display: block; }
    pre { max-width: 1200px; width: 100%; background: #0f172a; padding: 18px; border-radius: 12px; overflow-x: auto; font-size: 13px; color: #cbd5e1; }
  </style>
</head>
<body>
  <h1>${escapedTitle} — Product Demo</h1>
  <div class="demo-frame">
    <video autoplay muted loop playsinline controls poster="./poster.png">
      ${finalWebmPath ? '<source src="./product-demo.webm" type="video/webm" />' : ""}
      <source src="./product-demo.mp4" type="video/mp4" />
    </video>
  </div>
  <h2>Copy-Paste Landing Page Snippet</h2>
  <pre>&lt;video autoplay muted loop playsinline poster="/videos/poster.png" style="width:100%;border-radius:16px;"&gt;
  &lt;source src="/videos/product-demo.webm" type="video/webm" /&gt;
  &lt;source src="/videos/product-demo.mp4" type="video/mp4" /&gt;
&lt;/video&gt;</pre>
</body>
</html>
`;
  fs.writeFileSync(embedHtmlPath, embedHtml, "utf8");

  return {
    name: options.productName,
    outputDir: options.outputDir,
    rawVideoPath: options.rawVideoPath,
    mp4Path,
    webmPath: finalWebmPath,
    gifPath: finalGifPath,
    posterPath,
    embedHtmlPath,
    storyboardPath: options.storyboardPath || "",
    briefPath: options.briefPath || "",
    scriptPath: options.scriptPath,
    auditFilmstripPath: options.auditFilmstripPath,
    directedBy: options.directedBy,
    durationSec: probe.durationSec,
    width: probe.width,
    height: probe.height,
    screensDiscovered: options.screensDiscovered ?? 0,
  };
}
