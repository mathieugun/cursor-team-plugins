'use strict';

// A quick pick whose rows and headings stay in the order given while the user types. showQuickPick drops the headings then
// and sorts by label.

// create: vscode.window.createQuickPick. options: as for showQuickPick. Resolves with the row, undefined when cancelled.
function orderedPick(create, items, { placeHolder, ...options } = {}) {
  return new Promise((resolve) => {
    const pick = create();
    Object.assign(pick, options, { placeholder: placeHolder });
    try {
      pick.sortByLabel = false;
    } catch {
      // a proposed property, which a later version can refuse: the rows are then sorted during a search
    }
    pick.items = items;
    pick.onDidAccept(() => {
      const [picked] = pick.selectedItems;
      if (picked) {
        resolve(picked);
        pick.hide();
      }
    });
    pick.onDidHide(() => {
      resolve(undefined);
      pick.dispose();
    });
    pick.show();
  });
}

module.exports = { orderedPick };
