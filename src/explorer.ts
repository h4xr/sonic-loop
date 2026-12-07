import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { launchBrowser } from "./browser.js";
import { getSonicLoopPaths } from "./config.js";
import type {
  ControlCategory,
  DiscoveredControl,
  DiscoveredScreen,
  ProductUnderstanding,
  ScreenKind,
  ScreenTransition,
  SourceRepoContext,
} from "./types.js";

const UNSAFE_ACTION_PATTERN =
  /\b(delete|remove|destroy|drop|reset|logout|log out|sign out|signout|unsubscribe|cancel subscription|deactivate|billing|checkout|pay now|purchase|buy now|charge|revoke|purge|wipe|terminate|archive all)\b/i;

const AUTH_CONTROL_PATTERN =
  /\b(sign in|log in|login|signin|sign up|signup|register|provision|create account|create.*tenant|create.*workspace|create.*organization|forgot password|reset password)\b/i;

const THEME_TOGGLE_PATTERN = /\b(dark|light|theme|color theme|appearance|mode)\b/i;

const ACCOUNT_SWITCHER_PATTERN =
  /\b(owner|admin|member|tnt_[a-z0-9]+|org_[a-z0-9]+|switch workspace|switch tenant|switch org|account menu)\b/i;

const DOWNLOAD_OR_UTILITY_PATTERN =
  /\b(download|export|sarif|report\.md|\.csv|\.pdf|\.json|copy|copied|clipboard|back to|all analysis runs)\b/i;

const CTA_MODAL_PATTERN =
  /^(\+\s*)?(new|create|add|analyze|import|upload|invite|connect|launch|start)\b/i;

export function isSafeActionLabel(label: string, href = ""): boolean {
  const combined = `${label} ${href}`;
  if (UNSAFE_ACTION_PATTERN.test(combined)) return false;
  if (/^(mailto:|tel:|javascript:)/i.test(href.trim())) return false;
  return true;
}

