# Domain docs

This template uses a single context: `GLOSSARY.md` at the repository root and
architectural decisions under `docs/adr/`.

Before exploring an area, read the glossary and its relevant ADRs when present.
Use established domain terms in issue titles, specs, tests and reports. Surface
conflicts with ADRs rather than silently overriding them.

Create documents lazily when terms or decisions are actually resolved; missing
files do not block work and do not call for empty stubs. Use `domain-modeling`
when changing the domain model. The spec writer proposes changes, the builder
commits them in its worktree, and reviewers report conflicts without editing.

If a target project already uses `GLOSSARY-MAP.md`, preserve its context layout
and read the relevant glossary/ADRs through that map.
