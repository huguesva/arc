# Gromov–Wasserstein mathematical research

## Question
Investigate structure of optimal couplings and Monge maps, especially in one dimension. Seek precise extensions,
counterexamples, tractable distribution families and computationally useful structure. ARC itself remains generic.

## Establish the exact problem
Write the chosen functional, marginal constraints, measure spaces, moment assumptions, normalization and powers
explicitly before comparing results. Distinguish inner-product costs from squared-distance costs, regularized from
unregularized GW, and finite atomic from absolutely continuous measures. A result in one setting is not automatically
a result in another. Keep the original target visible when exploring restricted or conditional statements.

## Starting source
Dumont, Lacombe and Vialard, On the existence of Monge maps for the Gromov–Wasserstein problem,
arXiv:2210.11945v3, https://arxiv.org/abs/2210.11945v3. Retrieve the full paper and record exact theorem statements and
assumptions before using them. Audit subsequent literature before claiming novelty. Distinguish the paper's proved
map/2-map statements from its numerical examples. Do not presume this source is the latest result.

## Useful directions
Investigate small exact finite problems, analytic special families, sufficient conditions for monotone optimizers,
and counterexamples to overly broad Monge claims. Preserve negative searches with their domains. Local solver
outputs are exploratory unless a global certificate is available. Finite examples alone do not settle continuous
existence questions. Let evidence determine useful directions; there is no prescribed search sequence.

## Formalization
Inventory the selected mathlib revision and missing infrastructure. Develop informal arguments alongside Lean.
Formalize useful lemmas and exact certificates selectively; do not require formalization before every observation.
Pin target statements and definitions for each verification policy. The bundled Lean fixture checks only a small
algebraic identity; it does not establish anything about optimal GW couplings. Extend the project and policy as
research goals become precise, with changed targets explicitly recorded.

## Resources and records
CPU-only requests initially; campaign gpu_cap is zero. Use site CPU routing and persistent campaign storage. Share
pinned toolchains and trusted dependency caches across checks. Keep complete versioned knowledge records and proof
sources, a concise findings.md and notes documenting failed approaches and unresolved auditor objections. Respect
only the configured resource limits and deadline. Report formal checking, statement fidelity and novelty separately.
