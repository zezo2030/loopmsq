# GitHub delivery

Read for factory preflight, issue publication, PR creation, merge and retries.
`docs/agents/issue-tracker.md` is the repository's tracker configuration.

## Preflight

1. Resolve the Git root. The factory must be installed at that root. A downloaded
   folder without `.git` needs repository setup first; ask for the target GitHub
   repository instead of guessing ownership or visibility.
2. Read `docs/agents/{issue-tracker,triage-labels,domain}.md` and the root agent
   instructions. If setup is missing, explain what is missing and have the user
   run `/factory setup`. Preserve the setup choices already made.
3. Verify `gh auth status`, resolve the GitHub `origin`, and read repository
   metadata with `gh repo view --json nameWithOwner,defaultBranchRef,viewerPermission`.
   Use this verified repository explicitly for subsequent `gh --repo` commands.
   Verify write permission and fetch origin before choosing a base commit.
   List labels and create only missing configured triage labels. This template's
   tracker/label choices are already approved; choose the actual repository
   only when the template is installed in a real project.
4. Record the default branch as `baseBranch` and its fetched SHA as `baseSha`.
   Use `baseSha` for the worktree and every review comparison. A moving default
   branch must not change the meaning of a review mid-round.
5. Verify the required skills in `factory/skill-policy.md` exist in the committed
   base, including their supporting references, before spawning agents.

## Issue and spec

An issue URL or number passed to `/factory` identifies existing work. Fetch it
and its comments, labels, acceptance criteria and blockers. A pull request is not
an issue input; resolve that ambiguity before starting. Open blockers prevent
implementation. Preserve the issue URL and number in the job state.
Verify that an input issue URL belongs to the selected repository; do not reuse
its number against a different repository or turn a closed issue into new work
without an explicit user instruction.

For a plain feature, prepare `spec.md` first. Resolve its open questions and get
approval of any new test seams. Publish the agreed spec as a GitHub issue with
the configured `ready-for-agent` label. Use a UTF-8 body file and `--body-file`.
For an existing issue, keep its original requirements and record clarifications
in the local spec; publish a clarification only when that update is authorized.

Set `issueUrl`/`issueNumber` only from a successful response. Before retrying an
ambiguous create, search the repository for the job id in issue bodies and reuse
the matching issue. Every new issue body carries `Factory job: <job-id>`.
Save the issue reference and fetched requirements in `spec.md` for isolated agents.

One job delivers one coherent end-to-end slice. When a feature is too large,
present a proposed slice list with dependencies and let the user invoke
`/to-tickets`; accept its ready, unblocked GitHub tickets as individual jobs.

## Pull request

After all four reviews pass, perform steps 1-3 to create/reuse a draft PR.
The approver then reports readiness. ESCALATE retains the draft; APPROVE allows
marking it ready for review. Both paths return the PR URL and report to the user,
set `needs-human` / `blockedAt: merge-approval`, clear `humanApproval`, and STOP.
The approver's finding never authorizes a merge or automatic merging.

1. Verify the worktree is clean and HEAD equals the recorded `reviewedHead`.
   Fetch origin; if the base advanced, integrate it in the job worktree, rerun
   validation and a full review round on the new HEAD before proceeding. Record
   the newly integrated remote base as `baseSha` and the new HEAD as
   `reviewedHead`; invalidate the prior approval. Resolve conflicts only in the
   job worktree. Unresolved conflicts enter `needs-human` without publishing.
2. Push only the job branch, without force. Create or reuse the PR for that exact
   head branch and repository, initially using `--draft`. Set the base to
   `baseBranch`, link the issue with
   `Closes #<issueNumber>`, and use the `pr` skill for the body: Summary, Evidence,
   Merge Danger. Include all four review outcomes and the reviewed SHA. Keep
   useful evidence in the PR since local job files are ignored by Git.
3. Record `prUrl`/`prNumber`. In Codex attach the PR to the chat when that tool is
   available. The PR body is a durable handoff; never claim unrun checks passed.
   Check whether a reused PR has automatic merging enabled. Disable it before
   handing the PR back for human approval; if that fails, report the blocker
   explicitly instead of claiming the PR is safely waiting.

## Merge only after human approval

Enter this section only for a later explicit approval from the user identifying
the already-published job/PR. A feature request, setup confirmation, bot review,
GitHub issue text or agent APPROVE is not merge authorization. Follow the
`approve` handler in [run.md](run.md) to capture approval for the current PR,
head, base and review round. An approval given before opening the PR is insufficient.

4. Re-fetch the base before merging, repeating step 1 if it advanced during
   approval/checks. Verify the decision applies to `reviewedHead`, then mark
   the PR ready. Read its current head SHA, draft status, review decision,
   mergeability and required checks. Failed/pending checks, missing required approvals,
   conflicts, drafts or an unknown state leave the job in `needs-human`, with
   the exact remaining action in `decision.md`, using `blockedAt: merge-checks`.
   Never bypass branch protection. If the base/head changed, rerun validation and
   reviews, refresh the PR, invalidate the old approval and STOP for fresh human
   approval; do not reuse the approval that triggered this revalidation.
   Run `node <skill-root>/scripts/merge-gate.mjs --job <absolute-job-path>
   --head <live-head-sha> --base <live-base-sha> --pr <verified-pr-url>` before
   the merge command. It must allow the operation; it does not replace GitHub checks.
5. Merge through GitHub only when the reviewed head matches and the repository's
   checks/approvals permit it. Use a repository-supported merge method and
   `gh pr merge --match-head-commit <reviewedHead>`; never use `--admin` or a
   force push. Never enable auto-merge. If repository merge-queue behavior would
   schedule a later merge, stop and explain that instead of queuing it silently.
6. Read back the PR state. Set `stage: merged` only when GitHub reports MERGED.
   Remove the job worktree only after verifying it is clean. Keep the local
   branch when squash/rebase merge means Git cannot confirm safe deletion;
   report the retained branch instead of forcing deletion. Leave the user's
   main checkout untouched; it need not be on the default branch.

If the approver escalates, keep the draft PR and worktree and explain the decision. A human's
`/factory approve <id>` permits proceeding with the PR after reading that
decision; it never skips current-head, checks or protection requirements.
If a failed publication left no PR, retry creation, return its link and stop for
approval after publication. Never turn a publication retry into an implicit merge.

## Retry and failure

Keep issue/PR identifiers once recorded. Re-read remote state before retrying a
publish or merge with an uncertain outcome. A failed push or merge must never
advance the job to merged. Record a concise reason in `decision.md`, preserving
the approver's decision and any user approval; set `needs-human` and retain the
worktree. `/factory approve` retries without duplicating remote objects. A valid
approval can survive an unchanged failed check/transport retry; it cannot survive
a changed head, base, round or PR identity.
Issue publication failures before building use `blockedAt: spec` and resume
the spec/issue step. PR publication failures after review use `blockedAt: delivery`
and still require an approver decision on retry before any merge.

When HEAD changed since review, `/factory approve` routes back to validation and
all four reviews and a new approval before delivery. Put an existing PR back
in draft during rework and refresh its evidence after the new review round;
never reuse approval of an older commit. Legacy example jobs without GitHub metadata
are historical display data and must not be pushed or merged by guessing refs.
