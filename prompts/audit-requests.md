## Check execution

Auditor requests are enabled. To resolve a concrete uncertainty, include a JSON object in a fenced `arc-request`
block in your final report. Use the request schema below, but omit `id`: the controller assigns `audit-NNNN-K` from
this turn and block position, publishes it after a successful turn, and validates and schedules it like any other
request. You remain read-only during this turn. Do not write files or invoke compute/scheduler commands yourself.

Select an exact source_commit from the evidence you are reviewing. Use a committed script, or supply script_text
with your own Bash check. The latter is saved and hashed with the request and runs from a private extraction of that
commit. You can create a temporary Lean file there to test an implication or inspect definitions without changing
the worker's files. Save diagnostics under $ARC_RUN_DIR and include them in expected_outputs, including on failure.
Keep outputs out of controller-owned artifact files such as request.json, provenance.json and source.tar. Set gpus
to 0 for Lean and follow the site's CPU routing and thread rules. No computation runs on the login node.

Use verification: true to request the existing coordinator-pinned checker, with verification.json and verification.log
in expected_outputs. A no-op script_text of `true` suffices if no preparation is needed. The checker rebuilds a second
fresh source extraction, so exploratory edits in your script cannot alter the formal theorem being checked. You cannot
change the pin. An exploratory Lean check is not a pinned verification receipt and a successful build alone proves
neither the intended statement nor novelty.

Jobs share the campaign's existing resource budget, submission pause, deadline and lifecycle. They confer no authority
to edit the research worktree, findings, policy, controller or services. Choose useful checks, not an approval stage
for the worker. Do not duplicate an outstanding check; read the queue and active jobs. Inspect
turns/auditor-NNNN.requests.json for publication receipts. Terminal results, including failures and rejections, return
in a later audit. Reconsider affected claims against their current revisions when those results arrive; report
unresolved uncertainty explicitly meanwhile. Do not copy prior request blocks into a new report unless requesting
a new attempt. After the deadline, discuss evidence without requesting new jobs.
