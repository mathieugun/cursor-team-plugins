# The team repository

A team repository is a git repository holding your team's Cursor plugins. Ask your team for its URL.

Click **Add repository** and paste the URL, in any of these forms:

- `https://example.com/org/team-plugins.git`
- `git@example.com:org/team-plugins.git`
- `ssh://git@example.com/org/team-plugins.git`

The URL is checked at once, then the repository is cloned in the background. It is checked for updates every hour
(`teamPlugins.updateIntervalMinutes`), and **Sync now** in the **Catalog** header checks at once.

If a teammate shares a `cursor://` invite link, opening it adds the repository after confirmation (and suggests a team
preset if one was included). After adding a repository, choose a team preset to preview its contents, or press `Esc`
to skip.

To follow a branch other than the repository's default one, right-click the repository and choose **Switch branch…**.
Pick **Global** to update `teamPlugins.repositories` for every window, or **This project** to pin a branch in
`teamPlugins.projectRepositories` for this project only. Follow one repository per team, or as many as you need.

**Plugin authors**: **Add a local clone** follows a clone you already have. Your edits are picked up live, and the
extension never runs a git command that changes it.
