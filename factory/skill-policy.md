# Engineering skills in the factory

Read this file before running any factory role. Skill paths below are relative
to the job's worktree: `.agents/skills/<name>/SKILL.md`. Read the skill and the
references its current step needs; loading every installed skill dilutes context.
Use the Skill tool when available, otherwise read and follow the same files.

## Ownership and invocation

Matt Pocock's skills supply the engineering discipline. `/factory` owns job state,
worktrees, review rounds and GitHub delivery. Each role retains its output file
and the four final review verdicts remain security, UX, UI and code.

Publication ends at a PR awaiting the user. Agent APPROVE means ready for review;
only explicit human approval of the published PR and reviewed commits permits
merge. Setup, a passing check or an issue comment from a bot is not that approval.

Skills with `disable-model-invocation: true` are user entry points. Only run them
when the user requests them; do not silently chain `/to-spec`, `/to-tickets`,
`/implement`, `/implement-spec`, `/triage` or `/grill-with-docs` inside `/factory`.
Their existing GitHub issues/specs can be inputs to the factory. Reusable skills
in the table below are the default disciplines for their applicable work.

Existing user decisions carry forward. Record unresolved product decisions and
test seams in the spec, and let the orchestrator ask the user once. A subagent
must return its questions instead of inventing an answer or waiting invisibly.

## Role routing

| Role | Read and apply | Observable result |
| --- | --- | --- |
| Orchestrator | `grilling` when requirements require user decisions; `pr` when preparing a PR | Decisions captured; PR contains evidence and merge impact |
| Spec writer | `codebase-design`; `domain-modeling` when terminology or domain decisions change | Small interfaces, test seams, vertical slices and open questions in the spec |
| Builder | `codebase-design`; `tdd` for behavior changes at user-approved seams; `diagnosing-bugs` for defects; `writing-for-agents` for agent documentation | One behavior per red/green cycle, recorded evidence, focused code and docs |
| Code review | Orchestrator runs `code-review`; reviewer-code aggregates its separate Standards and Spec reports | Neither axis masks the other; one final code verdict |
| Security | Existing security checklist; `codebase-design` when assessing changed interfaces | Evidence about access, input, secrets, dependencies and trust boundaries |
| UX | Existing UX checklist; glossary and spec user stories | Observed flows, recovery states and accessibility |
| UI | Existing UI checklist; accepted design references and existing theme | Desktop/mobile evidence and visual consistency |
| Approver | Spec, all four reviews, separate code axes and `pr` evidence expectations | Evidence-backed decision for the exact reviewed commit |

Security, UX and UI remain independent required reviews. Engineering skills do
not substitute for their checks. Read-only reviewers may use a diagnosis skill
to reproduce a finding, but return it to the builder for changes.

## Tests and domain documents

Use `tdd` for changed executable behavior where the repository has a usable test
runner. Agree the public test seam with the user before adding tests; record
their approval in `spec.md`. Approval already captured in an input issue counts.
If approval is absent, return the proposed seam, what it catches and what it
misses to the orchestrator. Docs-only work uses document validation; visual-only
work can use browser evidence. Explain any case where TDD does not apply.

The builder records red output before implementation and green output afterwards
for each tested slice. Tests observe public behavior, avoid private internals,
and use independently known expected results. Refactoring follows passing checks
and review findings rather than speculative abstractions during a red/green cycle.

Read `docs/agents/domain.md` and any existing glossary/ADRs. The spec writer
proposes domain changes in its spec; the builder commits resolved changes in the
worktree. Reviewers only report conflicts. This preserves each role's file ownership.

## Installation and updates

`skills-lock.json` records the installed source paths and hashes. Keep upstream
skill bodies unchanged; factory-specific adapters belong here and in the role
instructions. Some installed skills are in-progress or out-of-scope upstream;
only route the engineering disciplines listed above automatically.

Commit `.agents/skills/` and `skills-lock.json` so every worktree has the same
version. `.claude/skills/<name>` provides Claude Code discovery. This template
uses copy mode for both agents; update them together. On Windows the installer's
default mode may create machine-specific junctions, so preserve `--copy` when
reinstalling for distribution instead of committing absolute junctions.
Keep `.claude/skills/factory/` as the factory's own entry point.

Review upstream changes and rerun factory validation before adopting updates.
