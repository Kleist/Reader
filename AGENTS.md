# Agent instructions

Reader is a single-user news reader: articles from many sources, ranked by a
model trained on the owner's swipes. Read `docs/ARCHITECTURE.md` before
changing structure. This file applies to every coding agent
(Claude Code, Antigravity, others).

## Commits

Small, atomic commits, open-source style: every commit should be easy to
review on its own and safe to revert on its own.

- **One logical change per commit.** Keep refactoring, renames, moves and
  formatting in their own commits, separate from changes in behaviour. A
  reviewer should never have to find a behaviour change inside a refactor.
- **Every commit builds and passes the checks**, so `git bisect` and
  `git revert` work. Tests go in the same commit as the change they cover.
- **Generated files go with their cause:** a lockfile with the dependency
  change, a migration with the schema change.
- **Messages:** an imperative subject of at most 72 characters ("Add feed
  fetcher", not "Added" or "Adds"), optionally prefixed with an area
  (`db: `, `web: `). Then a blank line and a body that says why, when it is
  not obvious from the subject.
- **Review fixes on an unmerged branch** are folded into the commit they fix
  (`git commit --fixup=<sha>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i
  --autosquash main`, which needs no editor) rather than piled on top as
  "fix review comments". Rewriting an unmerged PR branch
  is fine; never rewrite `main`.
- **Pull requests are merged without squashing** (rebase or merge commit), so
  the commits survive on `main`.
