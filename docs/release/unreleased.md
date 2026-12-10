# Unreleased

- Add the opt-in `repofit comments` rule for JS/TS worktrees. Scan all supported
  source files or only lines added or edited since `--base <ref>`. Preview one
  replacement recommendation per comment: use a lint rule for a coding
  convention, enforce and test an invariant, refactor a workaround, or preserve
  rationale elsewhere. Consecutive standalone line comments are reported as
  one block, and policy proposals cite a matching call or import. `--write`
  removes only clearly redundant comments. Default fitness checks are unchanged.
