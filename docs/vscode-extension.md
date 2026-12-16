# VS Code extension

Status: Phase 6 complete. The extension package is `worktree-environment-manager` in `packages/vscode-extension`, with the binary `dist/extension.js` and a packaged `.vsix`. It is a thin presentation layer over `@worktree-manager/core`: it validates UI input, calls the engine, and formats state and logs. It contains no orchestration, dependency, port, process, or state logic.

## Requirements

- VS Code `^1.121.0`. The extension host must expose `node:sqlite` (Electron 37.2.3+, Node 24) so it uses the same SQLite driver and state file as the CLI and MCP server.
- Git with worktree support.
- A workspace folder inside a Git repository or worktree. The extension discovers worktrees from the first workspace folder.

## Views

### Sidebar tree view

The **Worktree Manager** activity bar has one view, **Worktrees**:

- Worktree node: label is the branch name (or folder name when detached), description is `preparation state · dependency strategy · running/total running services`, tooltip shows the path and status. Icons show badge state: ready, running, preparing, warning (stale or prunable), error.
- Child nodes:
  - **Preparation** with the preparation state and last error as tooltip.
  - **Dependencies** with the resolved dependency strategy and rationale as tooltip.
  - **Services** with runtime state, port, and health in the description; tooltip shows the command and log path.
  - **Ports** with the allocated port for each service.
- The tree refreshes after each action and reads current state from the shared engine.

### Dashboard panel

Run **Worktree Manager: Open Dashboard** from the command palette or the tree title bar. The panel shows:

- One card per worktree with branch, path, preparation badge, dependency strategy, running count, last error, and dependency rationale.
- Actions: Prepare, Prepare & Start, Start, Stop, Restart.
- A service table with runtime state, health, port, localhost URL, Open button, and Logs button.
- A log viewer that streams the selected service log tail through `engine.getServiceLogs` until the selection changes or the panel closes.
- Global Refresh and Clean Stale Environments actions.

All dynamic values and log text are HTML-escaped. The webview uses a strict content security policy with a per-render nonce and no remote resources. Actions are sent back to the extension as messages and checked before they call the engine.

## Commands

| Command | Title | Behavior |
| --- | --- | --- |
| `worktreeManager.discover` | Discover Worktrees | Lists worktrees for the workspace repository and refreshes state. |
| `worktreeManager.refresh` | Refresh Worktrees | Same as Discover Worktrees. |
| `worktreeManager.openDashboard` | Open Dashboard | Opens or reveals the dashboard panel. |
| `worktreeManager.prepare` | Prepare Environment | Prepares the selected or picked worktree. |
| `worktreeManager.prepareAndStart` | Prepare & Start | Prepares and starts services for the selected or picked worktree. |
| `worktreeManager.start` | Start All Services | Starts all services of the selected or picked worktree. |
| `worktreeManager.stop` | Stop All Services | Stops all services of the selected or picked worktree. |
| `worktreeManager.restart` | Restart Services | Stops and starts all services of the selected or picked worktree. |
| `worktreeManager.showPorts` | Show Ports | Shows allocated ports and URLs in an information message. |
| `worktreeManager.openApplication` | Open Application | Opens a service URL in the system browser. Picks the worktree and service when needed. |
| `worktreeManager.showLogs` | Show Logs | Opens the dashboard and streams the selected service log. |
| `worktreeManager.clean` | Clean Stale Environments | Stops services and removes state for worktrees that Git no longer lists. |

Tree context menus pass the clicked worktree or service to the command. Command palette invocations use a quick pick for the worktree and, when needed, the service. Cancelling a quick pick does nothing.

## Notifications and events

- Engine events from the in-process event bus show warnings for `service:failed` (including blocked dependents) and information for `port:reassigned`.
- Action results show information messages for prepare, start, stop, restart, ports, open, and clean.
- Engine errors and unexpected failures show an error message with the engine error code when available.
- Engine diagnostics go to the **Worktree Environment Manager** output channel, never stdout.

Results and UI state never include env values or secrets. State comes from engine result types, which already exclude env values.

## Build

The extension is bundled to CommonJS with tsup:

```sh
corepack pnpm --filter ./packages/vscode-extension build
```

`tsup.config.ts` marks `vscode` external and bundles Core and its runtime dependencies into `dist/extension.js`, so the extension has no runtime `node_modules` requirement. `package.json` stays CommonJS at runtime because VS Code loads `dist/extension.js` with `require`.

## Tests

Tests are under `packages/vscode-extension/tests/`:

- `model.test.ts`: view model mapping, status icons and descriptions, tree children, and command target extraction.
- `webview.test.ts`: HTML escaping, CSP nonce, action buttons, URLs, empty state, and log panel rendering.
- `controller.test.ts`: real Core engine against temporary Git repositories, with a fake host. Covers discovery, quiet activation outside a repository, prepare, start, stop, restart, ports, open URL, log streaming and stop, engine event notifications for failed and blocked services, dashboard message handling, and stale cleanup.
- `extension.test.ts`: activates the extension against a fake `vscode` module (`tests/vscode-stub.ts`), checks that every contributed command is registered, and runs prepare, prepare-and-start, show ports, open application, show logs, dashboard stop, start, stop, and clean through VS Code commands, the tree provider, quick pick, notifications, and a fake webview panel.
- `bundle.test.ts`: loads the built `dist/extension.js` with `require` while substituting the fake `vscode` module, checks that Core is bundled into the file, activates the bundle, and verifies that bundled discovery works through `node:sqlite`.

`vitest.config.ts` aliases `vscode` to `tests/vscode-stub.ts`, so extension source can be imported directly in tests. `tests/global-setup.ts` builds the extension bundle for the bundle test.

## Not covered

The extension tests use a fake VS Code host and a fake webview, not a real VS Code window. They do not verify real VS Code rendering, theme colors, or webview focus behavior. VSIX packaging is checked by `packages/vscode-extension/tests/packaging.test.ts` and `pnpm package:vsix`. The tests run on Linux; Windows and macOS paths rely on Core platform handling. Load the extension in a real VS Code 1.121+ window before release.
