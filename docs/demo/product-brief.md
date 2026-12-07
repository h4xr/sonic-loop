# PulseTrace — Autonomous Product Brief

**Tagline:** Turn noisy latency alerts into commit-level root causes and replay-validated fixes.
**Target URL:** http://localhost:4173/
**Screens Explored:** 4
**Video Directed By:** copilot

## Core Product Capabilities
- 6-Stage Causal Correlation
- Commit-Level Lock Traces
- Shadow-Canary Validation
- Reliability Posture & Causal Trace Command
- Launch Root-Cause Investigation
- checkout-engine (v4.18.2)
- Connection pool starvation: CheckoutWorker.charge blocks on LedgerClient.acquireLock

## Explored Views
- **Reliability Posture & Causal Trace Command** (`/`): Recent Causal Investigations Click a completed investigation to inspect its 6-stage correlation pipeline, lock traces, and canary rollback proof. 3 Verified Findings Ready SERVICE & DEPLOY S
- **Launch Root-Cause Investigation** (`/`): ISOLATED CAUSAL REPLAY Launch Root-Cause Investigation Correlate live OpenTelemetry spans against recent git deploy diffs and lock graphs. Cancel Service Repository / OTel Service Namespace Suspect Deploy Window / Tag Ve
- **checkout-engine (v4.18.2)** (`/`): Root-Cause Findings (3) Telemetry & Noise Funnel All Hypotheses (4) Verified Root Causes (3) Refuted Symptoms (39) CONFIDENCE OUTCOME CAUSAL ROOT-CAUSE & CONTENTION PATH SUBSYSTEM CITATION 9
- **Connection pool starvation: CheckoutWorker.charge blocks on LedgerClient.acquireLock** (`/`): CRITICAL · Verified Root Cause 96% Causal Confidence a81f29c · 3 hops Connection pool starvation: CheckoutWorker.charge blocks on LedgerClient.acquireLock Close ✕ CAUSAL TECHNICAL SUMMARY Commit a81f29c moved synchronous
