# Try Team plugins

This project is a sample for the Team plugins extension: one file, `cart.js`, with a few planted bugs.

1. Open the **Team Plugins** view in the activity bar and tick `review` under `sample` in **Catalog** (or pick
   **Choose a preset…** in **My setup** and use `reviewer`). Your choice stays private to this project.
2. Open a new chat: `Ctrl+L` (`Cmd+L` on macOS). Plugins reach the agent in new chats only.
3. Type `Review cart.js` and send it.

The answer starts with "Reviewed with the team's code-review skill (sample catalog).": the agent used the shared
skill you ticked, from the sample catalog, with no repository to clone.

When you are done, untick `review`, or right-click `sample` in the view and pick **Remove repository**.
