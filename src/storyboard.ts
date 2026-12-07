import fs from "node:fs";
import path from "node:path";
import type {
  DemoStoryboard,
  DiscoveredScreen,
  ProductUnderstanding,
  StoryboardStep,
} from "./types.js";

export interface BuildStoryboardOptions {
  viewport?: { width: number; height: number };
  style?: "framed" | "clean";
  showCursor?: boolean;
  showCaptions?: boolean;
  demoInputText?: string;
}

function cleanCaption(text: string, maxLen = 108): string {
  const normalized = (text || "").replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  const firstSentence = normalized.split(/(?<=[.!?])\s+/)[0];
  if (firstSentence && firstSentence.length >= 16 && firstSentence.length <= maxLen) {
    return firstSentence;
  }
  const clipped = normalized.slice(0, maxLen - 1);
  // Prefer stopping cleanly at a clause separator before falling back to word boundary
  const clauseIdx = Math.max(
    clipped.lastIndexOf(" — "),
    clipped.lastIndexOf(" · "),
    clipped.lastIndexOf("; "),
    clipped.lastIndexOf(", ")
  );
  if (clauseIdx > 36) {
    return clipped.slice(0, clauseIdx).trim();
  }
  const lastSpace = clipped.lastIndexOf(" ");
  return (lastSpace > 28 ? clipped.slice(0, lastSpace) : clipped).replace(/[,:;\-]+$/, "") + "…";
}

function inferDomainDemoInput(
  screen: DiscoveredScreen,
  understanding: ProductUnderstanding,
  explicitOverride?: string
): { value: string; subtitle: string } {
  if (explicitOverride) {
    return { value: explicitOverride, subtitle: `Interactive workflow inside ${understanding.productName}` };
  }

  const fieldHint = `${screen.demoInputLabel || ""} ${screen.demoInputPlaceholder || ""}`.toLowerCase();
  // Always prefer a 100% grounded term extracted from visible rows on this exact screen so filters never return 0 results
  if (
    screen.sampleSearchTerm &&
    /\b(search|filter|query|find|cve|cwe|vuln|finding|severity|rule|spec)\b/.test(fieldHint)
  ) {
    return {
      value: screen.sampleSearchTerm,
      subtitle: `Instant grounded filtering across ${understanding.productName}`,
    };
  }

  const domainCorpus = `${understanding.productName} ${understanding.tagline} ${understanding.sourceContext?.readmeExcerpt || ""}`.toLowerCase();
  const isSecurity = /\b(vulnerabilit|cve|security|appsec|scanner|cpg|audit|sast)\b/.test(domainCorpus);
  const isJava = /\b(java|jvm|spring|maven|gradle)\b/.test(domainCorpus);
  const isDevOps = /\b(kubernetes|k8s|devops|cluster|incident|observability|deploy)\b/.test(domainCorpus);

  // Extract explicit "(e.g. ...)" placeholder example when present for non-URL labeled fields
  const egMatch = (screen.demoInputPlaceholder || "").match(/\(e\.g\.\s*([^)]+)\)/i);
  if (/\b(key label|api key|label)\b/.test(fieldHint)) {
    return {
      value: egMatch?.[1]?.trim() || "CI Nightly Security Audit",
      subtitle: `Headless automation inside ${understanding.productName}`,
    };
  }
  if (/\b(repository|repo url|git url|github repo|github\.com)\b/.test(fieldHint)) {
    return {
      value: isJava
        ? "https://github.com/spring-projects/spring-petclinic"
        : "https://github.com/acme/backend-service",
      subtitle: "Point at any repository to trigger autonomous analysis",
    };
  }
  if (/\b(cve|vuln|finding|severity|rule|spec)\b/.test(fieldHint)) {
    return {
      value: "SQL injection",
      subtitle: `Instant search & triage across ${understanding.productName}`,
    };
  }
  if (/\b(search|filter|query|find)\b/.test(fieldHint)) {
    return {
      value: isSecurity ? (isJava ? "deserialization" : "SQL injection") : isDevOps ? "production cluster" : "high priority",
      subtitle: `Instant search & filtering across ${understanding.productName}`,
    };
  }
  if (/\b(branch|commit|ref|tag)\b/.test(fieldHint)) {
    return { value: "main", subtitle: "Branch-aware commit & release analysis" };
  }
  if (/\b(scan|audit|project|run|job|name|title)\b/.test(fieldHint)) {
    return {
      value: isSecurity ? "Release v2.4 Security Audit" : "Production Release Review",
      subtitle: `Configurable runs inside ${understanding.productName}`,
    };
  }
  if (/\b(prompt|ask|question|chat)\b/.test(fieldHint)) {
    return {
      value: isSecurity
        ? "Explain the authentication bypass path"
        : "Summarize key changes in this release",
      subtitle: `Interactive AI workflow inside ${understanding.productName}`,
    };
  }

  const ph = (screen.demoInputPlaceholder || "").trim();
  if (egMatch?.[1]?.trim()) {
    return {
      value: egMatch[1].trim(),
      subtitle: `Interactive workflow inside ${understanding.productName}`,
    };
  }
  if (ph && ph.length >= 3 && ph.length <= 42 && !/^(enter|type|search|filter|optional)/i.test(ph)) {
    return {
      value: ph,
      subtitle: `Live interactive workflow in ${understanding.productName}`,
    };
  }
  return {
    value: isSecurity ? "java-payments-service" : isDevOps ? "prod-us-east-1" : "Release overview",
    subtitle: `Real-time results inside ${understanding.productName}`,
  };
}

