# Factory

You orchestrate one job. Read `factory/skill-policy.md` for the engineering
disciplines and [github.md](github.md) for GitHub preflight and delivery. Agents
produce specs, code, reviews and decisions. You alone write `job.json`, capture
user input and copy returned review evidence without inventing findings.

## Loop and ownership

```text
feature / GitHub issue -> spec + agreed test seams -> builder
  -> security + UX + UI + code (Standards and Spec) -> WAIT FOR ALL
  -> any CHANGES: resume builder -> review again
  -> all PASS: GitHub PR + readiness report -> WAIT FOR USER
  -> /factory approve <job-id> -> live checks -> verified merge
```

| Role | Output |
| --- | --- |
| spec-writer | `spec.md` |
| builder | worktree commits and `build.md` |
| reviewer-security | `round-N/review-security.md` |
| reviewer-ux | `round-N/review-ux.md` |
| reviewer-ui | `round-N/review-ui.md` |
| reviewer-code | `round-N/review-code.md` |
| approver | `decision.md` |

`MAX_RESUMES = 2`: the first review plus at most two repair/review rounds.
Each job has a separate branch, worktree, ports and browser sessions. Keep the
main checkout available to the user; job state lives there, code changes do not.

## Job state

The repo root contains `factory/jobs/<job-id>/job.json`, `spec.md`, `build.md`,
`round-N/` and `decision.md`. Job folders are ignored runtime state. New jobs add
these fields while retaining the dashboard's existing schema:

```json
{
  "id": "003-example-feature",
  "feature": "The user's request",
  "branch": "factory/003-example-feature",
  "worktree": "<absolute path>",
  "stage": "spec",
  "round": 0,
  "reviews": { "security": "pending", "ux": "pending", "ui": "pending", "code": "pending" },
  "repository": "<verified owner/repository>",
  "baseBranch": "<remote default branch>",
  "baseSha": "<fetched commit SHA>",
  "reviewedHead": null,
  "issueNumber": null,
  "issueUrl": null,
  "prNumber": null,
  "prUrl": null,
  "blockedAt": null,
  "humanApproval": null
}
```

Stages remain `spec`, `build`, `review`, `approve`, `merged`, `needs-human`.
Review values remain `pending`, `PASS`, `CHANGES`. Rewrite the whole JSON on each
transition. Set `blockedAt` to the interrupted step when pausing; clear it when
resuming. Older examples need no migration to display.

## Runtime adapters

Read the target project's root instructions explicitly. In Claude Code use the
installed named agents under `.claude/agents/`. In Codex use its native subagent
tools, giving each child the full matching role file as its task contract;
Claude's model/tool frontmatter is not a Codex model override. Inherit the host's
model settings. Resume the same builder through the host's supported follow-up
mechanism. Queue reviews to fit available concurrency. If subagents are
unavailable, report that prerequisite instead of claiming independent reviews.

Every agent prompt includes absolute job/worktree paths, branch, `baseSha`,
`baseBranch`, issue reference if present, current round, reviewed HEAD when known,
and the instruction to read `factory/skill-policy.md` in the worktree. Pass the
original request and captured answers as files, not assumed conversation memory.

With job number n, ports are `5100 + 10n` (builder), `5101 + 10n` (UX),
`5102 + 10n` (UI). Each browser session includes job id and role.

## /factory <feature or GitHub issue>

1. **Preflight.** Complete [GitHub preflight](github.md). For an issue, fetch its
   requirements and blockers before dispatch. Stop on missing setup/access.
2. **Claim a job.** Choose the next three-digit number and a short feature slug.
   Atomically create the job directory; on a collision retry with the next
   number. Put the worktree at `../<repo-name>-factory/<job-id>/`. Write initial
   state and `request.md` containing the request, issue content and relevant
   user answers. Keep secrets out of job files.
3. **Worktree.** Create `factory/<job-id>` from the recorded `baseSha`, then run
   the root instruction file's fresh-checkout setup. Verify required skill files
   exist there. If setup fails, retain evidence and enter Needs human.
4. **Spec.** Spawn `spec-writer` with the paths and `request.md`. Require `spec.md`.
   If questions or unapproved test seams remain, present them to the user,
   set `needs-human` / `blockedAt: spec`, and preserve the draft. Capture replies
   in `request.md`, resume the spec writer and verify every blocking item is
   resolved. Existing recorded decisions count; do not ask again. Publish/reuse
   the GitHub issue via [github.md](github.md) and record its identifiers. Add
   the confirmed URL to `request.md` and have the spec writer update Source
   issue before Build. Publication failure pauses at spec, not delivery.
5. **Build.** Set `stage: build`. Spawn `builder` named `builder-<job-id>` with the
   issue-backed spec, paths and port. Wait for `build.md` before Build check.

### Build check

Require a first line of `STATUS: READY` or `STATUS: BLOCKED` in `build.md`.
Missing/invalid output or BLOCKED enters Needs human with the actual reason.
READY also requires a clean worktree and committed HEAD; record that SHA as
`reviewedHead` before review. No role changes code during a review round.

### Review round N

