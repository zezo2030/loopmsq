# /factory setup

Guide the user in their current project. This command prepares a reusable project;
it does not start a feature or grant permission to merge future PRs. Resolve
`<skill-root>` from the location of the invoked SKILL.md, not a hard-coded path.

## 1. Inspect and choose the target

Inspect the working directory, Git root/remotes/status, root CLAUDE.md/AGENTS.md,
package manifests, installed skills and `factory/installation.json`. Read
existing instructions before changes. Check Node, npx, Git and gh availability;
Claude Code additionally needs its CLI, Codex needs native subagent support for
jobs. Report missing prerequisites and help install through official tooling
when authorized. Python is optional for the dashboard.

If inside a larger repository, show its actual root and ask before installing
there or creating a nested repository. In a new empty folder, use that folder.
Reuse completed setup; reread real state instead of resetting it. Do not switch,
reset, clean or commit unrelated existing work.

## 2. Install engineering skills and project files

Install Matt Pocock's skills locally in the chosen project, before configuring
the project. When required skills and references already exist, preserve their
versions; update only when requested. If installing into a partially configured
project, inspect existing skills/lock entries first and select missing skills
with the installer's documented options instead of overwriting customized ones.
For a fresh project:

```text
npx --yes skills@latest add mattpocock/skills --agent claude-code codex --yes --copy
```

Then run (with quoted absolute paths):

```text
node <skill-root>/scripts/bootstrap.mjs --project <project-root>
```

This copies the dashboard, seven role files, policy, tracker templates, validator
and this skill for both runtimes. It creates an empty jobs directory and backlog;
it imports no example jobs, credentials, personal repository or application stack.
It preserves existing tracker/domain docs and backlog. Managed-file conflicts
are reported before that batch writes: inspect and merge the actual conflict,
then retry. Never erase a user's edits to make setup pass.

## 3. Capture project and tracker choices

Inspect existing config and reuse confirmed choices. For missing decisions, ask
one concise round covering the currently answerable choices:

- Existing application or new application? For a new app, what should it do and
  which stack should bootstrap it? Propose a minimal scaffold after understanding
  the goal; wait for the stack choice before running framework generators.
  A user may defer the app scaffold; report the remaining prerequisite honestly.
- GitHub Issues is the factory's tracker. Reuse current GitHub config; an existing
  different tracker needs a user's decision before migration.
- Use existing triage names or the five defaults from the bundled config. In a
  fresh project recommend the defaults together, not five separate questions.
- Edit existing CLAUDE.md, else AGENTS.md. If neither exists, offer CLAUDE.md for
  Claude Code or AGENTS.md for Codex and let the user choose. Create only one.
- Use the existing domain-doc layout; otherwise one glossary and docs/adr/.

This implements the setup contract directly using the shipped templates. Do not
silently invoke the upstream user-only `/setup-matt-pocock-skills` skill. Its
standalone entry point remains available when explicitly requested.

Show the proposed instruction block, tracker/label choices and GitHub destination
before applying unresolved choices. A choice already authorized by the user
does not require another confirmation. Merge a single `## Agent skills` block
that points to `docs/agents/issue-tracker.md`, `triage-labels.md`, `domain.md`,
and `factory/skill-policy.md`. Preserve existing instructions around it.

Document verified fresh-checkout installation, dev server with a caller-selected
port, tests/build/lint/type-check commands and required development environment
variables by name. Never record secrets. For a new scaffold, run these commands
before claiming they work. For a template-only project, explain there is no app
runner yet instead of inventing npm commands. Set the policy explicitly:

> Publish the PR and wait. Merge only after this user approves the specific PR
> at the reviewed head and base commits. Agent APPROVE is readiness only.

Merge ignore rules for `/factory/jobs/`, `/.scratch/`, dependencies and local
credentials, preserving existing rules. After Git is initialized in step 4,
verify `git check-ignore` excludes a new job path and does not exclude the
installed skills/lock. Do not delete
historical/user jobs in an existing project.

## 4. Set up GitHub

Check authentication with `gh auth status`. If login is needed, run the interactive
`gh auth login` flow and let the user complete browser authentication. Never ask
for tokens in chat or print credential storage.

Reuse a verified GitHub origin. When absent, offer: connect an existing repository,
create a new one, or defer GitHub. A new repository requires an explicit owner,
name and visibility choice (recommend private); an existing one requires its
URL. Inspect an existing remote repository before connecting: if it has history
and the local folder is unrelated, clone it to an agreed directory and bootstrap
there. Never overwrite origin, force-push or join unrelated histories silently.

For a genuinely new local repository initialize Git with the chosen default
branch (recommend main). Configure Git author identity only if absent and using
the user's supplied identity. List the exact setup/scaffold files to stage,
inspect the staged diff for unrelated files/credentials, then commit the initial
setup. Stage explicit paths, never all existing user work. For a new repository:

```text
gh repo create OWNER/NAME --private --source <project-root> --remote origin --push
```

Use `--public` only when that visibility was selected. Recheck remote state before
retrying a create that may have succeeded. For an existing origin, use its default
branch and normal non-force push. If protections prevent bootstrapping directly,
publish setup on a branch/PR and wait for the user to merge it; do not bypass them.
This setup PR is also subject to explicit human merge approval.

Verify repository access/default branch and that Issues are enabled. Ask before
changing repository settings if needed. List labels, creating only missing
configured labels without changing existing definitions. Keep external-PR triage
off; this does not disable PRs the factory opens.

## 5. Validate and hand off

Run `node scripts/validate-factory.mjs` from the project. Verify root instructions,
commands, GitHub origin/auth/access, labels, and that setup files/skills/lock are
committed on the fetched remote default branch. New worktrees start there, so
local-only setup is not sufficient. Reconcile any tracked, pre-existing runtime
files by explaining what remains; do not remove them without authorization.

Report either **Ready** or the concrete remaining steps (for example deferred
GitHub, scaffold decision, authentication, setup PR waiting for merge). Preserve
completed steps on rerun; no fake-ready flag, test issue or test PR is needed.
If new Claude agents/skills are not discovered in this session, tell the user to
start a fresh session in the same project. Installation is otherwise persistent.

Offer the first command without starting work unless already requested:

```text
/factory <small feature or GitHub issue URL>
```

Codex equivalent: `$factory <feature>`. Remind the user that it stops with a PR
link and that `/factory approve <job-id>` (Codex: `$factory approve <job-id>`)
is a separate, later human merge decision.