export function isLocalOrigin(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function getSavedProductSessionPath(urlStr: string, overrideHome?: string): string {
  const paths = getSonicLoopPaths(overrideHome);
  const sessionsDir = paths.sessionsDir;
  fs.mkdirSync(sessionsDir, { recursive: true });
  const origin = new URL(urlStr).origin;
  const slug = origin
    .replace(/^https?:\/\//, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "");
  const hash = crypto.createHash("sha256").update(origin).digest("hex").slice(0, 8);
  return path.join(sessionsDir, `${slug}-${hash}.json`);
}

function extractCleanReadmeHighlights(readme: string): string[] {
  const withoutCode = readme.replace(/```[\s\S]*?```/g, "\n\n");
  // Split into paragraphs / bullet items so wrapped multi-line sentences stay intact
  const blocks = withoutCode
    .split(/\r?\n(?:\s*\r?\n|(?=\s*[-*•#]))/)
    .map((b) => b.trim())
    .filter(Boolean);
  const highlights: string[] = [];

  for (const raw of blocks) {
    if (raw.startsWith("#") || raw.startsWith("|")) continue;
    const cleaned = raw
      .replace(/^[-*•]\s+/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    // Extract the first complete sentence so captions are never mid-sentence fragments
    const firstSentence = (cleaned.split(/(?<=[.!?])\s+/)[0] || cleaned).trim();
    if (!firstSentence || firstSentence.length < 28 || firstSentence.length > 165) continue;
    if (!/^[A-Z]/.test(firstSentence)) continue;
    if (/^(Prerequisites|Installation|Setup|Getting started|Usage|License|Contributing|Table of contents|Requirements|Python|Node|Npm|Pip|Brew|Docker)/i.test(firstSentence)) {
      continue;
    }
    if (/^(\.venv|pip install|npm |yarn |pnpm |git clone|curl |http)/i.test(firstSentence)) {
      continue;
    }
    highlights.push(firstSentence);
    if (highlights.length >= 6) break;
  }
  return highlights;
}

export function analyzeLocalSourceDir(sourceDir: string): SourceRepoContext | undefined {
  if (!sourceDir || !fs.existsSync(sourceDir)) return undefined;
  const ctx: SourceRepoContext = {
    sourceDir: path.resolve(sourceDir),
    detectedStack: [],
  };

  const pkgPath = path.join(sourceDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      ctx.packageName = pkg.name;
      ctx.description = pkg.description;
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const [dep, label] of [
        ["next", "Next.js"],
        ["react", "React"],
        ["vue", "Vue"],
        ["svelte", "Svelte"],
        ["electron", "Electron"],
        ["tailwindcss", "Tailwind CSS"],
        ["express", "Express"],
        ["vite", "Vite"],
      ] as const) {
        if (dep in allDeps) ctx.detectedStack.push(label);
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  for (const readmeName of ["README.md", "readme.md", "Readme.md"]) {
    const readmePath = path.join(sourceDir, readmeName);
    if (fs.existsSync(readmePath)) {
      const fullReadme = fs.readFileSync(readmePath, "utf8");
      ctx.readmeExcerpt = fullReadme.slice(0, 4500).trim();
      ctx.readmeHighlights = extractCleanReadmeHighlights(fullReadme);
      break;
    }
  }

  if (fs.existsSync(path.join(sourceDir, "Package.swift"))) {
    ctx.detectedStack.push("Swift / macOS");
  }
  if (fs.existsSync(path.join(sourceDir, "Cargo.toml"))) {
    ctx.detectedStack.push("Rust");
  }
  if (fs.existsSync(path.join(sourceDir, "pyproject.toml"))) {
    ctx.detectedStack.push("Python");
    try {
      const py = fs.readFileSync(path.join(sourceDir, "pyproject.toml"), "utf8");
      const m = py.match(/description\s*=\s*"([^"]+)"/);
      if (m && !ctx.description) ctx.description = m[1];
    } catch {
      // ignore
    }
  }

  return ctx;
}

interface AuthGateProbe {
  isAuthGate: boolean;
  hasPasswordInput: boolean;
  hasSignupSubmit: boolean;
  signupTabSelector?: string;
  submitSelector?: string;
  submitLabel?: string;
  fields: Array<{
    index: number;
    selector: string;
    tag: string;
    inputType: string;
    name: string;
    id: string;
    placeholder: string;
    label: string;
    required: boolean;
    checked: boolean;
    value: string;
  }>;
}

export async function detectAuthGate(page: Page): Promise<AuthGateProbe> {
  return (await page
    .evaluate(
      `(() => {
      function isVisible(el) {
        const s = window.getComputedStyle(el);
        if (s.display === "none" || s.visibility === "hidden" || parseFloat(s.opacity || "1") === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
      }
      function getFieldLabel(el) {
        if (el.id) {
          const explicit = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (explicit) return (explicit.textContent || "").replace(/\\s+/g, " ").trim();
        }
        const parentLabel = el.closest("label");
        if (parentLabel) return (parentLabel.textContent || "").replace(/\\s+/g, " ").trim();
        const container = el.closest("div, fieldset, section");
        if (container) {
          const lbl = container.querySelector("label");
          if (lbl) return (lbl.textContent || "").replace(/\\s+/g, " ").trim();
        }
        return (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "").trim();
      }
      function buildInputSelector(el, idx) {
        if (el.id && /^[a-zA-Z][\\w-]*$/.test(el.id)) return "#" + el.id;
        const name = el.getAttribute("name");
        if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        const ph = el.getAttribute("placeholder");
        if (ph) return el.tagName.toLowerCase() + '[placeholder="' + ph.replace(/"/g, '\\\\"') + '"]';
        const aria = el.getAttribute("aria-label");
        if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
        return el.tagName.toLowerCase() + '[data-stk-auth-idx="' + idx + '"]';
      }

      const inputs = Array.from(document.querySelectorAll("input, textarea")).filter(isVisible);
      const hasPasswordInput = inputs.some((el) => (el.getAttribute("type") || "").toLowerCase() === "password");
      const navCount = Array.from(document.querySelectorAll("nav a, aside a, aside button, [role='navigation'] a, [role='navigation'] button")).filter(isVisible).length;
      const hasAppShell = Boolean(document.querySelector("aside")) && navCount >= 3;
      const hasOpenModalOverlay = Array.from(
        document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0')
      ).some((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > window.innerWidth * 0.35 && r.height > window.innerHeight * 0.25;
      });
      if (hasAppShell || hasOpenModalOverlay) {
        return {
          isAuthGate: false,
          hasPasswordInput: false,
          hasSignupSubmit: false,
          signupTabSelector: "",
          submitSelector: "",
          submitLabel: "",
          fields: [],
        };
      }

      const bodyText = (document.body.innerText || "").slice(0, 1800);
      const authTextMatch = /\\b(sign in|log in|provision organization|create isolated tenant|create account|create workspace|get started|register|password|sign up)\\b/i.test(bodyText);

      const buttons = Array.from(document.querySelectorAll("button, input[type='submit']")).filter(isVisible);
      let signupTabSelector = "";
      let submitSelector = "";
      let submitLabel = "";
      let hasSignupSubmit = false;

      for (const b of buttons) {
        const text = (b.innerText || b.getAttribute("value") || "").replace(/\\s+/g, " ").trim();
        if (!text) continue;
        const typeAttr = (b.getAttribute("type") || "").toLowerCase();
        const isSignupWord = /\\b(provision|create.*tenant|create.*org|create.*workspace|create account|sign up|register|get started|continue)\\b/i.test(text);
        const isSubmitLike = typeAttr === "submit" || /\\b(create|provision|continue|sign up|register|sign in|log in|submit|enter|start)\\b/i.test(text);
        const sel = b.id && /^[a-zA-Z][\\w-]*$/.test(b.id)
          ? "#" + b.id
          : 'button:has-text("' + text.replace(/"/g, '\\\\"') + '")';

        if (!signupTabSelector && /\\b(provision|sign up|register|create org|new tenant)\\b/i.test(text) && typeAttr !== "submit") {
          signupTabSelector = sel;
        }
        if (isSubmitLike && (!submitSelector || isSignupWord || typeAttr === "submit")) {
          if (isSignupWord || typeAttr === "submit" || !submitSelector) {
            submitSelector = sel;
            submitLabel = text;
            if (isSignupWord) hasSignupSubmit = true;
          }
        }
      }

      const fields = inputs.map((el, idx) => {
        el.setAttribute("data-stk-auth-idx", String(idx));
        return {
          index: idx,
          selector: buildInputSelector(el, idx),
          tag: el.tagName.toLowerCase(),
          inputType: (el.getAttribute("type") || "text").toLowerCase(),
          name: el.getAttribute("name") || "",
          id: el.id || "",
          placeholder: el.getAttribute("placeholder") || "",
          label: getFieldLabel(el),
          required: Boolean(el.required || el.getAttribute("aria-required") === "true"),
          checked: Boolean(el.checked),
          value: el.value || "",
        };
      });

      const isAuthGate =
        (hasPasswordInput && navCount <= 4) ||
        (authTextMatch && inputs.length >= 2 && Boolean(submitSelector) && navCount <= 3);

      return {
        isAuthGate,
        hasPasswordInput,
        hasSignupSubmit,
        signupTabSelector,
        submitSelector,
        submitLabel,
        fields,
      };
    })()`
    )
    .catch(() => ({
      isAuthGate: false,
      hasPasswordInput: false,
      hasSignupSubmit: false,
      fields: [],
    }))) as AuthGateProbe;
}

function chooseSemanticFieldValue(
  field: AuthGateProbe["fields"][number],
  productName: string,
  uniqueTag: string
): string {
  const hint = `${field.label} ${field.placeholder} ${field.name} ${field.id}`.toLowerCase();
  const ph = field.placeholder.trim();

  if (field.inputType === "password" || /password|passcode/i.test(hint)) {
    return "DemoPass!2026";
  }
  if (field.inputType === "email" || /\b(e-?mail|work email)\b/i.test(hint)) {
    return `demo.${uniqueTag}@acme-sec.io`;
  }
  if (/\b(slug|subdomain|handle|tenant id|workspace id)\b/i.test(hint)) {
    return `acme-demo-${uniqueTag}`;
  }
  if (/\b(org|organization|tenant|company|workspace|team)\b/i.test(hint)) {
    if (ph && ph.length >= 3 && ph.length <= 40 && !/enter|type|example\.com|@|your/i.test(ph)) {
      return `${ph}`;
    }
    return "Acme Security Team";
  }
  if (/\b(full name|your name|first name|name)\b/i.test(hint)) {
    if (ph && /^[A-Z][a-z]+\s+[A-Z][a-z]+/.test(ph)) return ph;
    return "Alex Chen";
  }
  if (field.inputType === "url" || /\b(url|website|repo|repository|github)\b/i.test(hint)) {
    if (/^https?:\/\//i.test(ph)) return ph;
    return "https://github.com/acme/java-payments-service";
  }
  if (/\b(username|user)\b/i.test(hint)) {
    return `alex_${uniqueTag}`;
  }
  if (ph && ph.length >= 2 && ph.length <= 45 && !/enter|type|optional|min \d/i.test(ph)) {
    return ph;
  }
  return `${productName} Demo`;
}

export async function tryAutoProvisionLocalSandbox(
  page: Page,
  productName: string
): Promise<boolean> {
  let probe = await detectAuthGate(page);
  if (!probe.isAuthGate) return false;

  // If currently on a Sign In view and there's a Provision / Sign Up tab, switch to it first
  if (!probe.hasSignupSubmit && probe.signupTabSelector) {
    const tab = page.locator(probe.signupTabSelector).first();
    if (await tab.isVisible().catch(() => false)) {
      await tab.click().catch(() => {});
      await page.waitForTimeout(400);
      probe = await detectAuthGate(page);
    }
  }

  if (!probe.hasSignupSubmit || !probe.submitSelector) {
    return false;
  }

  const uniqueTag = String(Date.now()).slice(-5);

  for (const field of probe.fields) {
    try {
      const loc = page.locator(field.selector).first();
      if (!(await loc.isVisible().catch(() => false))) continue;

      if (field.inputType === "checkbox") {
        if (!field.checked) {
          await loc.check().catch(() => loc.click().catch(() => {}));
        }
        continue;
      }
      if (field.inputType === "hidden" || field.inputType === "submit" || field.inputType === "button") {
        continue;
      }

      const value = chooseSemanticFieldValue(field, productName, uniqueTag);
      await loc.click().catch(() => {});
      await loc.fill(value);
      await page.waitForTimeout(80);
    } catch {
      // Ignore individual non-editable inputs
    }
  }

  // Click the primary provisioning / create button
  const submitLoc = page.locator(probe.submitSelector).first();
  if (!(await submitLoc.isVisible().catch(() => false))) return false;
  await submitLoc.click().catch(() => {});

  // Wait up to 6s for SPA transition / redirect out of the auth gate
  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    await page.waitForLoadState("networkidle", { timeout: 1200 }).catch(() => {});
    await page.waitForTimeout(450);
    const after = await detectAuthGate(page);
    if (!after.isAuthGate) {
      await page.waitForTimeout(500);
      return true;
    }
  }
  return false;
}

export async function waitForPageAsyncData(page: Page, maxWaitMs = 8_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  let cleanChecks = 0;
  while (Date.now() < deadline) {
    const isLoading = await page
      .evaluate(() => {
        const txt = document.querySelector("main")?.textContent || document.body?.textContent || "";
        return /\bLoading\s+[^.!?\n]{2,75}(?:\.\.\.|…)/i.test(txt);
      })
      .catch(() => false);
    if (!isLoading) {
      cleanChecks++;
      if (cleanChecks >= 2) return;
      await page.waitForTimeout(220);
    } else {
      cleanChecks = 0;
      await page.waitForTimeout(240);
    }
  }
}

export async function dismissOpenOverlays(page: Page): Promise<void> {
  const hasOverlay = async () =>
    (await page
      .evaluate(
        `(() => {
          const els = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0, [role="menu"]'));
          return els.some((el) => {
            const st = window.getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 120 && r.height > 80;
          });
        })()`
      )
      .catch(() => false)) as boolean;

  if (!(await hasOverlay())) return;

  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(200);
  if (!(await hasOverlay())) return;

  const closeSelectors = [
    '[role="dialog"] button[aria-label*="close" i]',
    '[role="dialog"] button:has-text("Cancel")',
    '[role="dialog"] button:has-text("Close")',
    '.fixed.inset-0 button[aria-label*="close" i]',
    '.fixed.inset-0 button:has-text("Cancel")',
    '.fixed.inset-0 button:has-text("Close")',
    '.fixed.inset-0 button:has-text("×")',
    '.fixed.inset-0 button:has(svg)',
  ];
  for (const sel of closeSelectors) {
    const loc = page.locator(sel).first();
    if (await loc.isVisible().catch(() => false)) {
      await loc.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(220);
      if (!(await hasOverlay())) return;
    }
  }

  await page.mouse.click(12, 12).catch(() => {});
  await page.waitForTimeout(180);
}

export async function trySeedEmptyLocalWorkspace(
  page: Page,
  onStatus: (msg: string) => void
): Promise<boolean> {
  // Check whether the current local workspace is in an empty state with a sample/snapshot import CTA
  const probe = (await page
    .evaluate(
      `(() => {
        function isVisible(el) {
          const st = window.getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 4 && r.height > 4;
        }
        const main = document.querySelector("main, [role='main']") || document.body;
        const text = (main.innerText || "").replace(/\\s+/g, " ").trim();
        const rows = Array.from(main.querySelectorAll("tbody tr")).filter(isVisible).length;
        const looksEmpty =
          rows === 0 &&
          /\\b(workspace provisioned|no .+ yet|no data|empty|import .*snapshot|load sample|try sample|get started|0 \\/ 0|0 \\(0 verified\\))\\b/i.test(text);
        if (!looksEmpty) return { looksEmpty: false, triggerSelector: "" };

        const buttons = Array.from(document.querySelectorAll("main button, aside button, button")).filter(isVisible);
        const preferred =
          buttons.find((b) => /\\b(import.*snapshot|load sample|seed demo|try sample|import demo|point to .* import)\\b/i.test(b.innerText || "")) ||
          buttons.find((b) => /\\b(analyze github repo|new repository scan|new scan|import)\\b/i.test(b.innerText || ""));
        if (!preferred) return { looksEmpty: true, triggerSelector: "" };
        const label = (preferred.innerText || "").replace(/\\s+/g, " ").trim();
        const sel = preferred.id && /^[a-zA-Z][\\w-]*$/.test(preferred.id)
          ? "#" + preferred.id
          : 'button:has-text("' + label.replace(/"/g, '\\\\"') + '")';
        return { looksEmpty: true, triggerSelector: sel, triggerLabel: label };
      })()`
    )
    .catch(() => ({ looksEmpty: false, triggerSelector: "" }))) as {
    looksEmpty: boolean;
    triggerSelector: string;
    triggerLabel?: string;
  };

  if (!probe.looksEmpty || !probe.triggerSelector) return false;

  const triggerLoc = page.locator(probe.triggerSelector).first();
  if (!(await triggerLoc.isVisible().catch(() => false))) return false;
  await triggerLoc.click({ timeout: 3_000 }).catch(() => {});
  await page.waitForTimeout(450);

  // If a modal/panel opened with a Sample / Snapshot Import tab, switch to it (scope inside modal first!)
  const modalTab = page
    .locator('[role="dialog"] button, [aria-modal="true"] button, .fixed.inset-0 button, [role="dialog"] [role="tab"], .fixed.inset-0 [role="tab"]')
    .filter({ hasText: /\b(import.*snapshot|sample|demo data|prebuilt|example run)\b/i })
    .first();
  if (await modalTab.isVisible().catch(() => false)) {
    await modalTab.click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(450);
  } else {
    const pageTab = page
      .locator("main [role='tab'], [role='tab']")
      .filter({ hasText: /\b(import.*snapshot|sample|demo data|prebuilt|example run)\b/i })
      .first();
    if (await pageTab.isVisible().catch(() => false)) {
      await pageTab.click({ timeout: 3_000 }).catch(() => {});
      await page.waitForTimeout(450);
    }
  }

  // Pick the richest non-zero radio/card item (e.g., snapshot with real findings rather than 0 findings)
  const picked = (await page
    .evaluate(
      `(() => {
        function isVisible(el) {
          const st = window.getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 2 && r.height > 2;
        }
        const dialog =
          document.querySelector('[role="dialog"], [aria-modal="true"], .fixed.inset-0 > div') ||
          document.querySelector("main") ||
          document.body;

        const radios = Array.from(dialog.querySelectorAll('input[type="radio"]'));
        if (radios.length > 0) {
          let bestIdx = 0;
          let bestScore = -1;
          for (let idx = 0; idx < radios.length; idx++) {
            const r = radios[idx];
            const container = r.closest("label") || r.closest("li") || r.closest("div") || r.parentElement;
            const txt = (container?.innerText || "").replace(/\\s+/g, " ").trim();
            const findingsMatch = txt.match(/(\\d+)\\s*(finding|vuln|issue|alert|item|result)/i);
            const findingsCount = findingsMatch ? parseInt(findingsMatch[1], 10) : 0;
            const isApp = /\\bmode:\\s*app\\b/i.test(txt);
            let score = 0;
            if (findingsCount > 0) score += 50 + Math.min(40, Math.round(Math.log10(findingsCount + 1) * 18));
            if (findingsCount === 0) score -= 20;
            if (isApp) score += 10;
            if (score > bestScore) {
              bestScore = score;
              bestIdx = idx;
            }
          }
          const bestRadio = radios[bestIdx];
          const chosenText = ((bestRadio.closest("label, div") || bestRadio).innerText || "").replace(/\\s+/g, " ").trim().slice(0, 60);
          return { selected: true, bestIdx, chosenText };
        }
        return { selected: false, bestIdx: -1, chosenText: "" };
      })()`
    )
    .catch(() => ({ selected: false, bestIdx: -1, chosenText: "" }))) as {
    selected: boolean;
    bestIdx: number;
    chosenText: string;
  };

  if (!picked.selected || picked.bestIdx < 0) {
    await dismissOpenOverlays(page);
    return false;
  }

  // Click the radio via Playwright so React/Vue controlled state updates reliably
  const radioLoc = page
    .locator('[role="dialog"] input[type="radio"], .fixed.inset-0 input[type="radio"], main input[type="radio"]')
    .nth(picked.bestIdx);
  if (await radioLoc.isVisible().catch(() => false)) {
    await radioLoc.check({ force: true, timeout: 2_500 }).catch(async () => {
      await radioLoc.click({ force: true, timeout: 2_500 }).catch(() => {});
    });
  }

  onStatus(`Detected empty sandbox workspace — importing sample dataset (${picked.chosenText || "snapshot"}) for a realistic product demo...`);
  await page.waitForTimeout(300);

  // IMPORTANT: Check modal/dialog buttons FIRST in a separate locator so underlying <main> buttons in earlier DOM order never shadow modal submit buttons!
  const modalSubmitBtn = page
    .locator('[role="dialog"] button:not([role="tab"]), [aria-modal="true"] button:not([role="tab"]), .fixed.inset-0 button:not([role="tab"])')
    .filter({ hasText: /\b(import into|import snapshot|load sample|seed demo|import run|apply sample)\b/i })
    .last();

  const fallbackMainBtn = page
    .locator("main button:not([role='tab'])")
    .filter({ hasText: /\b(import into|load sample|seed demo|import run|apply sample)\b/i })
    .first();

  const importBtn = (await modalSubmitBtn.isVisible().catch(() => false))
    ? modalSubmitBtn
    : fallbackMainBtn;

  if (!(await importBtn.isVisible().catch(() => false))) {
    await dismissOpenOverlays(page);
    return false;
  }

  await importBtn.click({ timeout: 4_000 }).catch(() => {});

  // Wait up to 20s for sample/snapshot import completion and modal close
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await page.waitForLoadState("networkidle", { timeout: 1_500 }).catch(() => {});
    await page.waitForTimeout(450);
    const stillOpen = await page
      .locator('[role="dialog"], .fixed.inset-0')
      .first()
      .isVisible()
      .catch(() => false);
    if (!stillOpen) {
      await page.waitForTimeout(750);
      return true;
    }
  }
  await dismissOpenOverlays(page);
  return false;
}

async function captureScreenState(
  page: Page,
  screenId: string,
  screenshotsDir: string,
  origin: string
): Promise<{ screen: DiscoveredScreen; fingerprint: string }> {
  const data = (await page.evaluate(
    `((allowedOrigin) => {
      function isVisible(el) {
        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          parseFloat(style.opacity || "1") === 0
        ) {
          return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
      }

      function getFieldLabel(el) {
        if (el.id) {
          const explicit = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (explicit) return (explicit.textContent || "").replace(/\\s+/g, " ").trim();
        }
        const parentLabel = el.closest("label");
        if (parentLabel) return (parentLabel.textContent || "").replace(/\\s+/g, " ").trim();
        const container = el.closest("div, fieldset");
        if (container) {
          const lbl = container.querySelector("label");
          if (lbl && lbl.textContent && lbl.textContent.trim().length < 60) {
            return lbl.textContent.replace(/\\s+/g, " ").trim();
          }
        }
        return "";
      }

      function buildStableSelector(el) {
        const tag = el.tagName.toLowerCase();
        const id = el.getAttribute("id");
        if (id && /^[a-zA-Z][\\w-]*$/.test(id)) return "#" + id;
        const testId =
          el.getAttribute("data-testid") ||
          el.getAttribute("data-test") ||
          el.getAttribute("data-cy");
        if (testId) return '[data-testid="' + testId + '"]';
        const aria = el.getAttribute("aria-label");
        if (aria && aria.length < 64) {
          return tag + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
        }
        if (tag === "input" || tag === "textarea") {
          const name = el.getAttribute("name");
          if (name) return tag + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
          const ph = el.getAttribute("placeholder");
          if (ph && ph.length < 64) return tag + '[placeholder="' + ph.replace(/"/g, '\\\\"') + '"]';
          const type = el.getAttribute("type");
          if (type) return tag + '[type="' + type.replace(/"/g, '\\\\"') + '"]';
          return tag;
        }
        if (tag === "a") {
          const hrefAttr = el.getAttribute("href");
          if (hrefAttr && hrefAttr.length < 100 && !hrefAttr.startsWith("javascript:")) {
            return 'a[href="' + hrefAttr.replace(/"/g, '\\\\"') + '"]';
          }
        }
        if (tag === "tr") {
          const tbody = el.closest("tbody");
          if (tbody) {
            const rows = Array.from(tbody.querySelectorAll(":scope > tr"));
            const rIdx = rows.indexOf(el) + 1;
            if (rIdx > 0) return "main tbody tr:nth-of-type(" + rIdx + ")";
          }
          return buildElementPath(el) || "tbody tr";
        }
        const text = (el.innerText || "").replace(/\\s+/g, " ").trim();
        if (text && text.length > 0 && text.length < 52) {
          const role = el.getAttribute("role");
          if (role === "tab") {
            return '[role="tab"]:has-text("' + text.replace(/"/g, '\\\\"') + '")';
          }
          if (el.closest("aside, nav")) {
            const container = el.closest("aside") ? "aside" : "nav";
            return container + ' ' + tag + ':has-text("' + text.replace(/"/g, '\\\\"') + '")';
          }
          if (el.closest("main")) {
            return 'main ' + tag + ':has-text("' + text.replace(/"/g, '\\\\"') + '")';
          }
          return tag + ':has-text("' + text.replace(/"/g, '\\\\"') + '")';
        }
        return tag;
      }

      function buildElementPath(el) {
        if (!el || el === document.body) return "";
        const id = el.getAttribute("id");
        if (id && /^[a-zA-Z][\\w-]*$/.test(id)) return "#" + id;
        const testId = el.getAttribute("data-testid");
        if (testId) return '[data-testid="' + testId + '"]';
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {
          const tag = cur.tagName.toLowerCase();
          if (cur.id && /^[a-zA-Z][\\w-]*$/.test(cur.id)) {
            parts.unshift("#" + cur.id);
            break;
          }
          const parent = cur.parentElement;
          if (!parent) {
            parts.unshift(tag);
            break;
          }
          const sameTag = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
          if (sameTag.length > 1) {
            const idx = sameTag.indexOf(cur) + 1;
            parts.unshift(tag + ":nth-of-type(" + idx + ")");
          } else {
            parts.unshift(tag);
          }
          if (tag === "main" || cur.getAttribute("role") === "dialog") break;
          cur = parent;
        }
        return parts.join(" > ");
      }

      const activeDialog = Array.from(
        document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0 > div')
      ).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 320 && r.width <= 1260 && r.height >= 180 && r.height <= window.innerHeight + 8;
      });
      const dialogRect = activeDialog ? activeDialog.getBoundingClientRect() : null;
      const isSlideOverDrawer = Boolean(
        dialogRect &&
          dialogRect.height >= window.innerHeight * 0.82 &&
          (dialogRect.right >= window.innerWidth - 20 || dialogRect.left <= 20) &&
          dialogRect.width <= window.innerWidth * 0.82
      );
      const isModal = Boolean(activeDialog) && !isSlideOverDrawer;
      const hasInspectorDrawer = isSlideOverDrawer;

      const mainRoot =
        activeDialog ||
        document.querySelector("main, [role='main'], .main-content, #main") ||
        document.body;

      const mainHeadings = Array.from(mainRoot.querySelectorAll("h1, h2, h3"))
        .filter(isVisible)
        .map((h) => (h.textContent || "").replace(/\\s+/g, " ").trim())
        .filter((t) => t.length > 0 && t.length < 110)
        .slice(0, 12);

      const allHeadings = Array.from(document.querySelectorAll("h1, h2, h3"))
        .filter(isVisible)
        .map((h) => (h.textContent || "").replace(/\\s+/g, " ").trim())
        .filter((t) => t.length > 0 && t.length < 110)
        .slice(0, 12);

      const headings = mainHeadings.length > 0 ? mainHeadings : allHeadings;
      const heroHeading =
        Array.from(mainRoot.querySelectorAll("h1, h2, h3"))
          .filter(isVisible)
          .map((h) => (h.textContent || "").replace(/\\s+/g, " ").trim())
          .find((t) => t.length > 1) ||
        headings[0] ||
        document.title;

      const controlQuery =
        '[role="tab"], [role="menuitem"], button, a[href], input[type="search"], input[type="text"], input[type="url"], input:not([type]), textarea, tbody tr[role="button"], tbody tr[onclick], tbody tr[class*="cursor-pointer"], [data-clickable]';
      const rawControls = activeDialog
        ? [
            ...Array.from(activeDialog.querySelectorAll(controlQuery)),
            ...Array.from(document.querySelectorAll("aside a, aside button, nav a, nav button, header a, header button")),
          ]
        : Array.from(
            document.querySelectorAll(
              "aside a, aside button, nav a, nav button, header a, header button, " + controlQuery
            )
          );

      const seenKeys = new Set();
      const controls = [];
      let idx = 1;

      for (const el of rawControls) {
        if (controls.length >= 65) break;
        if (!isVisible(el)) continue;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;

        const tag = el.tagName.toLowerCase();
        const href = tag === "a" ? el.href || "" : "";
        if (href && href.startsWith("http")) {
          try {
            if (new URL(href).origin !== allowedOrigin) continue;
          } catch {
            continue;
          }
        }

        const role =
          el.getAttribute("role") ||
          (tag === "a"
            ? "link"
            : tag === "button"
              ? "button"
              : tag === "input" || tag === "textarea"
                ? "textbox"
                : tag === "tr"
                  ? "row"
                  : tag);
        const placeholder = el.getAttribute("placeholder") || "";
        const ariaLabel = el.getAttribute("aria-label") || "";
        const fieldLabel = tag === "input" || tag === "textarea" ? getFieldLabel(el) : "";
        const rowFirstLine =
          tag === "tr"
            ? ((el.querySelector("td")?.innerText || el.innerText || "").split(/\\r?\\n/)[0] || "").trim()
            : "";
        const label = (
          rowFirstLine ||
          ariaLabel ||
          el.innerText ||
          fieldLabel ||
          placeholder ||
          el.getAttribute("title") ||
          ""
        )
          .replace(/\\s+/g, " ")
          .trim()
          .slice(0, 80);

        if (!label && role !== "textbox") continue;

        const inNav = Boolean(el.closest("aside, nav, header, [role='navigation']"));
        const inMainContent = Boolean(mainRoot !== document.body ? mainRoot.contains(el) : !inNav);
        const parentEl = el.parentElement;
        const siblingBtns = parentEl
          ? Array.from(parentEl.children).filter((ch) => ch.tagName === "BUTTON" && isVisible(ch))
          : [];
        const isInlineTabGroup =
          tag === "button" &&
          inMainContent &&
          siblingBtns.length >= 2 &&
          siblingBtns.length <= 10 &&
          !/\\b(cancel|submit|save|delete|close|confirm|mark|download|export|sarif|report\\.md|copy)\\b/i.test(label);
        const isTab = role === "tab" || Boolean(el.closest("[role='tablist']")) || isInlineTabGroup;

        let category = "action";
        if (role === "textbox") category = "input";
        else if (/\\b(dark|light|theme|color theme|dark mode|light mode|appearance)\\b/i.test(label + " " + ariaLabel)) category = "theme";
        else if (isTab) category = "tab";
        else if (inNav) category = "nav";
        else if (tag === "tr" || /\\b(view|inspect|details|open|expand|trace|explore)\\b/i.test(label)) category = "detail";

        const selector = buildStableSelector(el);
        const dedupeKey = category + "|" + role + "|" + label.toLowerCase() + "|" + href;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        controls.push({
          ref: "c" + (idx++),
          role,
          label,
          selector,
          href,
          inputType: tag === "input" ? el.type || "text" : "",
          category,
          fieldLabel,
          placeholder,
          nameAttr: el.getAttribute("name") || "",
          inMainContent,
        });
      }

      // Pick the best safe interactive demo input (prefer search/filter/repo-url inside mainRoot; NEVER auth/password/email/org/api-key)
      const demoInput =
        controls.find(
          (c) =>
            c.role === "textbox" &&
            c.inMainContent &&
            (c.inputType === "search" || c.inputType === "url" || /\\b(search|filter|query|ask|prompt|find|repository|repo url|cve|rule)\\b/i.test(c.label + " " + c.placeholder + " " + c.fieldLabel)) &&
            !/(password|email|card|cvv|ssn|token|pat|secret|api key|key label|key name|tenant|organization|slug)/i.test(c.label + " " + c.placeholder + " " + c.fieldLabel + " " + c.inputType)
        ) ||
        controls.find(
          (c) =>
            c.role === "textbox" &&
            c.inMainContent &&
            !/(password|email|card|cvv|ssn|token|pat|secret|api key|key label|key name|tenant|organization|slug|your name|full name)/i.test(c.label + " " + c.placeholder + " " + c.fieldLabel + " " + c.inputType)
        );

      // Extract visible KPI metrics / numbers in main content
      const metrics = [];
      const statCandidates = Array.from(mainRoot.querySelectorAll("[class*='stat'], [class*='metric'], [class*='kpi'], [class*='card'], [class*='rounded-xl'], [class*='rounded-2xl'], dl > div, section > div"));
      for (const card of statCandidates) {
        if (metrics.length >= 6) break;
        if (!isVisible(card)) continue;
        const txt = (card.innerText || "").replace(/\\s+/g, " ").trim();
        if (txt.length >= 4 && txt.length <= 68 && /\\d/.test(txt) && !metrics.includes(txt)) {
          metrics.push(txt);
        }
      }

      // Find best visual focal element on this screen (works for semantic HTML AND Tailwind utility cards/grids!)
      let highlightTargetSelector = "";
      let highlightTargetLabel = "";
      const visualTargets = Array.from(
        mainRoot.querySelectorAll(
          "table, pre, code, canvas, .grid, [class*='grid-cols'], [class*='chart'], [class*='graph'], [class*='card'], [class*='panel'], [class*='rounded-xl'][class*='border'], [class*='rounded-2xl'][class*='border'], section"
        )
      ).filter((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 300 && r.width <= 1220 && r.height >= 100 && r.height <= 640 && r.top >= 40 && r.top < 680;
      });
      if (isModal && activeDialog) {
        highlightTargetSelector = buildElementPath(activeDialog);
        highlightTargetLabel = heroHeading;
      } else if (visualTargets.length > 0) {
        const best = visualTargets[0];
        highlightTargetSelector = buildElementPath(best);
        highlightTargetLabel = (best.querySelector("h2, h3, h4, th")?.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 50);
      }

      const metaDesc =
        document.querySelector('meta[name="description"]')?.getAttribute("content") || "";
      const paragraphs = Array.from(mainRoot.querySelectorAll("p, [class*='subtitle'], [class*='desc'], li"))
        .filter(isVisible)
        .map((p) => (p.textContent || "").replace(/\\s+/g, " ").trim())
        .filter((t) => t.length >= 22 && t.length <= 240 && !/^(copyright|©|all rights)/i.test(t))
        .slice(0, 6);

      const summary = paragraphs.slice(0, 2).join(" ") || metaDesc || headings.slice(0, 2).join(" — ");

      // Measure inner scrollable containers (e.g. slide-over drawers or overflow-y-auto main panes)
      const innerScrollHeights = Array.from(document.querySelectorAll("div, main, section, aside"))
        .filter((el) => {
          if (!isVisible(el)) return false;
          const st = window.getComputedStyle(el);
          return (st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 80;
        })
        .map((el) => el.scrollHeight);
      const scrollableHeight = Math.max(document.documentElement.scrollHeight, ...innerScrollHeights, 0);

      // Extract a 100% grounded search/filter term that ACTUALLY exists in visible rows on this screen
      let sampleSearchTerm = "";
      const visibleRowTexts = Array.from(mainRoot.querySelectorAll("tbody tr"))
        .filter(isVisible)
        .slice(0, 18)
        .map((r) => (r.innerText || "").replace(/\\s+/g, " ").trim())
        .filter((t) => t.length > 4);
      if (visibleRowTexts.length > 0) {
        const tokenCounts = new Map();
        const stopWords = new Set([
          "low", "medium", "high", "critical", "info", "completed", "running", "queued", "failed",
          "verified", "actionable", "open", "closed", "active", "idle", "needs", "human", "clean",
          "true", "false", "null", "none", "view", "details", "jan", "feb", "mar", "apr", "may",
          "jun", "jul", "aug", "sep", "oct", "nov", "dec", "unscored", "verdict", "conditional"
        ]);
        for (const rowTxt of visibleRowTexts) {
          const cweMatch = rowTxt.match(/\\b(CWE-\\d+|CVE-\\d{4}-\\d+)\\b/i);
          if (cweMatch) {
            const k = cweMatch[1].toUpperCase();
            tokenCounts.set(k, (tokenCounts.get(k) || 0) + 1);
          }
          const words = rowTxt.match(/\\b[a-zA-Z][a-zA-Z0-9._-]{3,20}\\b/g) || [];
          const rowSeen = new Set();
          for (const w of words) {
            const lw = w.toLowerCase();
            if (stopWords.has(lw) || /^\\d/.test(w) || /^[0-9a-f]{7,}$/i.test(w)) continue;
            if (rowSeen.has(lw)) continue;
            rowSeen.add(lw);
            tokenCounts.set(w, (tokenCounts.get(w) || 0) + 1);
          }
        }
        // Prefer CWE/CVE identifiers first, or tokens that narrow the list without matching 0 rows
        let bestTerm = "";
        let bestScore = -1;
        for (const [term, count] of tokenCounts.entries()) {
          let s = 10;
          if (/^(CWE-|CVE-)/i.test(term)) s += 50;
          else if (term.includes("-") || term.includes(".")) s += 18;
          if (visibleRowTexts.length >= 3 && count < visibleRowTexts.length) s += 20;
          if (count >= 1 && count <= 8) s += 10;
          if (s > bestScore) {
            bestScore = s;
            bestTerm = term;
          }
        }
        sampleSearchTerm = bestTerm;
      }

      // Visual richness scoring (0-100) so the Storyboard Director showcases the richest product views
      const tablesCount = Array.from(mainRoot.querySelectorAll("table")).filter(isVisible).length;
      const cardsCount = Array.from(mainRoot.querySelectorAll("article, [class*='card'], [class*='panel'], [class*='rounded-xl'][class*='border']")).filter(isVisible).length;
      const codeCount = Array.from(mainRoot.querySelectorAll("pre, code")).filter(isVisible).length;
      const chartSvgCount = Array.from(mainRoot.querySelectorAll("canvas, svg")).filter((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 60;
      }).length;
      const rowsCount = visibleRowTexts.length;
      const hasAppShell = Boolean(document.querySelector("aside")) && Array.from(document.querySelectorAll("aside button, aside a")).filter(isVisible).length >= 3;
      const hasPassword = !hasAppShell && !isModal && !hasInspectorDrawer && Array.from(document.querySelectorAll("input[type='password']")).some(isVisible);
      const fullMainText = (mainRoot.innerText || "").replace(/\\s+/g, " ").trim();
      const mainTextSig = fullMainText.slice(0, 240) + "||" + fullMainText.slice(460, 960);
      const looksEmptyView =
        rowsCount === 0 &&
        !hasInspectorDrawer &&
        !isModal &&
        /\\b(no .+ yet|not onboarded|no items|no records|nothing here yet|workspace provisioned|no analysis runs)\\b/i.test(fullMainText.slice(0, 600));

      let visualRichnessScore = 25;
      visualRichnessScore += Math.min(20, headings.length * 4);
      visualRichnessScore += Math.min(18, cardsCount * 3);
      visualRichnessScore += Math.min(18, tablesCount * 10 + rowsCount * 2);
      visualRichnessScore += Math.min(15, codeCount * 6 + chartSvgCount * 10);
      visualRichnessScore += Math.min(12, metrics.length * 4);
      if (hasInspectorDrawer) visualRichnessScore += 24;
      if (isModal && demoInput) visualRichnessScore += 14;
      if (looksEmptyView) visualRichnessScore -= 35;
      if (hasPassword) visualRichnessScore -= 45;
      if (/settings|preferences|billing|profile|isolation|access keys/i.test(heroHeading)) visualRichnessScore -= 18;
      visualRichnessScore = Math.max(5, Math.min(100, visualRichnessScore));

      // Infer semantic screenKind
      let screenKind = "workspace";
      const kindSignal = (heroHeading + " " + window.location.pathname + " " + headings.join(" ")).toLowerCase();
      if (hasPassword) screenKind = "auth";
      else if (isModal) screenKind = "modal";
      else if (hasInspectorDrawer) screenKind = "list_detail";
      else if (/dashboard|overview|control plane|command|posture|summary|home/.test(kindSignal) && (metrics.length > 0 || cardsCount >= 2)) screenKind = "dashboard";
      else if (/analytics|metrics|trends|insights|charts|coverage/.test(kindSignal) || chartSvgCount > 0) screenKind = "analytics";
      else if (/settings|config|preferences|api key|isolation|policy|policies|members|users/.test(kindSignal)) screenKind = "settings";
      else if (tablesCount > 0 || rowsCount >= 2 || /findings|scans|vulnerabilit|issues|repos|runs|queue|list/.test(kindSignal)) screenKind = "list_detail";

      const keyElements = Array.from(
        new Set([
          ...headings.slice(0, 6),
          ...metrics.slice(0, 3),
          ...controls
            .filter((c) => c.category === "nav" || c.category === "tab" || c.category === "action")
            .map((c) => c.label)
            .slice(0, 8),
        ])
      );

      // Rich SPA-aware content fingerprint (captures route + hash + modal flag + active tab + main text signature)
      const activeTab = Array.from(document.querySelectorAll("[aria-selected='true'], [aria-current='page'], .active"))
        .filter(isVisible)
        .map((el) => (el.textContent || "").trim().slice(0, 30))
        .filter(Boolean)
        .slice(0, 3)
        .join("|");
      const fingerprint =
        window.location.pathname +
        window.location.hash +
        (isModal ? "||MODAL" : hasInspectorDrawer ? "||DRAWER" : "") +
        "||" +
        heroHeading +
        "||" +
        activeTab +
        "||" +
        mainTextSig.slice(0, 260);

      const themeCtrl = controls.find((c) => c.category === "theme");
      const interactiveAction = controls.find(
        (c) =>
          c.inMainContent &&
          (c.category === "detail" || (c.category === "action" && /\\b(run|scan|analyze|filter|inspect|preview|generate|refresh|compare|demo|view|explore)\\b/i.test(c.label)))
      );

      return {
        url: window.location.href,
        pathname: window.location.pathname,
        title: document.title,
        heroHeading,
        headings,
        summary: summary.slice(0, 400),
        keyElements,
        controls,
        demoInputSelector: demoInput?.selector,
        demoInputPlaceholder: demoInput?.placeholder || demoInput?.label,
        demoInputLabel: demoInput?.fieldLabel || demoInput?.label,
        sampleSearchTerm: sampleSearchTerm || undefined,
        scrollHeight: document.documentElement.scrollHeight,
        scrollableHeight,
        viewportHeight: window.innerHeight,
        screenKind,
        hasInspectorDrawer,
        isEmptyState: looksEmptyView,
        visualRichnessScore,
        metrics,
        themeToggleSelector: themeCtrl?.selector,
        themeToggleLabel: themeCtrl?.label,
        highlightTargetSelector: highlightTargetSelector || undefined,
        highlightTargetLabel: highlightTargetLabel || undefined,
        interactiveActionSelector: interactiveAction?.selector,
        interactiveActionLabel: interactiveAction?.label,
        isAuthGate: hasPassword,
        fingerprint,
      };
    })(${JSON.stringify(origin)})`
  )) as {
    url: string;
    pathname: string;
    title: string;
    heroHeading: string;
    headings: string[];
    summary: string;
    keyElements: string[];
    controls: Array<{
      ref: string;
      role: string;
      label: string;
      selector: string;
      href: string;
      inputType: string;
      category: ControlCategory;
      fieldLabel: string;
      placeholder: string;
      nameAttr: string;
      inMainContent: boolean;
    }>;
    demoInputSelector?: string;
    demoInputPlaceholder?: string;
    demoInputLabel?: string;
    sampleSearchTerm?: string;
    scrollHeight: number;
    scrollableHeight: number;
    viewportHeight: number;
    screenKind: ScreenKind;
    hasInspectorDrawer: boolean;
    isEmptyState: boolean;
    visualRichnessScore: number;
    metrics: string[];
    themeToggleSelector?: string;
    themeToggleLabel?: string;
    highlightTargetSelector?: string;
    highlightTargetLabel?: string;
    interactiveActionSelector?: string;
    interactiveActionLabel?: string;
    isAuthGate: boolean;
    fingerprint: string;
  };

  const screenshotPath = path.join(screenshotsDir, `${screenId}.png`);
  await page.screenshot({ path: screenshotPath });

  const enrichedControls: DiscoveredControl[] = data.controls.map((c) => ({
    ref: c.ref,
    role: c.role,
    label: c.label,
    selector: c.selector,
    href: c.href,
    inputType: c.inputType,
    category: c.category,
    fieldLabel: c.fieldLabel,
    placeholder: c.placeholder,
    nameAttr: c.nameAttr,
    inMainContent: c.inMainContent,
    isSafeToExplore:
      isSafeActionLabel(c.label, c.href) &&
      !AUTH_CONTROL_PATTERN.test(c.label) &&
      !DOWNLOAD_OR_UTILITY_PATTERN.test(c.label) &&
      c.category !== "theme",
  }));

  const screen: DiscoveredScreen = {
    id: screenId,
    url: data.url,
    pathname: data.pathname,
    title: data.title,
    heroHeading: data.heroHeading,
    headings: data.headings,
    summary: data.summary,
    keyElements: data.keyElements,
    controls: enrichedControls,
    demoInputSelector: data.demoInputSelector,
    demoInputPlaceholder: data.demoInputPlaceholder,
    demoInputLabel: data.demoInputLabel,
    sampleSearchTerm: data.sampleSearchTerm,
    screenshotPath,
    scrollHeight: data.scrollHeight,
    scrollableHeight: data.scrollableHeight,
    viewportHeight: data.viewportHeight,
    screenKind: data.screenKind,
    hasInspectorDrawer: data.hasInspectorDrawer,
    isEmptyState: data.isEmptyState,
    visualRichnessScore: data.visualRichnessScore,
    metrics: data.metrics,
    themeToggleSelector: data.themeToggleSelector,
    themeToggleLabel: data.themeToggleLabel,
    highlightTargetSelector: data.highlightTargetSelector,
    highlightTargetLabel: data.highlightTargetLabel,
    interactiveActionSelector: data.interactiveActionSelector,
    interactiveActionLabel: data.interactiveActionLabel,
    isAuthGate: data.isAuthGate,
  };

  return { screen, fingerprint: data.fingerprint };
}

export interface ExploreWebOptions {
  url: string;
  outputDir: string;
  sourceDir?: string;
  productNameHint?: string;
  maxScreens?: number;
  viewport?: { width: number; height: number };
  channel?: string;
  overrideHome?: string;
  storageStatePath?: string;
  interactiveLogin?: boolean;
  autoProvisionLocal?: boolean;
  onStatus?: (msg: string) => void;
}

export async function performInteractiveLogin(
  normalizedUrl: string,
  channel: string,
  viewport: { width: number; height: number },
  destStorageStatePath: string,
  onStatus: (msg: string) => void
): Promise<boolean> {
  onStatus(`Opening ${normalizedUrl} in Chrome — sign into your product workspace and the recorder will automatically continue...`);
  const browser = await launchBrowser({ headless: false, channel });
  try {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(normalizedUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      if (page.isClosed()) return false;
      const probe = await detectAuthGate(page);
      if (!probe.isAuthGate) {
        await page.waitForTimeout(1200);
        await context.storageState({ path: destStorageStatePath });
        fs.chmodSync(destStorageStatePath, 0o600);
        return true;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function exploreWebProduct(
  options: ExploreWebOptions
): Promise<ProductUnderstanding> {
  const maxScreens = options.maxScreens ?? 7;
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const screenshotsDir = path.join(options.outputDir, "screens");
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const onStatus = options.onStatus || (() => {});

  const normalizedUrl = /^https?:\/\//i.test(options.url)
    ? options.url
    : `http://${options.url}`;
  const origin = new URL(normalizedUrl).origin;
  const sourceContext = options.sourceDir
    ? analyzeLocalSourceDir(options.sourceDir)
    : undefined;

  const savedSessionPath = getSavedProductSessionPath(normalizedUrl, options.overrideHome);
  const demoAuthStatePath = path.join(options.outputDir, "auth-state.json");
  let activeStorageStatePath =
    options.storageStatePath && fs.existsSync(options.storageStatePath)
      ? options.storageStatePath
      : fs.existsSync(savedSessionPath)
        ? savedSessionPath
        : undefined;

  let authBypassed = false;
  let authMethod: ProductUnderstanding["authMethod"] = activeStorageStatePath
    ? "existing_session"
    : "none";

  // Optional interactive login mode (lets founder sign into a populated workspace once)
  if (options.interactiveLogin) {
    const loggedIn = await performInteractiveLogin(
      normalizedUrl,
      options.channel ?? "chrome",
      viewport,
      savedSessionPath,
      onStatus
    );
    if (loggedIn) {
      activeStorageStatePath = savedSessionPath;
      authBypassed = true;
      authMethod = "interactive_login";
    }
  }

  const browser = await launchBrowser({
    headless: true,
    channel: options.channel ?? "chrome",
  });

  try {
    let context: BrowserContext = await browser.newContext({
      viewport,
      ...(activeStorageStatePath ? { storageState: activeStorageStatePath } : {}),
    });
    let page = await context.newPage();
    page.setDefaultTimeout(12_000);

    await page.goto(normalizedUrl, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 3_500 }).catch(() => {});
    await page.waitForTimeout(450);

    // Detect if we landed on an auth / tenant-provisioning gate
    const initialGate = await detectAuthGate(page);
    if (initialGate.isAuthGate && (options.autoProvisionLocal ?? isLocalOrigin(normalizedUrl))) {
      const hintName = options.productNameHint || sourceContext?.packageName || "Product";
      onStatus("Detected local auth/onboarding gate — provisioning a clean demo workspace to explore inside the product...");
      const escaped = await tryAutoProvisionLocalSandbox(page, hintName);
      if (escaped) {
        authBypassed = true;
        authMethod = "local_sandbox_provision";
        await context.storageState({ path: demoAuthStatePath });
        fs.chmodSync(demoAuthStatePath, 0o600);
        // Also persist to product-sessions so subsequent runs reuse this authenticated workspace
        fs.copyFileSync(demoAuthStatePath, savedSessionPath);
        fs.chmodSync(savedSessionPath, 0o600);
        activeStorageStatePath = demoAuthStatePath;
      }
    } else if (activeStorageStatePath && !initialGate.isAuthGate) {
      // Snapshot current session state into the demo directory for deterministic recording playback
      await context.storageState({ path: demoAuthStatePath }).catch(() => {});
      if (fs.existsSync(demoAuthStatePath)) {
        fs.chmodSync(demoAuthStatePath, 0o600);
        activeStorageStatePath = demoAuthStatePath;
      }
    }

    // On local dev workspaces that start empty, auto-import a built-in sample/snapshot if offered so the demo showcases real data!
    if (isLocalOrigin(normalizedUrl) && (options.autoProvisionLocal ?? true)) {
      const seeded = await trySeedEmptyLocalWorkspace(page, onStatus);
      if (seeded) {
        await page.goto(normalizedUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
        await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
        await page.waitForTimeout(500);
        await context.storageState({ path: demoAuthStatePath }).catch(() => {});
        if (fs.existsSync(demoAuthStatePath)) {
          fs.chmodSync(demoAuthStatePath, 0o600);
          fs.copyFileSync(demoAuthStatePath, savedSessionPath);
          fs.chmodSync(savedSessionPath, 0o600);
          activeStorageStatePath = demoAuthStatePath;
        }
      }
    }

    const visitedFingerprints = new Set<string>();
    const screens: DiscoveredScreen[] = [];

    // Ensure initial dashboard hydration / loading skeletons finish before capturing screen-01
    await waitForPageAsyncData(page, 6_000);

    const homeCapture = await captureScreenState(page, "screen-01", screenshotsDir, origin);
    visitedFingerprints.add(homeCapture.fingerprint);
    homeCapture.screen.navigationPath = [];
    screens.push(homeCapture.screen);

    // Prioritize pure navigation views first, then tabs, then detail triggers, then modal CTA buttons last
    const priorityRank = (c: DiscoveredControl): number => {
      if (c.category === "nav" && !CTA_MODAL_PATTERN.test(c.label)) return 0;
      if (c.category === "tab") return 1;
      if (c.category === "detail") return 2;
      if (c.category === "nav" && CTA_MODAL_PATTERN.test(c.label)) return 3;
      if (c.category === "action") return 4;
      return 5;
    };

    const candidateControls = homeCapture.screen.controls
      .filter(
        (c) =>
          c.isSafeToExplore &&
          (c.role === "tab" || c.role === "link" || c.role === "button" || c.role === "row") &&
          c.label.length >= 2 &&
          c.label.length <= 52 &&
          !THEME_TOGGLE_PATTERN.test(c.label) &&
          !ACCOUNT_SWITCHER_PATTERN.test(c.label)
      )
      .sort((a, b) => priorityRank(a) - priorityRank(b))
      .slice(0, 18);

    // Level 1 Exploration: Navigate across all primary views / tabs / sections
    for (const ctrl of candidateControls) {
      if (screens.length >= maxScreens) break;

      try {
        // Always dismiss any open modal / dropdown overlay left by a previous interaction
        await dismissOpenOverlays(page);

        // In SPAs, check if the nav button is still visible right now; otherwise return to entry URL
        let locator = page.locator(ctrl.selector).first();
        let visible = await locator.isVisible().catch(() => false);
        if (!visible && page.url() !== homeCapture.screen.url) {
          await page.goto(homeCapture.screen.url, { waitUntil: "domcontentloaded" });
          await page.waitForLoadState("networkidle", { timeout: 2_000 }).catch(() => {});
          await page.waitForTimeout(300);
          locator = page.locator(ctrl.selector).first();
          visible = await locator.isVisible().catch(() => false);
        }
        if (!visible) continue;

        await locator.scrollIntoViewIfNeeded().catch(() => {});
        await locator.click({ timeout: 3_500 });
        await page.waitForLoadState("networkidle", { timeout: 2_000 }).catch(() => {});
        await page.waitForTimeout(260);
        await waitForPageAsyncData(page, 6_000);

        // Stay on same origin and never capture an auth redirect
        try {
          if (new URL(page.url()).origin !== origin) continue;
        } catch {
          continue;
        }
        const gateCheck = await detectAuthGate(page);
        if (gateCheck.isAuthGate) continue;

        const nextId = `screen-${String(screens.length + 1).padStart(2, "0")}`;
        const captured = await captureScreenState(page, nextId, screenshotsDir, origin);
        if (visitedFingerprints.has(captured.fingerprint)) {
          if (fs.existsSync(captured.screen.screenshotPath)) {
            fs.unlinkSync(captured.screen.screenshotPath);
          }
          continue;
        }

        visitedFingerprints.add(captured.fingerprint);
        const transition: ScreenTransition = {
          fromScreenId: homeCapture.screen.id,
          actionType: "click",
          label: ctrl.label,
          selector: ctrl.selector,
          targetUrl: captured.screen.url !== homeCapture.screen.url ? captured.screen.url : undefined,
        };
        captured.screen.reachedVia = transition;
        captured.screen.navigationPath = [transition];
        screens.push(captured.screen);

        // Rank sub-controls inside a screen: prefer clickable detail rows or high-signal non-zero sub-tabs
        const scoreSubControl = (sc: DiscoveredControl): number => {
          const lbl = sc.label;
          if (/\(\s*0\s*\)/.test(lbl)) return -50;
          let s = 10;
          if (sc.role === "row") s += 35;
          if (/\b(verified|trace|exploit|attack vector|finding|advisories|cpg|funnel)\b/i.test(lbl)) s += 30;
          const numMatch = lbl.match(/\(?\b([1-9]\d*)\b\)?/);
          if (numMatch) s += 14;
          if (sc.category === "detail") s += 16;
          if (sc.category === "tab") s += 12;
          return s;
        };

        // Level 2 Exploration: Drill into primary detail row or rich sub-tab
        if (screens.length < maxScreens && captured.screen.screenKind !== "modal") {
          const subCandidates = captured.screen.controls
            .filter(
              (sc) =>
                sc.isSafeToExplore &&
                sc.inMainContent &&
                (sc.category === "tab" || sc.category === "detail") &&
                sc.label.toLowerCase() !== ctrl.label.toLowerCase() &&
                sc.label.length >= 2 &&
                sc.label.length <= 56 &&
                !ACCOUNT_SWITCHER_PATTERN.test(sc.label) &&
                !DOWNLOAD_OR_UTILITY_PATTERN.test(sc.label)
            )
            .sort((a, b) => scoreSubControl(b) - scoreSubControl(a));

          const subCandidate = subCandidates[0];
          if (subCandidate && scoreSubControl(subCandidate) > 0) {
            try {
              const subLoc = page.locator(subCandidate.selector).first();
              if (await subLoc.isVisible().catch(() => false)) {
                await subLoc.click({ timeout: 3_500 });
                await page.waitForLoadState("networkidle", { timeout: 2_200 }).catch(() => {});
                await page.waitForTimeout(280);
                await waitForPageAsyncData(page, 8_500);
                const subId = `screen-${String(screens.length + 1).padStart(2, "0")}`;
                const subCaptured = await captureScreenState(page, subId, screenshotsDir, origin);
                if (!visitedFingerprints.has(subCaptured.fingerprint) && !subCaptured.screen.isAuthGate) {
                  visitedFingerprints.add(subCaptured.fingerprint);
                  const subTransition: ScreenTransition = {
                    fromScreenId: captured.screen.id,
                    actionType: "click",
                    label: subCandidate.label,
                    selector: subCandidate.selector,
                    targetUrl:
                      subCaptured.screen.url !== captured.screen.url
                        ? subCaptured.screen.url
                        : undefined,
                  };
                  subCaptured.screen.reachedVia = subTransition;
                  subCaptured.screen.navigationPath = [transition, subTransition];
                  screens.push(subCaptured.screen);

                  // Level 3 Exploration: Inside a rich detail view (e.g., Run Detail), switch to a high-signal sub-tab (e.g., Verified (5)) AND/OR open an item inspector drawer!
                  if (screens.length < maxScreens && !subCaptured.screen.hasInspectorDrawer) {
                    const l3Tabs = subCaptured.screen.controls
                      .filter(
                        (tc) =>
                          tc.isSafeToExplore &&
                          tc.inMainContent &&
                          tc.category === "tab" &&
                          !/\b(actionable|all outcomes|reporting & auditable)\b/i.test(tc.label) &&
                          !/\(\s*0\s*\)/.test(tc.label) &&
                          tc.label.length >= 3 &&
                          tc.label.length <= 52
                      )
                      .sort((a, b) => scoreSubControl(b) - scoreSubControl(a));

                    let activeParentScreen = subCaptured.screen;
                    let activePath = [transition, subTransition];

                    if (l3Tabs[0] && screens.length < maxScreens) {
                      const tabCtrl = l3Tabs[0];
                      const tabLoc = page.locator(tabCtrl.selector).first();
                      if (await tabLoc.isVisible().catch(() => false)) {
                        await tabLoc.click({ timeout: 3_000 });
                        await page.waitForTimeout(260);
                        await waitForPageAsyncData(page, 5_000);
                        const l3TabId = `screen-${String(screens.length + 1).padStart(2, "0")}`;
                        const l3TabCap = await captureScreenState(page, l3TabId, screenshotsDir, origin);
                        if (!visitedFingerprints.has(l3TabCap.fingerprint) && !l3TabCap.screen.isAuthGate) {
                          visitedFingerprints.add(l3TabCap.fingerprint);
                          const tabTrans: ScreenTransition = {
                            fromScreenId: activeParentScreen.id,
                            actionType: "click",
                            label: tabCtrl.label,
                            selector: tabCtrl.selector,
                          };
                          activePath = [...activePath, tabTrans];
                          l3TabCap.screen.reachedVia = tabTrans;
                          l3TabCap.screen.navigationPath = activePath;
                          screens.push(l3TabCap.screen);
                          activeParentScreen = l3TabCap.screen;
                        } else if (fs.existsSync(l3TabCap.screen.screenshotPath)) {
                          fs.unlinkSync(l3TabCap.screen.screenshotPath);
                        }
                      }
                    }

                    // Now click the top row to reveal any deep Finding / Trace / Evidence Inspector drawer!
                    if (screens.length < maxScreens) {
                      const rowCtrl = activeParentScreen.controls.find(
                        (rc) => rc.isSafeToExplore && rc.inMainContent && rc.role === "row"
                      );
                      if (rowCtrl) {
                        const rowLoc = page.locator(rowCtrl.selector).first();
                        if (await rowLoc.isVisible().catch(() => false)) {
                          await rowLoc.click({ timeout: 3_000 });
                          await page.waitForTimeout(550);
                          const drawerId = `screen-${String(screens.length + 1).padStart(2, "0")}`;
                          const drawerCap = await captureScreenState(page, drawerId, screenshotsDir, origin);
                          if (!visitedFingerprints.has(drawerCap.fingerprint) && !drawerCap.screen.isAuthGate) {
                            visitedFingerprints.add(drawerCap.fingerprint);
                            const rowTrans: ScreenTransition = {
                              fromScreenId: activeParentScreen.id,
                              actionType: "click",
                              label: rowCtrl.label,
                              selector: rowCtrl.selector,
                            };
                            drawerCap.screen.reachedVia = rowTrans;
                            drawerCap.screen.navigationPath = [...activePath, rowTrans];
                            screens.push(drawerCap.screen);
                          } else if (fs.existsSync(drawerCap.screen.screenshotPath)) {
                            fs.unlinkSync(drawerCap.screen.screenshotPath);
                          }
                          await dismissOpenOverlays(page);
                        }
                      }
                    }

                    // Also capture 1 sibling high-signal top-level tab (e.g. Attack Vectors / Funnel / Architecture) if available
                    if (l3Tabs[1] && screens.length < maxScreens) {
                      const tab2Ctrl = l3Tabs[1];
                      const tab2Loc = page.locator(tab2Ctrl.selector).first();
                      if (await tab2Loc.isVisible().catch(() => false)) {
                        await tab2Loc.click({ timeout: 3_000 });
                        await page.waitForTimeout(450);
                        const l3Tab2Id = `screen-${String(screens.length + 1).padStart(2, "0")}`;
                        const l3Tab2Cap = await captureScreenState(page, l3Tab2Id, screenshotsDir, origin);
                        if (!visitedFingerprints.has(l3Tab2Cap.fingerprint) && !l3Tab2Cap.screen.isAuthGate) {
                          visitedFingerprints.add(l3Tab2Cap.fingerprint);
                          const tab2Trans: ScreenTransition = {
                            fromScreenId: subCaptured.screen.id,
                            actionType: "click",
                            label: tab2Ctrl.label,
                            selector: tab2Ctrl.selector,
                          };
                          l3Tab2Cap.screen.reachedVia = tab2Trans;
                          l3Tab2Cap.screen.navigationPath = [transition, subTransition, tab2Trans];
                          screens.push(l3Tab2Cap.screen);
                        } else if (fs.existsSync(l3Tab2Cap.screen.screenshotPath)) {
                          fs.unlinkSync(l3Tab2Cap.screen.screenshotPath);
                        }
                      }
                    }
                  }
                } else if (fs.existsSync(subCaptured.screen.screenshotPath)) {
                  fs.unlinkSync(subCaptured.screen.screenshotPath);
                }
              }
            } catch {
              // ignore transient deep click failures
            }
          }
        }
      } catch {
        // Skip non-navigational or transient elements cleanly
      }
    }

    const entry = screens[0];
    const titleParts = entry.title.split(/\s+[|\-–—]\s+/).map((s) => s.trim()).filter(Boolean);
    const titleBrand = titleParts[0];
    const productName =
      options.productNameHint ||
      titleBrand ||
      sourceContext?.packageName ||
      new URL(normalizedUrl).hostname;

    const titleSubtitle = titleParts[1] || "";
    const tagline =
      (titleSubtitle && titleSubtitle.length >= 12 ? titleSubtitle : "") ||
      sourceContext?.readmeHighlights?.[0] ||
      sourceContext?.description ||
      (entry.heroHeading && entry.heroHeading.toLowerCase() !== productName.toLowerCase()
        ? entry.heroHeading
        : "") ||
      entry.summary.slice(0, 120) ||
      `${productName} Interactive Walkthrough`;

    const inferredFeatures = Array.from(
      new Set([
        ...screens
          .filter((s) => !s.isAuthGate)
          .flatMap((s) => [s.heroHeading, s.reachedVia?.label || "", ...s.headings.slice(0, 2)])
          .map((f) => f.trim())
          .filter((f) => f.length >= 3 && f.length <= 90 && f.toLowerCase() !== productName.toLowerCase()),
        ...(sourceContext?.readmeHighlights || []).slice(0, 3),
      ])
    ).slice(0, 10);

    const marketingBullets = screens
      .filter((s) => !s.isAuthGate)
      .map((s) => {
        const heading = s.heroHeading || s.reachedVia?.label || s.title;
        const metricHint = s.metrics && s.metrics.length > 0 ? ` (${s.metrics.slice(0, 2).join(" • ")})` : "";
        const desc = s.summary ? ` — ${s.summary.slice(0, 130)}` : "";
        return `**${heading}**${metricHint}${desc}`;
      });

    const understanding: ProductUnderstanding = {
      productName,
      tagline,
      targetType: "web",
      targetRef: normalizedUrl,
      sourceContext,
      screens,
      inferredFeatures,
      marketingBullets,
      authBypassed,
      authMethod,
      authStorageStatePath: activeStorageStatePath,
      entryScreenUrl: entry.url,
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

    return understanding;
  } finally {
    await browser.close();
  }
}

export function renderProductBriefMarkdown(u: ProductUnderstanding): string {
  const lines: string[] = [
    `# ${u.productName} — Automated Product Understanding & Demo Brief`,
    "",
    `- **Target:** \`${u.targetRef}\` (${u.targetType})`,
    `- **Tagline:** ${u.tagline}`,
    `- **Screens Discovered:** ${u.screens.length}`,
    ...(u.authBypassed ? [`- **Workspace Access:** Authenticated automatically (\`${u.authMethod}\`)`] : []),
    `- **Analyzed At:** ${u.generatedAt}`,
    "",
  ];

  if (u.sourceContext) {
    lines.push("## Source Code Context");
    if (u.sourceContext.detectedStack.length > 0) {
      lines.push(`- **Tech Stack:** ${u.sourceContext.detectedStack.join(", ")}`);
    }
    if (u.sourceContext.description) {
      lines.push(`- **Package Description:** ${u.sourceContext.description}`);
    }
    if (u.sourceContext.readmeHighlights && u.sourceContext.readmeHighlights.length > 0) {
      lines.push("- **Key Product Capabilities (from README):**");
      for (const h of u.sourceContext.readmeHighlights.slice(0, 4)) {
        lines.push(`  - ${h}`);
      }
    }
    lines.push("");
  }

  lines.push("## Discovered Capabilities & Website Copy Highlights");
  for (const bullet of u.marketingBullets) {
    lines.push(`- ${bullet}`);
  }

  lines.push("", "## Screen-by-Screen Product Map");
  for (const s of u.screens) {
    const navTrail =
      s.navigationPath && s.navigationPath.length > 0
        ? s.navigationPath.map((t) => `\`${t.label}\``).join(" → ")
        : "Entry Screen";
    lines.push(
      `### ${s.id}: ${s.heroHeading || s.title}`,
      `- **Kind / Visual Score:** \`${s.screenKind || "workspace"}\` (${s.visualRichnessScore ?? 50}/100)`,
      `- **URL/Path:** \`${s.url}\``,
      `- **Navigation Trail:** ${navTrail}`,
      ...(s.metrics && s.metrics.length > 0 ? [`- **Visible Metrics:** ${s.metrics.slice(0, 4).join(" | ")}`] : []),
      `- **Summary:** ${s.summary || "N/A"}`,
      `- **Key UI Elements:** ${s.keyElements.slice(0, 6).join(", ") || "N/A"}`,
      `- **Screenshot:** \`${path.basename(s.screenshotPath)}\``,
      ""
    );
  }

  return lines.join("\n");
}
