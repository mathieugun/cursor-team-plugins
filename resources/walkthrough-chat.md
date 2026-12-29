# Try it in a new chat

Plugins are read when a chat starts: a chat you opened before ticking a plugin doesn't see it. Open a new one with
`Ctrl+L` (`Cmd+L` on macOS).

- **No team repository yet?** Run **Team Plugins: Try the sample catalog**. It adds a small catalog bundled with the
  extension: the plugins `review` and `writing`.
- **Open the sample project** (**Team Plugins: Open the sample project**) opens a folder with a `README.md` and `cart.js`,
  a short file with planted bugs. Tick `review` under `sample` in **Catalog** (or choose the `reviewer` preset in
  **My setup**). That choice stays private to the sample project.
- In a new chat there, type `Review cart.js`. With `review` ticked, the answer starts with "Reviewed with the team's
  code-review skill (sample catalog).": the agent used the shared skill.

To remove the sample, right-click `sample` in the view and pick **Remove repository**.