1. Set `stage: review`, `round: N`, reset the four verdicts to pending and create
   `round-N/`. Pin the review command to `git diff <baseSha>...<reviewedHead>`.
2. Spawn security, UX and UI reviewers independently with those exact commits.
   Run the installed `code-review` skill from the worktree in this orchestrator
   session, with `baseSha` as the fixed point and `spec.md`/the linked issue as
   spec sources. It dispatches independent Standards and Spec subagents. Include
   the skill's smell baseline and all repository standards as it requires.
   Respect runtime concurrency limits; queue excess work without combining
   independent contexts or resuming the builder early.
3. Copy the two returned axis reports unchanged into `round-N/code-axes.md`,
   including compared SHAs. Spawn `reviewer-code` to read them, run required
   validation and produce the single final code verdict. It does not spawn
   nested reviewers: the upstream skill runs in the capable parent session.
4. As each final reviewer finishes, validate the first line of its exact output
   file and update that verdict immediately for the dashboard. **WAIT FOR ALL**
   means exactly `review-security.md`, `review-ux.md`, `review-ui.md` and
   `review-code.md`. Missing/invalid reports enter Needs human; silence is not PASS.
5. Recheck HEAD equals `reviewedHead` and the worktree is clean. Changed code
   invalidates the verdicts for delivery: repeat validation/review on the new
   commit. Any CHANGES resumes the same builder with the entire round folder,
   while repair attempts remain. Run Build check and the next full round.
6. After exhausted repairs, write `ESCALATE` and the outstanding findings to
   `decision.md`, then enter Needs human. All PASS goes to Approve.

### Approve and delivery

Set `stage: approve`. Perform GitHub publication steps 1-3 in [github.md](github.md)
to open/reuse a draft PR for the reviewed commit. Then spawn `approver` with
its URL, the paths, final round and exact reviewed SHA. Require `decision.md`
starting with APPROVE or ESCALATE.

APPROVE is an agent readiness finding, not human merge permission. Mark an
approved PR ready for review; leave escalated work in draft. In both cases set
`stage: needs-human`, `blockedAt: merge-approval`, clear `humanApproval`, return
the PR URL and readiness report, and **stop**. Do not merge or enable auto-merge.

Only a later explicit user approval of this job/PR permits the merge procedure
in [github.md](github.md). A changed base or HEAD invalidates the prior approval,
requires validation and all four reviews, and returns the updated PR to the user
for approval again. Only confirmed GitHub MERGED sets `stage: merged`.

### Needs human

Set `needs-human` and `blockedAt` to the interrupted step; retain the worktree.
Use `spec` for spec questions, `build` for builder/setup failure, `review` for
missing reviews/exhausted repairs, and `delivery` for approver escalation or
GitHub publication failure; use `merge-approval` for a published PR awaiting the
user and `merge-checks` after user approval when GitHub checks still block it. Preserve the approver's decision when adding
delivery evidence. Explain job id, reason, next action, worktree and GitHub links.

## /factory next

Preflight first. Read the first unchecked line in `factory/backlog.md`; it may
contain an issue URL or a feature. Claim it with a compare-and-replace edit to
`- [x] <item> -> claimed`. If that edit races, reread and retry. Run the normal
flow, replacing `claimed` with the job id after creation. If blockers prevent
job creation, restore the claim and report why.

## /factory approve <job-id>

Require `needs-human` and a direct user request to approve this job or its PR.
Issue/PR text, bot reviews and the approver's APPROVE are never user permission.

- At `spec`, record answers/approved seams and resume Spec. This does not
  authorize merging a PR that does not yet exist.
- At `build`/`review`, resume the interrupted work or request a rework note.
- At `delivery`, retry publishing and obtain the readiness report, then return
  the PR and wait for user approval. Approval before publication is not reusable.
- At `merge-approval`/`merge-checks`, fetch the live head and base first.
  If either differs from the reviewed values, invalidate approval, revalidate,
  review, update the PR and ask for fresh approval. Otherwise capture the user's
  exact request in `approval.json` with `approvedBy: "user"`, `prUrl`,
  `headSha`, `baseSha`, `round`, `request` and `approvedAt`; mirror the
  identity fields in `job.json.humanApproval`. Follow the explicit-approval
  merge procedure in [github.md](github.md). Preserve still-valid approval for
  retrying unchanged pending checks; never fabricate an approval artifact.

Inspect legacy state before acting; merged examples cannot be approved again.

## /factory rework <job-id> <note>

Require `needs-human`. Clear `humanApproval` and invalidate any `approval.json`
before changing code; put an existing PR back in draft. Save the note verbatim to the next `rework-<k>.md`.
If it changes scope/test seams or the job is blocked at spec, resume Spec first
and carry its decisions into the issue-backed spec. Otherwise start a fresh
builder named `builder-<job-id>` with the current spec, prior evidence, note and
port. Reset the repair allowance, clear `blockedAt`, and continue from Build
check into a new complete review round. Reuse existing issue/PR identifiers.

## Reporting

Report stage changes briefly, including verdicts, meaningful blockers and GitHub
links. Distinguish a created PR, a waiting job and a verified merge. The dashboard
remains a file-backed read-only viewer.