function buildScreenCaptionSubtitle(
  screen: DiscoveredScreen,
  understanding: ProductUnderstanding,
  index: number
): string {
  if (
    screen.summary &&
    screen.summary.length >= 18 &&
    screen.summary.toLowerCase() !== (screen.heroHeading || "").toLowerCase()
  ) {
    return cleanCaption(screen.summary, 108);
  }
  if (screen.metrics && screen.metrics.length > 0) {
    const nonZeroMetrics = screen.metrics
      .map((m) => m.replace(/\s+/g, " ").trim())
      .filter((m) => /[1-9]/.test(m) && !/\bidle\b/i.test(m) && m.length <= 46);
    if (nonZeroMetrics.length > 0) {
      const cleanMetric = nonZeroMetrics.slice(0, 2).join("  •  ");
      if (cleanMetric.length >= 8 && cleanMetric.length <= 96) {
        return cleanMetric;
      }
    }
  }
  const readmeHighlight = understanding.sourceContext?.readmeHighlights?.[index];
  if (readmeHighlight) {
    return cleanCaption(readmeHighlight, 108);
  }
  return cleanCaption(understanding.tagline, 108);
}

/**
 * Intelligent 4-Act Narrative Storyboard Director:
 * - Act 1: Authenticated Hero Overview (skips auth/login gates when workspace screens exist)
 * - Act 2: Highest-value product screens ranked by visual richness with smooth SPA navigation & focus zoom
 * - Act 3: Domain-realistic interactive workflow (search/filter/action + optional dark/light showcase)
 * - Act 4: Clean product closing card (strictly product copy — never toolkit meta-text)
 */
