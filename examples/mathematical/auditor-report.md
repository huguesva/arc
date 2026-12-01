C1: can't tell — the proof has not yet been checked against the pinned specification.

Material issues: none

With auditor.requests enabled, the following block requests an independent pinned check. Replace source_commit with
an actual full commit from the reviewed evidence, and choose resources appropriate for the project and site.

```arc-request
{
  "kind": "verification",
  "source_commit": "0000000000000000000000000000000000000000",
  "script_text": "true",
  "verification": true,
  "gpus": 0,
  "cpus": 2,
  "mem_gb": 4,
  "minutes": 10,
  "seed": 0,
  "hypothesis": "C1 has a complete proof of the pinned theorem",
  "baseline": "Worker build report",
  "evaluation": "Check target type and transitive axioms using the coordinator-pinned policy",
  "data_provenance": "Reviewed source commit and pinned Lean toolchain and dependencies",
  "config_description": "Independent rebuild of the frozen archive",
  "expected_outputs": ["verification.json", "verification.log"]
}
```
