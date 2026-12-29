# 95. Temporary additions

## Decisions

- A session lasts one extension activation in one window. Closing, reloading or restarting the extension host
  ends it. The picker and My setup say so. A change of project also starts fresh. Switching personal presets
  and editing project choices leave the additions in place.
- Capture the available items of a preset or plugin at the time of the choice, identified by repository and
  item. No subscription to future items or to edits of the preset. Removing and adding again takes a new
  snapshot. A plugin with no selectable children can be added as such, never as a wildcard for future children.
- A clock replaces the checkbox for a temporary-only item. A lasting tick with a temporary supplier stays a
  tick and names the overlap. Unticking it leaves the clock. A paused checkbox still means review. A supplier
  can be removed from a covered row, with a choice when there's more than one. Keep writes one project choice.
- Show the extra items and cost over the current selection in the picker. Each entry shows the savings if
  removed now, which can be zero. Compute differences of totals with the usual rounding and pauses.
- Keep the agreed upgrade path of 92-project-selection.md untouched. The first window uses its normal
  project copy. Additional simultaneous windows use separate, reusable slots, taken before registration so
  an editing path never changes to accommodate another window. Check idle copies for pending edits on reopen.

## Implementation and checks

Use lib/ for the overlay, the picker calculations, window ownership and both trees. Apply the overlay
after preset and project choices and before executable review. Keep preset saving independent of it.
Reuse the preset confirmation for new servers and hooks. Neither adding nor clearing accepts pending code.
Include live additions when guarding shared acceptance and automatic updates. Only this window's in-memory
entries can turn items on here. Keep normal two-way sync, retries, conflict handling and copy cleanup.

Wire the actions in extension.js and package.json. Test the overlapping Backend example and per-chat costs,
source edits, replacement repositories, an ordinary untick, pause/confirmation, multiple copies and recovery.
Run Node, syntax, lint, packaging and isolated Cursor checks. Update user and developer documentation. Leave the
status bar work to 96-setup-status-bar.md. No version bump, merge or push before independent review.

## Checks before review

- On macOS, the Node suite, the Python checks, syntax, lint, VSIX verification and OpenCode tarball verification.
- All 36 isolated Cursor scenarios, including temporary. The scenario checks the registered files as well as
  the two trees, cancellation, overlapping suppliers, switching presets, a team edit and a paused server.
- Two isolated Cursor processes with the same project and shared extension storage registered different
  skills of the same plugin. A third launch recovered an unsent edit from the second window as a conflict.
  Resolving it kept the edit in the clone without selecting the skill. In a separate probe, Reload Window
  and Restart Extension Host each kept the lasting choice alone in the original registered folder.
- Menu contributions and commands were tested programmatically. Keyboard navigation and mouse actions in
  the visible sidebar, Windows and Linux remain unchecked.

## Fixes after the review

- A window slot whose owner stopped beating is freed by another open window, and a slot that can't be taken shows its
  reason in the view instead of stopping the start.
- One failing copy of a closed window no longer stops its repository. Its conflicts stay listed while the repository is
  busy, and a warning says where the files are when its plugin leaves the catalog.
- Additions follow renames, and a draft that is renamed or moved. Removing one updates the views at once.
- An original is removed only when its replacement is on without the temporary additions.
- After the second and third reviews: a recorded rename leads to an agent, a server, hooks or a plugin only from an id that
  can't be another kind of item, for ticks too. A window that lost its slot
  goes on in another one and leaves the old one alone. A slot that can't be used is passed over, and while the ids of another
  window can't be read, no code is accepted. A renamed addition shows its new name and isn't offered twice.