export function buildStoryboardFromUnderstanding(
  understanding: ProductUnderstanding,
  options: BuildStoryboardOptions = {}
): DemoStoryboard {
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const steps: StoryboardStep[] = [];
  let stepNum = 1;
  const nextId = () => `step-${String(stepNum++).padStart(2, "0")}`;

  const nonAuthScreens = understanding.screens.filter((s) => !s.isAuthGate);
  const usableScreens = nonAuthScreens.length > 0 ? nonAuthScreens : understanding.screens;
  const home = usableScreens[0];
  if (!home) {
    throw new Error("Cannot generate storyboard: no screens discovered.");
  }

  const productTagline = cleanCaption(
    understanding.tagline ||
      understanding.sourceContext?.readmeHighlights?.[0] ||
      home.summary ||
      understanding.productName,
    92
  );

  // =========================================================================
  // ACT 1 — HERO OPENING SHOT (Directly inside the authenticated workspace)
  // =========================================================================
  steps.push({
    id: nextId(),
    action: "goto",
    url: home.url,
    durationMs: 2100,
    zoom: 1.0,
    focusRegion: "full",
    sceneBadge: "01 · OVERVIEW",
    sceneHeadline: `${understanding.productName} — ${productTagline}`,
    captionTitle: understanding.productName,
    captionSubtitle: productTagline,
    narration: `${understanding.productName} — ${productTagline}`,
  });

  const homeScrollable = Math.max(home.scrollableHeight ?? 0, home.scrollHeight);
  if (homeScrollable > home.viewportHeight + 260 && !home.isAuthGate && usableScreens.length <= 2) {
    const scrollTarget = Math.min(
      480,
      Math.round((homeScrollable - home.viewportHeight) * 0.6)
    );
    steps.push({
      id: nextId(),
      action: "scroll",
      scrollY: scrollTarget,
      durationMs: 1200,
      captionTitle: home.headings[1] || home.heroHeading || understanding.productName,
      captionSubtitle: buildScreenCaptionSubtitle(home, understanding, 0),
    });
    steps.push({
      id: nextId(),
      action: "scroll",
      scrollY: 0,
      durationMs: 750,
    });
  }

  // =========================================================================
  // ACT 2 — PROGRESSIVE DEEP CAPABILITIES WALKTHROUGH (Zero Redundant Hops)
  // =========================================================================
  const getNavTrail = (s: DiscoveredScreen) =>
    s.navigationPath && s.navigationPath.length > 0
      ? s.navigationPath
      : s.reachedVia
        ? [s.reachedVia]
        : [];
  const trailKey = (trail: Array<{ selector?: string; label: string }>) =>
    trail.map((t) => `${t.selector || ""}::${t.label}`).join(" >> ");

  const screenByTrailKey = new Map<string, DiscoveredScreen>();
  for (const s of usableScreens.slice(1)) {
    const k = trailKey(getNavTrail(s));
    if (k && !screenByTrailKey.has(k)) {
      screenByTrailKey.set(k, s);
    }
  }

  const scoreCandidate = (s: DiscoveredScreen): number => {
    const trail = getNavTrail(s);
    return (
      (s.visualRichnessScore ?? 50) +
      (s.hasInspectorDrawer ? 28 : 0) +
      (s.screenKind === "settings" ? -26 : 0) +
      (s.screenKind === "list_detail" || s.screenKind === "analytics" ? 12 : 0) +
      trail.length * 9
    );
  };

  const nonEmptySecondary = usableScreens
    .slice(1)
    .filter((s) => getNavTrail(s).length > 0 && s.screenKind !== "settings" && !s.isEmptyState);
  const candidatePool =
    nonEmptySecondary.length > 0
      ? nonEmptySecondary
      : usableScreens.slice(1).filter((s) => getNavTrail(s).length > 0 && s.screenKind !== "settings");

  const rankedCandidates = candidatePool.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

  // Deduplicate prefix screens: if screen A's trail is a prefix of deeper screen B's trail,
  // walking to B naturally showcases A along the way without revisiting A twice!
  const selectedJourneys: DiscoveredScreen[] = [];
  let modalIncluded = false;
  for (const cand of rankedCandidates) {
    if (selectedJourneys.length >= 3) break;
    if (cand.screenKind === "modal") {
      if (modalIncluded) continue;
    }
    const candKey = trailKey(getNavTrail(cand));
    const overlapsExisting = selectedJourneys.some((existing) => {
      const exKey = trailKey(getNavTrail(existing));
      return exKey === candKey || exKey.startsWith(candKey + " >> ") || candKey.startsWith(exKey + " >> ");
    });
    if (overlapsExisting) continue;
    if (cand.screenKind === "modal") modalIncluded = true;
    selectedJourneys.push(cand);
  }

  // Fallback if all secondary screens were settings-like
  if (selectedJourneys.length === 0) {
    for (const cand of usableScreens.slice(1).filter((s) => getNavTrail(s).length > 0).slice(0, 2)) {
      selectedJourneys.push(cand);
    }
  }

  // Place modal workflows after primary data/trace views so the core product depth leads
  selectedJourneys.sort((a, b) => {
    const aModal = a.screenKind === "modal" ? 1 : 0;
    const bModal = b.screenKind === "modal" ? 1 : 0;
    if (aModal !== bModal) return aModal - bModal;
    return scoreCandidate(b) - scoreCandidate(a);
  });

  let filterDemoDone = false;
  let typeStepsCount = 0;
  let activeTrail: Array<{ selector?: string; label: string }> = [];

  for (let i = 0; i < selectedJourneys.length; i++) {
    const targetScreen = selectedJourneys[i];
    const navPath = getNavTrail(targetScreen);
    if (navPath.length === 0) continue;

    // Compute shared prefix with current active SPA state so we never re-click active parent tabs
    let sharedPrefixLen = 0;
    while (
      sharedPrefixLen < activeTrail.length &&
      sharedPrefixLen < navPath.length - 1 &&
      activeTrail[sharedPrefixLen].selector === navPath[sharedPrefixLen].selector &&
      activeTrail[sharedPrefixLen].label === navPath[sharedPrefixLen].label
    ) {
      sharedPrefixLen++;
    }

    for (let stepIdx = sharedPrefixLen; stepIdx < navPath.length; stepIdx++) {
      const hop = navPath[stepIdx];
      const isFinalHop = stepIdx === navPath.length - 1;
      const prefixKey = trailKey(navPath.slice(0, stepIdx + 1));
      const hopScreen = screenByTrailKey.get(prefixKey) || (isFinalHop ? targetScreen : undefined);

      const rawHero = (hopScreen?.heroHeading || targetScreen.heroHeading || "").trim();
      const heroIsDocTitle =
        !rawHero ||
        rawHero.toLowerCase() === understanding.productName.toLowerCase() ||
        rawHero.toLowerCase().startsWith(`${understanding.productName.toLowerCase()} —`) ||
        rawHero.toLowerCase().startsWith(`${understanding.productName.toLowerCase()} |`);
      const screenTitle = cleanCaption(heroIsDocTitle ? hop.label : rawHero, 58);
      const screenSubtitle = hopScreen
        ? buildScreenCaptionSubtitle(hopScreen, understanding, i + 1)
        : buildScreenCaptionSubtitle(targetScreen, understanding, i + 1);

      const hopFocusRegion =
        isFinalHop && hopScreen?.hasInspectorDrawer
          ? "drawer"
          : isFinalHop && hopScreen?.screenKind === "modal"
            ? "modal"
            : undefined;
      const hopZoom =
        hopFocusRegion === "drawer"
          ? 1.44
          : hopFocusRegion === "modal"
            ? 1.38
            : isFinalHop
              ? 1.18
              : 1.0;

      steps.push({
        id: nextId(),
        action: "click",
        selector: hop.selector,
        fallbackText: hop.label,
        durationMs: isFinalHop ? 1850 : 1050,
        zoom: hopZoom,
        focusRegion: hopFocusRegion ?? (isFinalHop ? "main" : "full"),
        sceneBadge: isFinalHop ? `0${i + 2} · WORKFLOW` : undefined,
        sceneHeadline: isFinalHop ? `${screenTitle} — ${screenSubtitle}` : undefined,
        captionTitle: isFinalHop ? screenTitle : undefined,
        captionSubtitle: isFinalHop ? screenSubtitle : undefined,
        narration: isFinalHop ? `${screenTitle}: ${screenSubtitle}` : undefined,
      });

      // If this intermediate or leaf view has a grounded table filter with real matching rows, demonstrate live filtering!
      if (
        !filterDemoDone &&
        hopScreen?.demoInputSelector &&
        hopScreen.sampleSearchTerm &&
        !hopScreen.isAuthGate &&
        hopScreen.screenKind !== "settings"
      ) {
        const demo = inferDomainDemoInput(hopScreen, understanding, options.demoInputText);
        const labelTitle = cleanCaption(
          hopScreen.demoInputLabel || hopScreen.heroHeading || "Live Search & Triage",
          54
        );
        steps.push({
          id: nextId(),
          action: "type",
          selector: hopScreen.demoInputSelector,
          fallbackText: hopScreen.demoInputPlaceholder,
          text: demo.value,
          clearAfterType: !isFinalHop,
          durationMs: 1450,
          zoom: 1.34,
          focusRegion: "top_band",
          spotlight: true,
          sceneHeadline: `${labelTitle} — ${demo.subtitle}`,
          captionTitle: labelTitle,
          captionSubtitle: demo.subtitle,
        });
        filterDemoDone = true;
        typeStepsCount++;
      }
    }

    // After a slide-over drawer closes, we remain on its parent screen (all hops except the row click)
    activeTrail =
      targetScreen.screenKind === "modal"
        ? []
        : targetScreen.hasInspectorDrawer
          ? navPath.slice(0, -1)
          : [...navPath];

    // Smoothly scroll deep views & slide-over inspector drawers to reveal traces, code, and evidence
    const effectiveScroll = Math.max(targetScreen.scrollableHeight ?? 0, targetScreen.scrollHeight);
    if (effectiveScroll > targetScreen.viewportHeight + 220 && targetScreen.screenKind !== "modal") {
      const maxScrollDelta = effectiveScroll - targetScreen.viewportHeight;
      const scrollY = Math.min(760, Math.max(280, Math.round(maxScrollDelta * 0.62)));
      steps.push({
        id: nextId(),
        action: "scroll",
        scrollY,
        durationMs: 1650,
        zoom: targetScreen.hasInspectorDrawer ? 1.44 : 1.24,
        focusRegion: targetScreen.hasInspectorDrawer ? "drawer" : "main",
      });
    }

    // Domain-realistic input on modal forms or primary screens if we still have room
    if (
      typeStepsCount < 2 &&
      targetScreen.demoInputSelector &&
      !targetScreen.isAuthGate &&
      targetScreen.screenKind !== "settings" &&
      (targetScreen.screenKind === "modal" || !filterDemoDone)
    ) {
      const demo = inferDomainDemoInput(targetScreen, understanding, options.demoInputText);
      const labelTitle = cleanCaption(
        targetScreen.demoInputLabel || targetScreen.heroHeading || "Interactive Workflow",
        54
      );
      steps.push({
        id: nextId(),
        action: "type",
        selector: targetScreen.demoInputSelector,
        fallbackText: targetScreen.demoInputPlaceholder,
        text: demo.value,
        durationMs: 1450,
        zoom: targetScreen.screenKind === "modal" ? 1.42 : 1.34,
        focusRegion: targetScreen.screenKind === "modal" ? "modal" : "top_band",
        spotlight: true,
        sceneHeadline: `${labelTitle} — ${demo.subtitle}`,
        captionTitle: labelTitle,
        captionSubtitle: demo.subtitle,
      });
      typeStepsCount++;
      filterDemoDone = true;
    }
  }

  // =========================================================================
  // ACT 3 — HOME INPUT FALLBACK & HERO OVERVIEW RETURN + THEME SHOWCASE
  // =========================================================================
  if (typeStepsCount === 0 && home.demoInputSelector && !home.isAuthGate) {
    if (selectedJourneys.length > 0) {
      steps.push({
        id: nextId(),
        action: "goto",
        url: home.url,
        durationMs: 750,
      });
    }
    const demo = inferDomainDemoInput(home, understanding, options.demoInputText);
    const labelTitle = cleanCaption(home.demoInputLabel || "Interactive Workflow", 54);
    steps.push({
      id: nextId(),
      action: "type",
      selector: home.demoInputSelector,
      fallbackText: home.demoInputPlaceholder,
      text: demo.value,
      durationMs: 1350,
      captionTitle: labelTitle,
      captionSubtitle: demo.subtitle,
    });
  } else if (selectedJourneys.length > 0 && !home.isAuthGate) {
    // Return smoothly to the rich primary overview before the closing shot / theme reveal
    const homeNavCtrl = home.controls.find(
      (c) =>
        c.category === "nav" &&
        (/\b(overview|dashboard|home|command)\b/i.test(c.label) ||
          (home.heroHeading && c.label.toLowerCase() === home.heroHeading.toLowerCase()))
    );
    if (homeNavCtrl?.selector) {
      steps.push({
        id: nextId(),
        action: "click",
        selector: homeNavCtrl.selector,
        fallbackText: homeNavCtrl.label,
        durationMs: 1100,
      });
    } else {
      steps.push({
        id: nextId(),
        action: "goto",
        url: home.url,
        durationMs: 1000,
      });
    }
  }

  // Optional 1-click Dark/Light Mode showcase right on the populated Hero Overview
  const themeScreen = usableScreens.find((s) => s.themeToggleSelector);
  if (themeScreen?.themeToggleSelector && !home.isAuthGate) {
    steps.push({
      id: nextId(),
      action: "click",
      selector: themeScreen.themeToggleSelector,
      fallbackText: themeScreen.themeToggleLabel,
      durationMs: 1450,
      captionTitle: "Dark & Light Workspace Modes",
      captionSubtitle: "Built for focused engineering and audit sessions",
    });
  }

  // =========================================================================
  // ACT 4 — CLEAN SIGNATURE PRODUCT CLOSING HOLD
  // =========================================================================
  steps.push({
    id: nextId(),
    action: "wait",
    durationMs: 1200,
    zoom: 1.0,
    focusRegion: "full",
    sceneBadge: "OVERVIEW",
    sceneHeadline: `${understanding.productName} — ${productTagline}`,
    captionTitle: understanding.productName,
    captionSubtitle: productTagline,
    narration: `${understanding.productName} — ${productTagline}`,
  });

  const pillars = understanding.inferredFeatures
    .map((f) => cleanCaption(f, 44))
    .filter((f) => f.length >= 6)
    .slice(0, 3);

  return {
    productName: understanding.productName,
    tagline: productTagline,
    targetType: understanding.targetType,
    targetRef: understanding.targetRef,
    authStorageStatePath: understanding.authStorageStatePath,
    viewport,
    outputResolution: (options.style ?? "framed") === "framed"
      ? { width: 1920, height: 1080 }
      : { width: 1920, height: 1200 },
    style: options.style ?? "framed",
    showCursor: options.showCursor ?? true,
    showCaptions: options.showCaptions ?? false,
    showStudioHeader: (options.style ?? "framed") === "framed",
    introCard:
      (options.style ?? "framed") === "framed"
        ? {
            eyebrow: "PRODUCT TOUR",
            title: understanding.productName,
            subtitle: productTagline,
            pillars,
            durationMs: 2400,
          }
        : undefined,
    outroCard: undefined,
    directedBy: "heuristic",
    steps,
    createdAt: new Date().toISOString(),
  };
}

