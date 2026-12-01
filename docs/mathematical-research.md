# Mathematical research with ARC

ARC uses the same controller for experimental and mathematical research. The mathematical profile changes prompts
and cadence; it does not introduce an approval gate or require every turn to submit a computation. Lean, symbolic
computation, exact enumeration and numerical counterexample searches run as ordinary CPU requests. The worker can
continue reasoning while requests are pending or running.

## Configure without starting

`arc init <id> --repo <research-repo> --research-profile mathematical` writes a configuration and brief only.
Fill in real model ids, the deadline and site storage/routing. `worker.effort` and `auditor.effort` already control
reasoning effort; `web: true` enables the provider's built-in literature tools. Availability still depends on the
provider. Missing access must be reported, not replaced by invented references. This implementation does not install
an arXiv connector or test live model-provider searches.

Mathematical defaults are full turns every two minutes, both idle and busy. Explicit cadence values override these;
set both idle_min and idle_max_min to the same value for a different constant interval. `busy_turn: checkin` restores
health-only busy turns. Stop, pause and deadline behavior is unchanged. There are no added attempt or lifetime caps.
Token and provider cost totals remain observational, not hard budgets: missing costs must not be interpreted as free
inference. This extension adds no dollar-limit enforcement or cross-campaign CPU accounting.

The files under `examples/mathematical/` illustrate a GW brief, configuration, request, claim, policy and a runnable
Lean fixture. Replace all zero commit placeholders and absolute project placeholders. Copy examples into a separate
research repository, preserving paths or adapting them consistently. Nothing in the example registers or starts a
campaign. This is not a GW formalization library.

## Knowledge and review

Create `knowledge/claims/C1.json` in the campaign worktree using the example record. Commit proof sources first, then
reference that commit in the manifest and commit the manifest. Publish edits using temporary files plus rename.
The JSON record is the precise claim: assumptions, references and proof sources matter as much as its title. A
source_commit always selects historical source, even if a newer uncommitted proof exists in the worktree.

`arc claims <id> --json` exposes a record `revision`, a derived review `hash`, dependency/evidence `issues`, reviews,
and separate verification evidence. Dependencies use `{id, revision}` from that output. The review hash binds the
transitive dependency state and evidence; it is the hash used by `arc review`. A changed premise, a negative premise
review, refutation, cycle, missing proof or altered receipt invalidates dependent applicability. The controller
stores exact proof snapshots in `state/knowledge/<hash>.json` so auditors do not accidentally read a later draft.
Historical snapshots and audit turns remain evidence. Git preserves the sequence of manifests.

Worker research statuses (`open`, `candidate`, `established`, `refuted`, `superseded`) are assertions. An auditor's
`supported` is an opinion. `lean-checked` is a distinct receipt-backed status; it does not establish novelty or the
correspondence between prose and formal definitions. Open premises remain conditional even if their implications
are proved. Missing auditor verdicts stay in the review queue. An unresolved objection is not closed by disagreement.

Keep definitions, counterexamples, failed strategies, citations and computational observations as records when useful.
Keep proofs and structured knowledge in the Git worktree. The concise current answer (findings.md), notebook
(notes.md) and blocker report (blocked.md) live in the campaign root, outside Git; Campaign facts provides their exact
paths. Committed worktree copies are not substitutes for these controller-visible files. Removing a summary entry does not remove
a claim. Do not delete failed attempts from notes or artifacts. To share results, copy the selected proof closure
and records into another campaign's repository, remap local claim ids, and record original commit/revision/provenance
in ext. The imported claim needs review in its new context; do not copy an acceptance flag. There is no shared writer,
project orchestrator or automatic merge of mathematical knowledge.

## Lean verification policy

Configure `verification: {commit, policy}` in campaign.json. This is coordinator-owned and selects a regular JSON file
from the research repository at that exact commit. The `arc.lean-policy/1` schema is defined by validatePolicy:

- `project`: Lake project directory relative to repository root, or `.`.
- `toolchain`: an exact leanprover/lean4 version.
- `targets`: nonempty `{module, declaration, type}` entries. Types are trusted Lean expressions for the intended goals.
- `protected_paths`: files relative to project containing definitions, trusted local imports and challenge material.
- Optional `replay: true`: also require `lake env lean4checker --fresh <module>` to succeed.
- Optional `external_check`: a pinned shell script relative to project, e.g. an independently configured comparator
  check. It receives ARC_VERIFICATION_SOURCE and ARC_VERIFICATION_PLAN; nonzero exit rejects the check.

