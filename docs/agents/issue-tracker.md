# Issue tracker: GitHub

Specs and feature tickets live in GitHub Issues. Use the `gh` CLI. This template
does not select or create a repository: resolve the target from its GitHub
`origin` when installed in a real project, verify it with `gh repo view`, and use
`--repo OWNER/REPO` explicitly thereafter. No remote means setup is incomplete
for live jobs; it does not prevent viewing example jobs or editing this template.

## Operations

- Read: `gh issue view NUMBER --repo OWNER/REPO --json number,title,body,labels,comments,state`.
- List: `gh issue list --repo OWNER/REPO --state open --json number,title,body,labels,assignees` with the required label filters.
- Publish a spec: `gh issue create --repo OWNER/REPO --title "..." --body-file PATH --label ready-for-agent`.
- Apply/remove a role: `gh issue edit NUMBER --repo OWNER/REPO --add-label LABEL` or `--remove-label LABEL`.
- When an explicitly requested update needs a comment, use `gh issue comment NUMBER --repo OWNER/REPO --body-file PATH`.
- Close only completed work: `gh issue close NUMBER --repo OWNER/REPO`. Opening a PR alone does not complete a ticket.

Use UTF-8 files and `--body-file` for multiline bodies; keep credentials out of
files and logs. Reuse an existing input issue instead of creating a duplicate.
Factory-created issues include `Factory job: <job-id>` for recovery after an
ambiguous create response. Job folders hold local snapshots, not another tracker.

## Dependencies and slices

`/to-tickets` can split a large spec into vertical slices. Link children to their
parent with GitHub sub-issues if the installed CLI/API supports them; otherwise
put `Part of #<parent>` in the child and a task list in the parent.

Use native blocking dependencies when available. The API requires an issue's
database id, not its display number. If unavailable, record `Blocked by: #N` in
the issue body. Fetch each blocker's current state before starting its child;
an open blocker keeps the child out of implementation. Preserve dependencies
when updating an issue. A parent task list alone does not establish blockers.

## Pull requests

The factory opens a GitHub PR after successful reviews. Use the installed `pr`
skill for its body and link the source issue. See
`.claude/skills/factory/github.md` for head checks, publishing and merging.
Always stop after publication for human merge approval. An agent's APPROVE is
a readiness report, not permission to merge.

**PRs as a request surface: no.** External PRs are not automatically added to
the feature triage queue. This setting does not disable factory-created PRs.

## First use in a target repository

The chosen tracker and default labels are already approved for this template.
Verify authentication, repository access and the actual default branch before
running a job. List labels and create only missing entries from
`docs/agents/triage-labels.md`; preserve existing definitions. Running
`/factory setup` in the target configures dependencies and GitHub together;
`/setup-matt-pocock-skills` remains an optional standalone entry point.