export function renderDirectorScriptMarkdown(storyboard: DemoStoryboard): string {
  const lines: string[] = [
    `# ${storyboard.productName} — Product Video Director Script`,
    "",
    `- **Directed By**: \`${storyboard.directedBy || "studio-director"}\``,
    `- **Target URL**: ${storyboard.targetRef}`,
    `- **Tagline**: ${storyboard.tagline}`,
    `- **Output**: ${storyboard.outputResolution?.width ?? 1920}x${storyboard.outputResolution?.height ?? 1080} (${storyboard.style})`,
    "",
  ];

  if (storyboard.directorNotes) {
    lines.push("## Director Notes", "", storyboard.directorNotes.trim(), "");
  }

  if (storyboard.introCard) {
    lines.push(
      "## Opening Title Card",
      `- **Eyebrow**: ${storyboard.introCard.eyebrow || ""}`,
      `- **Title**: ${storyboard.introCard.title}`,
      `- **Subtitle**: ${storyboard.introCard.subtitle}`,
      ...(storyboard.introCard.pillars?.length
        ? [`- **Pillars**: ${storyboard.introCard.pillars.join(" · ")}`]
        : []),
      ""
    );
  }

  lines.push("## Scene Choreography & Narrative Script", "");
  storyboard.steps.forEach((s, idx) => {
    lines.push(`### ${idx + 1}. \`${s.id}\` — \`${s.action}\` (${(s.durationMs / 1000).toFixed(1)}s)`);
    if (s.sceneBadge || s.sceneHeadline) {
      lines.push(
        `- **Studio Header**: ${s.sceneBadge ? `[${s.sceneBadge}] ` : ""}${s.sceneHeadline || ""}${s.sceneTag ? ` (${s.sceneTag})` : ""}`
      );
    }
    if (s.narration) {
      lines.push(`- **Narration**: "${s.narration}"`);
    }
    const camParts = [
      `zoom=${(s.zoom ?? 1.0).toFixed(2)}x`,
      s.focusRegion ? `region=${s.focusRegion}` : "",
      s.focusSelector ? `focusSelector=\`${s.focusSelector}\`` : "",
      s.focusText ? `focusText="${s.focusText}"` : "",
      s.spotlight ? "spotlight=on" : "",
    ].filter(Boolean);
    lines.push(`- **Camera**: ${camParts.join(", ")}`);
    if (s.selector || s.fallbackText || s.url || s.text) {
      lines.push(
        `- **Target**: ${[
          s.url ? `url=${s.url}` : "",
          s.selector ? `selector=\`${s.selector}\`` : "",
          s.fallbackText ? `text="${s.fallbackText}"` : "",
          s.text ? `input="${s.text}"` : "",
          s.scrollY !== undefined ? `scrollY=${s.scrollY}` : "",
        ]
          .filter(Boolean)
          .join(" | ")}`
      );
    }
    lines.push("");
  });

  if (storyboard.outroCard) {
    lines.push(
      "## Closing Summary Card",
      `- **Title**: ${storyboard.outroCard.title}`,
      ...(storyboard.outroCard.subtitle ? [`- **Subtitle**: ${storyboard.outroCard.subtitle}`] : []),
      ...(storyboard.outroCard.highlights?.length
        ? [`- **Highlights**: ${storyboard.outroCard.highlights.join(" · ")}`]
        : []),
      ""
    );
  }

  return lines.join("\n");
}

export function saveStoryboard(storyboard: DemoStoryboard, filePath: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(storyboard, null, 2), "utf8");
  return filePath;
}

export function loadStoryboard(filePath: string): DemoStoryboard {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as DemoStoryboard;
}