ARC automatically pins lean-toolchain, lake-manifest.json, the Lake configuration and the external checker script.
All Lake packages must have exact Git revisions. Path dependencies are rejected; put local modules in the project.
The coordinator must include the entire trusted local definition/import closure in protected_paths: ARC cannot infer
which definitions encode the intended mathematical problem. Candidate proof files may change, protected files may
not. A changed target is a new coordinator pin and a new recorded problem revision; exploratory requests remain free
to investigate alternatives without a verification label.

Use `verification: true` on the request and include verification.json and verification.log in expected_outputs.
`arc check-request` checks the pin before submission. Freeze records the checker, policy, protected-file hashes and
source archive. After the committed preparation script, ARC verifies checker/plan hashes, extracts a fresh copy of
the archive, builds the target modules, checks each declaration at its pinned type, and audits transitive axioms.
Only propext, Classical.choice and Quot.sound are accepted. sorryAx, custom axioms and native-evaluation axioms fail.
LEAN_NUM_THREADS and RAYON_NUM_THREADS follow the Slurm CPU allocation; keep third-party tools within that allocation.
The checker ignores inherited Lean module search paths. Missing checkers and build/type/axiom errors write a failed
receipt and fail the job. Timeouts may leave only logs/execution evidence, never an invented success.

Cite the receipt as evidence and set `ext.lean: {request, declarations}` in the claim. The source_commit must equal
the request's source commit, and proof_paths must contain the checked modules. ARC requires a completed controller
request, a successful execution receipt, unmodified output hashes, matching policy/checker/archive hashes, and the
requested declaration/type/axiom checks. It does not trust a status word supplied by the worker. The human-readable
claims listing and worker digest expose the checking status; --json contains full details.

## Trust and performance boundaries

The default check is build + expected-type + transitive-axiom inspection. It is useful proof evidence under Lean's
ordinary trusted elaboration/import model. It is not an independent kernel replay, semantic equivalence audit or a
sandbox against malicious metaprograms. ARC agents share a Unix account and can execute code; provenance detection
is not an adversarial security boundary. The receipt lists which checks actually ran rather than presenting all
modes as equivalent. See Lean's official [validation guide](https://lean-lang.org/doc/reference/latest/ValidatingProofs/).

For stronger checks, install a compatible lean4checker or provide an external checker script using independently
pinned challenge definitions and an appropriate sandbox. Missing optional tools fail if the policy requests them.
The bundled fixture uses Lean 4.24.0 without mathlib, replay or an external checker. CI exercises real Lean builds,
expected-type checks, axiom rejection and immutable-source execution. It does not establish compatibility of every
Lean/mathlib release or run comparator, which needs its own toolchain and sandbox setup.

Toolchains and trusted dependency artifact caches can be shared on persistent storage (for example via ELAN_HOME
and LAKE_CACHE_DIR in job_env); pin revisions and audit cache provenance. Each verification uses a fresh project
source, never a worker-supplied .lake tree. Dependency builds can therefore be expensive. Retain evidence and clean
only disposable owned build files after consumers finish. There is no automatic cache eviction or capacity monitor.

The first implementation uses asynchronous Slurm jobs for compiler feedback. Group related proof edits in a request
when useful and measure queue/build latency. It does not install a persistent Lean language server or hold a compute
allocation while awaiting model responses. Those are optional future optimizations, not prerequisites for research.

## Validation

`npm test` exercises fake Slurm, real temporary Git repositories and stub agents; Lean integration tests are skipped
unless ARC_TEST_LEAN=1. With the pinned Lean release on PATH, run `ARC_TEST_LEAN=1 npm test` on an allocated CPU node
on Slurm hosts (or directly on a local machine). GitHub CI separately runs the real Lean integration suite. No test
starts a research campaign or calls an LLM provider.

## Auditor checks

Set `auditor.requests: true` to let a read-only auditor propose checks in its report. No adapter permissions change.
The controller assigns request ids and schedules the checks under the existing campaign budget and deadline.
See [the example report](../examples/mathematical/auditor-report.md).
Use a fenced `arc-request` JSON object with the ordinary request fields, omitting `id`. Set `gpus: 0` for Lean.
Choose either a committed `script` or an inline `script_text`; the latter is frozen, hashed and executed inside
the job's source extraction. It can write a small Lean probe there and save diagnostics under `$ARC_RUN_DIR`.

For a pinned theorem check, set `verification: true`, `script_text: "true"` (or preparation commands), and include
`verification.json` and `verification.log` in expected_outputs. The checker uses the coordinator's unchanged policy
and fresh archived source. A probe that edits its private copy does not change that formal target.
Publication receipts are in `turns/auditor-NNNN.requests.json`; results and failures return in a subsequent audit.
See [DESIGN.md §8](DESIGN.md#8-agent-protocols) for ownership and restart semantics.
