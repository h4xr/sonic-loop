import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { WebsiteVideoBundle } from "./types.js";

export const SonicLoopConfigSchema = z.object({
  defaultProductName: z.string().default(""),
  browserChannel: z.string().default("chrome"),
  videoAgent: z.enum(["auto", "copilot", "agy", "claude", "heuristic"]).default("auto"),
  videoModel: z.string().default(""),
});

export type SonicLoopConfig = z.infer<typeof SonicLoopConfigSchema>;

export interface SonicLoopPaths {
  homeDir: string;
  configPath: string;
  demosDir: string;
  sessionsDir: string;
  demosIndexPath: string;
}

export interface ProductDemoRecord {
  id: number;
  name: string;
  targetType: "web" | "macos_app";
  targetRef: string;
  outputDir: string;
  mp4Path: string;
  webmPath: string;
  gifPath: string;
  posterPath: string;
  storyboardPath: string;
  briefPath: string;
  scriptPath?: string;
  auditFilmstripPath?: string;
  directedBy?: string;
  durationSec: number;
  screensDiscovered: number;
  createdAt: string;
}

export function resolveSonicLoopHome(overrideHome?: string): string {
  const home =
    overrideHome ||
    process.env.SONIC_LOOP_HOME ||
    path.join(os.homedir(), ".sonic-loop");
  return path.resolve(home);
}

export function getSonicLoopPaths(overrideHome?: string): SonicLoopPaths {
  const homeDir = resolveSonicLoopHome(overrideHome);
  const paths: SonicLoopPaths = {
    homeDir,
    configPath: path.join(homeDir, "config.json"),
    demosDir: path.join(homeDir, "demos"),
    sessionsDir: path.join(homeDir, "sessions"),
    demosIndexPath: path.join(homeDir, "demos-index.json"),
  };
  for (const dir of [paths.homeDir, paths.demosDir, paths.sessionsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return paths;
}

export function loadSonicLoopConfig(overrideHome?: string): SonicLoopConfig {
  const paths = getSonicLoopPaths(overrideHome);
  if (!fs.existsSync(paths.configPath)) {
    const defaults = SonicLoopConfigSchema.parse({});
    fs.writeFileSync(paths.configPath, JSON.stringify(defaults, null, 2), "utf8");
    return defaults;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(paths.configPath, "utf8"));
    return SonicLoopConfigSchema.parse(raw);
  } catch {
    return SonicLoopConfigSchema.parse({});
  }
}

export function saveSonicLoopConfig(
  updates: Partial<SonicLoopConfig>,
  overrideHome?: string
): SonicLoopConfig {
  const paths = getSonicLoopPaths(overrideHome);
  const current = loadSonicLoopConfig(overrideHome);
  const merged = SonicLoopConfigSchema.parse({ ...current, ...updates });
  fs.writeFileSync(paths.configPath, JSON.stringify(merged, null, 2), "utf8");
  return merged;
}

export function listDemoRecords(overrideHome?: string): ProductDemoRecord[] {
  const paths = getSonicLoopPaths(overrideHome);
  if (!fs.existsSync(paths.demosIndexPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.demosIndexPath, "utf8"));
    return Array.isArray(parsed) ? (parsed as ProductDemoRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendDemoRecord(
  targetType: "web" | "macos_app",
  targetRef: string,
  bundle: WebsiteVideoBundle,
  overrideHome?: string
): ProductDemoRecord {
  const paths = getSonicLoopPaths(overrideHome);
  const existing = listDemoRecords(overrideHome);
  const nextId = existing.reduce((max, r) => Math.max(max, r.id || 0), 0) + 1;
  const record: ProductDemoRecord = {
    id: nextId,
    name: bundle.name,
    targetType,
    targetRef,
    outputDir: bundle.outputDir,
    mp4Path: bundle.mp4Path,
    webmPath: bundle.webmPath,
    gifPath: bundle.gifPath,
    posterPath: bundle.posterPath,
    storyboardPath: bundle.storyboardPath,
    briefPath: bundle.briefPath,
    scriptPath: bundle.scriptPath,
    auditFilmstripPath: bundle.auditFilmstripPath,
    directedBy: bundle.directedBy,
    durationSec: bundle.durationSec,
    screensDiscovered: bundle.screensDiscovered,
    createdAt: new Date().toISOString(),
  };
  const updated = [record, ...existing];
  fs.writeFileSync(paths.demosIndexPath, JSON.stringify(updated, null, 2), "utf8");
  return record;
}
