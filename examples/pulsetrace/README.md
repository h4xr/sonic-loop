# PulseTrace (Hypothetical Demo Product)

**PulseTrace** is a self-contained hypothetical SaaS product bundled with **Sonic Loop** to showcase autonomous AI video directing and 1080p Retina studio recording.

## What PulseTrace Does

PulseTrace correlates OpenTelemetry distributed traces, service dependency graphs, and deployment commit diffs to pinpoint the exact code change causing tail-latency regressions — refuting downstream symptom noise before paging SREs.

- **6-Stage Causal Correlation Pipeline**: Narrows `1.42M` raw spans down to `3` verified root causes with `92.9%` alert noise refutation.
- **3-Hop Distributed Lock & Commit Trace**: Connects ingress `p99` spikes (`48ms -> 462ms`) directly to pool starvation and exact commit lines (`LedgerClient.ts:184`).
- **Counterfactual Falsification & Shadow Canary Patch**: Explicitly records disproved hypotheses alongside verified rollback diffs.

## Run Locally

```bash
npm run demo:app
# -> PulseTrace running at http://localhost:4173
```

Then let Sonic Loop autonomously explore, script, and record it:

```bash
npx sonic-loop record \
  --url http://localhost:4173 \
  --name "PulseTrace" \
  --source ./examples/pulsetrace \
  --out ./docs/demo
```
