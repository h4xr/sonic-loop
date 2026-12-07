# PulseTrace — Product Video Director Script

- **Directed By**: `copilot`
- **Target URL**: http://localhost:4173/
- **Tagline**: Turn noisy latency alerts into commit-level root causes and replay-validated fixes.
- **Output**: 1920x1080 (framed)

## Director Notes

Follow an SRE from a checkout latency regression to causal evidence, not another alert dashboard. Briefly establish investigation inputs, enlarge the six-stage pipeline and verified findings, then follow the critical lock trace into counterfactual proof and the canary patch. Close the inspector and finish on the completed investigation's measured outcomes; all metrics are from the hypothetical demo dataset, and recovery is shown in shadow replay rather than claimed as a production rollout.

## Opening Title Card
- **Eyebrow**: SRE RELIABILITY · CAUSAL TRACE ENGINE
- **Title**: PulseTrace
- **Subtitle**: Correlate OpenTelemetry traces with deploy diffs to find the cause and replay-test the fix.
- **Pillars**: 6-Stage Causal Correlation · Commit-Level Lock Traces · Shadow-Canary Validation

## Scene Choreography & Narrative Script

### 1. `step-01-overview` — `goto` (2.3s)
- **Studio Header**: [01 · RELIABILITY COMMAND] Find the deploy behind a latency spike, not just the services feeling it (38 services · OTel live)
- **Narration**: "PulseTrace helps SREs connect latency spikes to the deployment that caused them."
- **Camera**: zoom=1.00x, region=full
- **Target**: url=http://localhost:4173/

### 2. `step-02-investigation-inputs` — `click` (2.4s)
- **Studio Header**: [02 · SCOPE THE REPLAY] Pair a service and suspect deploy with an isolated causal replay (Traces + deploy diffs)
- **Narration**: "Start with the affected service and suspect deployment to scope an isolated replay."
- **Camera**: zoom=1.42x, region=modal, spotlight=on
- **Target**: selector=`#btn-new-investigation`

### 3. `step-03-close-setup` — `close_overlay` (0.9s)
- **Studio Header**: [02 · SCOPE THE REPLAY] A completed checkout investigation already has evidence ready to inspect (Completed in 38s)
- **Narration**: "Here, the checkout investigation is already complete."
- **Camera**: zoom=1.32x, focusText="Recent Causal Investigations"

### 4. `step-04-open-completed-run` — `click` (2.6s)
- **Studio Header**: [03 · VERIFY THE CAUSE] Six stages connect telemetry, deploy diffs, lock replay, and canary mitigation (1.42M spans · 6 stages)
- **Narration**: "Six stages connect the traces, changed code, lock replay, and mitigation evidence."
- **Camera**: zoom=1.48x, focusText="Correlation Pipeline Progression", spotlight=on
- **Target**: selector=`main tbody tr:nth-of-type(1)`

### 5. `step-05-pipeline-proof` — `highlight` (2.2s)
- **Studio Header**: [03 · VERIFY THE CAUSE] Replay tests 42 hypotheses and clears 39 downstream false alarms (39 false alarms cleared)
- **Narration**: "Replay tests forty-two hypotheses and clears thirty-nine downstream false alarms."
- **Camera**: zoom=1.48x, focusText="Symptom Refutation", spotlight=on
- **Target**: selector=`text=Symptom Refutation`

### 6. `step-06-verified-findings` — `click` (2.5s)
- **Studio Header**: [03 · VERIFY THE CAUSE] Separate three verified findings from symptoms before choosing what to fix (Critical finding · 96% confidence)
- **Narration**: "Focus on verified findings, led by a critical connection-pool starvation issue."
- **Camera**: zoom=1.42x, focusText="Verified Root Causes (3)", spotlight=on
- **Target**: selector=`main button:has-text("Verified Root Causes (3)")`

### 7. `step-07-critical-causal-trace` — `click` (3.4s)
- **Studio Header**: [04 · FOLLOW THE EVIDENCE] Three hops trace the p99 spike to pool starvation and LedgerClient.ts:184 (Commit a81f29c · 3 hops)
- **Narration**: "Three hops link the latency spike to pool starvation and the exact changed code."
- **Camera**: zoom=1.46x, region=drawer, focusText="Compiled Distributed Call & Lock Trace (3 Hops)", spotlight=on
- **Target**: selector=`main tbody tr:nth-of-type(1)`

### 8. `step-08-counterfactual-proof` — `scroll` (2.8s)
- **Studio Header**: [04 · FOLLOW THE EVIDENCE] Counterfactual checks rule out database saturation and KMS latency (Alternative causes disproved)
- **Narration**: "Counterfactual checks rule out database saturation and KMS latency as alternative causes."
- **Camera**: zoom=1.46x, region=drawer, focusText="Counterfactual Hypotheses Disproved", spotlight=on

### 9. `step-09-canary-patch` — `highlight` (3.4s)
- **Studio Header**: [05 · PROVE THE FIX] Move webhook retries outside the lock; shadow replay cuts p99 to 44ms (Shadow p99 · 462ms → 44ms)
- **Narration**: "The patch moves webhook retries outside the lock, cutting shadow-replay p99 to forty-four milliseconds."
- **Camera**: zoom=1.46x, region=drawer, focusText="Verified Canary Mitigation Patch", spotlight=on
- **Target**: selector=`text=Verified Canary Mitigation Patch`

### 10. `step-10-close-evidence` — `close_overlay` (0.9s)
- **Studio Header**: [05 · PROVE THE FIX] Return to a completed investigation with trace-backed, actionable findings (Evidence → action)
- **Narration**: "Return to the completed investigation with the evidence in hand."
- **Camera**: zoom=1.32x, focusText="Correlation Pipeline Progression"

### 11. `step-11-noise-funnel` — `click` (2.9s)
- **Studio Header**: [05 · PROVE THE FIX] Narrow 1.42M spans into three actionable root causes backed by replay (1.42M spans → 3 root causes)
- **Narration**: "The funnel turns 1.42 million spans into three actionable, replay-backed root causes."
- **Camera**: zoom=1.48x, focusText="Multi-Stage Root-Cause Narrowing Funnel", spotlight=on
- **Target**: selector=`main button:has-text("Telemetry & Noise Funnel")`

### 12. `step-12-settled-outcome` — `wait` (2.8s)
- **Studio Header**: [05 · PROVE THE FIX] 92.9% less alert noise, with recovery demonstrated in shadow canary (92.9% refutation · 44ms p99)
- **Narration**: "Less alert noise, and a fix whose recovery is demonstrated before production rollout."
- **Camera**: zoom=1.38x, focusText="Multi-Stage Root-Cause Narrowing Funnel", spotlight=on
