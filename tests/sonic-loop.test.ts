import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildAgentCliArgs,
  isSafeActionLabel,
  listProductDemos,
  probeVideo,
  recordProductVideo,
} from "../src/index.js";

describe("Sonic Loop — Autonomous Product Video Director & Recorder (E2E)", () => {
  it("blocks destructive controls via safety filter", () => {
    assert.equal(isSafeActionLabel("Delete Workspace"), false);
    assert.equal(isSafeActionLabel("Sign Out"), false);
    assert.equal(isSafeActionLabel("Billing & Checkout"), false);
    assert.equal(isSafeActionLabel("Analytics Dashboard"), true);
  });

  it("autonomously explores a live product, understands it, records studio video, and exports website assets", async () => {
    let destructiveClicked = false;

    const server = http.createServer((req, res) => {
      if (req.url === "/danger-delete") {
        destructiveClicked = true;
        res.writeHead(200);
        res.end("deleted");
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>MetricFlow — Real-Time Product Analytics</title>
  <meta name="description" content="Instant activation funnels, customer health scores, and automated alerts for SaaS teams." />
  <style>
    body { margin:0; font-family:-apple-system,sans-serif; background:#0b1120; color:#f8fafc; min-height:1400px; }
    nav { display:flex; gap:14px; padding:18px 32px; background:#111827; border-bottom:1px solid #1f2937; align-items:center; }
    nav button { background:#1e293b; color:#e2e8f0; border:1px solid #334155; padding:8px 16px; border-radius:8px; cursor:pointer; font-size:14px; }
    nav button.active { background:#6366f1; border-color:#818cf8; color:#fff; }
    nav a.danger { margin-left:auto; color:#f87171; text-decoration:none; }
    main { max-width:1080px; margin:36px auto; padding:0 24px; }
    .card { background:#111827; border:1px solid #1f2937; border-radius:14px; padding:24px; margin-top:20px; }
    input { width:340px; padding:10px 14px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:#fff; }
    .grid { display:grid; grid-template-columns:repeat(3,1fr); gap:16px; margin-top:20px; }
    .metric { background:#1e293b; padding:18px; border-radius:12px; }
  </style>
</head>
<body>
  <nav>
    <strong style="font-size:18px;margin-right:16px;">MetricFlow</strong>
    <button id="tab-overview" role="tab" class="active" onclick="showView('overview')">Overview</button>
    <button id="tab-funnels" role="tab" onclick="showView('funnels')">Activation Funnels</button>
    <button id="tab-automations" role="tab" onclick="showView('automations')">Workflow Automations</button>
    <a class="danger" href="/danger-delete">Delete Workspace</a>
  </nav>
  <main id="view"></main>
  <script>
    const views = {
      overview: \`
        <h1>Real-Time SaaS Health Dashboard</h1>
        <p>Track activation velocity, customer engagement, and feature adoption in one workspace.</p>
        <div class="card">
          <input id="search-input" type="search" placeholder="Search accounts or events..." />
          <div class="grid">
            <div class="metric"><h3>Active Teams</h3><p style="font-size:28px;">142</p></div>
            <div class="metric"><h3>Activation Rate</h3><p style="font-size:28px;">68.4%</p></div>
            <div class="metric"><h3>Weekly Velocity</h3><p style="font-size:28px;">+24%</p></div>
          </div>
        </div>
      \`,
      funnels: \`
        <h1>Activation Funnels</h1>
        <p>Pinpoint exact onboarding drop-off steps and ship high-impact fixes in minutes.</p>
        <div class="card">
          <h2>Signup to First Value</h2>
          <p>Step 1 Signup: 100% -> Step 2 Connected Data: 82% -> Step 3 First Insight: 68%</p>
        </div>
      \`,
      automations: \`
        <h1>Workflow Automations</h1>
        <p>Trigger instant alerts and automated playbooks when accounts hit key milestones.</p>
        <div class="card">
          <h2>Active Playbooks</h2>
          <p>Playbook 1: High-intent trial alert. Playbook 2: Weekly adoption digest.</p>
        </div>
      \`
    };
    function showView(name) {
      document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
      const active = document.getElementById('tab-' + name);
      if (active) active.classList.add('active');
      document.getElementById('view').innerHTML = views[name];
    }
    showView('overview');
  </script>
</body>
</html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const productUrl = `http://127.0.0.1:${addr.port}`;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sonic-loop-video-test-"));

    try {
      const res = await recordProductVideo({
        url: productUrl,
        name: "MetricFlow",
        maxScreens: 4,
        style: "framed",
        showCursor: true,
        showCaptions: false,
        overrideHome: home,
      });

      assert.equal(destructiveClicked, false, "Safety filter must prevent clicking Delete Workspace");
      assert.equal(res.understanding.productName, "MetricFlow");
      assert.equal(
        res.understanding.screens.length >= 3,
        true,
        `Expected >=3 discovered screens, got ${res.understanding.screens.length}`
      );
      assert.equal(fs.existsSync(res.bundle.briefPath), true);
      assert.equal(fs.existsSync(res.bundle.storyboardPath), true);
      assert.equal(fs.existsSync(res.bundle.mp4Path), true);
      assert.equal(fs.existsSync(res.bundle.webmPath), true);
      assert.equal(fs.existsSync(res.bundle.gifPath), true);
      assert.equal(fs.existsSync(res.bundle.posterPath), true);
      assert.equal(fs.existsSync(res.bundle.embedHtmlPath), true);

      const embedHtml = fs.readFileSync(res.bundle.embedHtmlPath, "utf8");
      assert.match(embedHtml, /<video /);
      assert.match(embedHtml, /product-demo\.mp4/);

      const probe = await probeVideo(res.bundle.mp4Path);
      assert.equal(probe.durationSec > 2.5, true, `Expected duration > 2.5s, got ${probe.durationSec}`);
      assert.equal(probe.width, 1920);
      assert.equal(probe.height, 1080);

      const savedDemos = listProductDemos(home);
      assert.equal(savedDemos.length, 1);
      assert.equal(savedDemos[0].name, "MetricFlow");
    } finally {
      server.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("clears localhost auth/provisioning gates and navigates multi-level SPA views", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>CloudPulse — Distributed Service Monitor</title>
  <meta name="description" content="Continuous trace correlation and SLO release verification." />
  <style>
    body { margin:0; font-family:-apple-system,sans-serif; background:#f8fafc; color:#0f172a; }
    .auth-card { max-width:440px; margin:70px auto; background:#fff; border:1px solid #e2e8f0; border-radius:16px; padding:28px; }
    .auth-card input[type=text], .auth-card input[type=email], .auth-card input[type=password] { width:100%; margin:6px 0 12px; padding:10px; border:1px solid #cbd5e1; border-radius:8px; box-sizing:border-box; }
    .auth-card button[type=submit] { width:100%; padding:12px; background:#0f172a; color:#fff; border:none; border-radius:8px; cursor:pointer; }
    .shell { display:flex; min-height:900px; }
    aside { width:230px; background:#111827; color:#e2e8f0; padding:20px 14px; display:flex; flex-direction:column; gap:8px; }
    aside button { text-align:left; background:transparent; color:#cbd5e1; border:none; padding:10px 12px; border-radius:8px; cursor:pointer; font-size:14px; }
    aside button.active { background:#4f46e5; color:#fff; }
    main { flex:1; padding:32px; }
    .card { background:#fff; border:1px solid #e2e8f0; border-radius:14px; padding:22px; margin-top:18px; }
    table { width:100%; border-collapse:collapse; margin-top:14px; }
    td, th { text-align:left; padding:10px 12px; border-bottom:1px solid #e2e8f0; }
    .subtabs { display:flex; gap:8px; margin:14px 0; }
    .subtabs button { padding:7px 14px; border-radius:8px; border:1px solid #cbd5e1; background:#fff; cursor:pointer; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>
    let currentTab = "dashboard";
    let subtab = "incidents";

    function renderAuth() {
      document.getElementById("app").innerHTML = \`
        <div class="auth-card">
          <h1>Provision Workspace</h1>
          <p>Create an isolated reliability workspace to start monitoring services.</p>
          <form id="provision-form">
            <label for="org">Organization Name</label>
            <input id="org" name="org_name" type="text" placeholder="Acme SRE Team" required />
            <label for="slug">Workspace Slug</label>
            <input id="slug" name="slug" type="text" placeholder="acme-sre" required />
            <label for="owner">Your Name</label>
            <input id="owner" name="full_name" type="text" placeholder="Alex Chen" required />
            <label for="email">Work Email</label>
            <input id="email" name="email" type="email" placeholder="sre@acme.io" required />
            <label for="pw">Password</label>
            <input id="pw" name="password" type="password" placeholder="Min 8 characters" required />
            <button type="submit">Create Workspace & Continue</button>
          </form>
        </div>\`;
      document.getElementById("provision-form").addEventListener("submit", (e) => {
        e.preventDefault();
        localStorage.setItem("cloudpulse_token", "workspace-session-ok");
        renderWorkspace();
      });
    }

    function renderMainContent() {
      if (currentTab === "dashboard") {
        return \`
          <h1>Reliability Overview</h1>
          <p>Continuous latency and error-budget correlation across 18 microservices.</p>
          <div class="card">
            <div><strong>3 Active Alerts</strong> &middot; <strong>99.95% SLO</strong> &middot; <strong>22s Avg Triage</strong></div>
            <table><thead><tr><th>Service</th><th>Deploy</th><th>Status</th></tr></thead>
            <tbody><tr><td>checkout-core</td><td>v4.2.0</td><td>2 Regressions</td></tr><tr><td>auth-gateway</td><td>v2.4.1</td><td>Healthy</td></tr></tbody></table>
          </div>\`;
      }
      if (currentTab === "traces") {
        const sub = subtab === "incidents"
          ? "<table><thead><tr><th>Anomaly</th><th>Endpoint</th><th>Severity</th></tr></thead><tbody><tr><td>Pool Starvation</td><td>OrderStore.ts:142</td><td>Critical</td></tr></tbody></table>"
          : "<div class='card'><h2>Distributed Span Trace</h2><pre>EdgeGateway -> CheckoutWorker.charge() -> OrderStore.acquireLock()</pre></div>";
        return \`
          <h1>Trace Regressions</h1>
          <p>Inspect grounded span paths correlated with recent deploy diffs.</p>
          <div class="subtabs">
            <button role="tab" id="sub-incidents" onclick="setSub('incidents')">Active Incidents</button>
            <button role="tab" id="sub-spans" onclick="setSub('spans')">Span Traces</button>
          </div>
          <div class="card">\${sub}</div>\`;
      }
      return \`
        <h1>Release Verifications</h1>
        <p>Automated canary verification runs before production traffic rollout.</p>
        <div class="card">
          <table><thead><tr><th>Release</th><th>Spans Replayed</th><th>Duration</th></tr></thead>
          <tbody><tr><td>v4.2.0-rc1</td><td>128k spans</td><td>34s</td></tr></tbody></table>
        </div>\`;
    }

    function setTab(t) { currentTab = t; renderWorkspace(); }
    function setSub(s) { subtab = s; renderWorkspace(); }

    function renderWorkspace() {
      document.getElementById("app").innerHTML = \`
        <div class="shell">
          <aside>
            <strong style="padding:8px 12px;font-size:17px;">CloudPulse</strong>
            <button id="nav-dashboard" class="\${currentTab==='dashboard'?'active':''}" onclick="setTab('dashboard')">Overview</button>
            <button id="nav-traces" class="\${currentTab==='traces'?'active':''}" onclick="setTab('traces')">Trace Regressions</button>
            <button id="nav-releases" class="\${currentTab==='releases'?'active':''}" onclick="setTab('releases')">Release Verifications</button>
          </aside>
          <main>\${renderMainContent()}</main>
        </div>\`;
    }

    if (localStorage.getItem("cloudpulse_token")) renderWorkspace();
    else renderAuth();
  </script>
</body>
</html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const productUrl = `http://127.0.0.1:${addr.port}`;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sonic-loop-auth-test-"));

    try {
      const res = await recordProductVideo({
        url: productUrl,
        name: "CloudPulse",
        maxScreens: 6,
        style: "framed",
        generateWebm: false,
        generateGif: false,
        overrideHome: home,
      });

      assert.equal(res.understanding.authBypassed, true, "Must auto-provision past localhost auth gate");
      assert.equal(res.understanding.authMethod, "local_sandbox_provision");
      assert.equal(res.storyboard.showCaptions, false, "Captions must be disabled by default");
      assert.equal(res.storyboard.outroCard, undefined, "Outro slide must not appear at end of video");
      assert.equal(res.understanding.screens.length >= 3, true);

      const probe = await probeVideo(res.bundle.mp4Path);
      assert.equal(probe.durationSec > 4, true);
      assert.equal(probe.width, 1920);
      assert.equal(probe.height, 1080);
      assert.ok(res.bundle.auditFilmstripPath && fs.existsSync(res.bundle.auditFilmstripPath));
    } finally {
      server.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("builds exact non-interactive CLI arguments for copilot, agy, and claude", () => {
    const copilotArgs = buildAgentCliArgs("copilot", {
      prompt: "direct the demo",
      workDir: os.tmpdir(),
      model: "claude-sonnet-4.6",
    });
    assert.ok(copilotArgs.includes("-p"));
    assert.ok(copilotArgs.includes("--allow-all"));
    assert.ok(copilotArgs.includes("--disable-builtin-mcps"));
    assert.ok(copilotArgs.includes("--model"));
    assert.ok(copilotArgs.includes("claude-sonnet-4.6"));

    const agyArgs = buildAgentCliArgs("agy", {
      prompt: "direct the demo",
      workDir: os.tmpdir(),
    });
    assert.ok(agyArgs.includes("-p"));
    assert.ok(agyArgs.includes("--dangerously-skip-permissions"));
    assert.ok(agyArgs.includes("--add-dir"));

    const claudeArgs = buildAgentCliArgs("claude", {
      prompt: "direct the demo",
      workDir: os.tmpdir(),
    });
    assert.ok(claudeArgs.includes("-p"));
    assert.ok(claudeArgs.includes("--dangerously-skip-permissions"));
    assert.ok(claudeArgs.includes("--no-session-persistence"));
  });

  it("runs model-driven ./studio exploration, script + optical zoom choreography, and CLI quota failover", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>SpanScope — Distributed Trace Diagnostics</title>
  <style>
    body { margin:0; font-family:-apple-system,sans-serif; background:#090d16; color:#f8fafc; }
    header { display:flex; gap:12px; padding:18px 28px; background:#111827; border-bottom:1px solid #1f2937; }
    header button { padding:8px 16px; border-radius:8px; border:1px solid #334155; background:#1e293b; color:#fff; cursor:pointer; }
    main { padding:32px; max-width:1100px; }
    .panel { background:#111827; border:1px solid #1f2937; border-radius:14px; padding:24px; margin-top:16px; }
  </style>
</head>
<body>
  <header>
    <strong>SpanScope</strong>
    <button id="tab-runs" onclick="showTab('runs')">Trace Runs</button>
    <button id="tab-proofs" onclick="showTab('proofs')">Causal Proofs</button>
  </header>
  <main id="content"></main>
  <script>
    function showTab(t) {
      document.getElementById('content').innerHTML = t === 'proofs'
        ? '<div class="panel" id="proof-panel"><h1>Causal Lock Contention Proof</h1><p>Verified lock contention path from API ingress to connection pool sink.</p></div>'
        : '<div class="panel" id="runs-panel"><h1>Active Service Investigations</h1><p>checkout-service: 3 verified latency regressions across 412 spans.</p></div>';
    }
    showTab('runs');
  </script>
</body>
</html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const productUrl = `http://127.0.0.1:${addr.port}`;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sonic-loop-director-test-"));
    const binDir = path.join(home, "mock-bins");
    fs.mkdirSync(binDir, { recursive: true });

    const mockQuotaLimitedCli = path.join(binDir, "mock-quota-limited");
    fs.writeFileSync(
      mockQuotaLimitedCli,
      `#!/usr/bin/env node\nconsole.log("You've hit your weekly limit · resets 12:30am");\nprocess.exit(0);\n`,
      { mode: 0o755 }
    );

    const mockDirectorCli = path.join(binDir, "mock-agy-director");
    fs.writeFileSync(
      mockDirectorCli,
      `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const cwd = process.cwd();
const studio = path.join(cwd, "studio");
const ctx = JSON.parse(execFileSync(studio, ["context", "--json"], { encoding: "utf8" }));
const initialMd = execFileSync(studio, ["inspect"], { encoding: "utf8" });
const afterClickMd = execFileSync(studio, ["click", "#tab-proofs"], { encoding: "utf8" });

const plan = {
  productName: "SpanScope",
  tagline: "Pinpoint distributed lock contention before SLO burn spikes.",
  introCard: {
    eyebrow: "DISTRIBUTED TRACE DIAGNOSTICS",
    title: "SpanScope",
    subtitle: "Pinpoint distributed lock contention before SLO burn spikes.",
    pillars: ["OTel Span Slicing", "Causal Replay Engine"],
    durationMs: 1400
  },
  steps: [
    {
      id: "step-1",
      action: "goto",
      url: ctx.entryUrl,
      durationMs: 1100,
      zoom: 1.38,
      focusSelector: "#runs-panel",
      focusRegion: "main",
      sceneBadge: "01 · SERVICE RUNS",
      sceneHeadline: "Monitor live causal trace investigations across production services"
    },
    {
      id: "step-2",
      action: "click",
      selector: "#tab-proofs",
      durationMs: 1300,
      zoom: 1.56,
      focusSelector: "#proof-panel",
      focusRegion: "main",
      sceneBadge: "02 · CAUSAL PROOF",
      sceneHeadline: "Every latency hypothesis is verified against captured lock spans"
    }
  ]
};
const planPath = path.join(cwd, "director-plan.json");
fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
const recOut = execFileSync(studio, ["record", planPath], { encoding: "utf8" });
console.log("Recorded via studio:", initialMd.slice(0, 40), afterClickMd.slice(0, 40), recOut.slice(0, 80));
`,
      { mode: 0o755 }
    );

    try {
      const res = await recordProductVideo({
        url: productUrl,
        name: "SpanScope",
        agent: "auto",
        customAgentBins: {
          copilot: mockQuotaLimitedCli,
          agy: mockDirectorCli,
          claude: path.join(binDir, "missing-claude"),
        },
        generateWebm: false,
        generateGif: false,
        overrideHome: home,
      });

      assert.equal(res.bundle.directedBy, "agy", "Should fail over from quota-limited CLI to next available CLI");
      assert.equal(res.bundle.width, 1920);
      assert.equal(res.bundle.height, 1080);
      assert.ok(res.bundle.scriptPath && fs.existsSync(res.bundle.scriptPath));
      assert.ok(res.bundle.auditFilmstripPath && fs.existsSync(res.bundle.auditFilmstripPath));
      assert.equal(res.storyboard.steps.length, 2);
      assert.equal(res.storyboard.steps[1].zoom, 1.56);
      assert.match(res.storyboard.steps[1].sceneHeadline || "", /latency hypothesis/i);
    } finally {
      server.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
