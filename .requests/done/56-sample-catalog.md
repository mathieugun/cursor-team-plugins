# 56: Try it with a sample project

From `ideas.md`:

> **Try it with a sample project.** Add a walkthrough option with a small bundled catalog and one sample task. Enable
> a shared review skill and see it used in a new chat without setting up a remote or getting repository access.

Decisions (2026-12-09):

- The extension bundles a sample catalog (marketplace `sample`: plugins `review` with skill `code-review`, `writing`
  with skill `commit-message`) and a sample project (`README.md` with the task, `cart.js` with three planted bugs).
- **Team Plugins: Try the sample catalog** copies both into the extension's storage (missing files only, never
  overwriting), adds the catalog to `teamPlugins.localRepositories`, reveals it in the view and offers
  **Open sample project**. It ticks nothing: the user ticks `review`, as the walkthrough teaches.
- **Team Plugins: Open the sample project** opens the sample project in a new window; there the extension opens its
  README preview. The `code-review` skill makes the agent's answer start with a fixed line, so the user sees the
  shared skill was used.
- Offered in the walkthrough's "Add a team repository" step, a new last step "Try it in a new chat", and the empty
  view's welcome text. Removed with the existing **Remove repository**.
- No git, remote or repository access needed: the sample is a plain folder followed as a local repository.
