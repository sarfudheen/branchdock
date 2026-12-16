# Grovekeeper (VS Code extension)

Manage isolated development environments for Git worktrees directly inside VS Code. Each worktree gets its own dependencies, `.env` overrides, conflict-free ports, detached service processes, and streamed logs—synchronized with the `gk` CLI and `gk-mcp` MCP server through `<git-common-dir>/grovekeeper/state.db`.

This package is a thin presentation layer over `@grovekeeper/core` with no orchestration, dependency, port, process, or state logic of its own. See `docs/vscode-extension.md` in the repository for the full architecture and command reference.

## Requirements

- **VS Code `^1.121.0`** (the extension host must expose built-in `node:sqlite` from Electron 37.2.3+ / Node 24+ so it shares the same SQLite WAL database as `gk` and `gk-mcp`).
- **Git `>=2.30`** with `git worktree` support.
- A workspace folder opened inside a Git repository or worktree.

## Installation

### Option 1: Install from the repository root (recommended)

```sh
# Linux / macOS
./scripts/install.sh --install-extension

# Windows (PowerShell)
.\scripts\install.ps1 --install-extension

# Or via npm script (after dependencies are installed)
npm run install:vsix
```

### Option 2: Package `.vsix` and install manually

1. Package the extension from the repository root:

   ```sh
   npm run package:vsix
   ```

2. Install the generated `.vsix`:

   - **CLI:** `code --install-extension packages/vscode-extension/grovekeeper-0.1.0.vsix --force`
   - **VS Code UI:** Open the Extensions view (`Ctrl+Shift+X` / `Cmd+Shift+X`), click `...` -> **Install from VSIX...**, and select `packages/vscode-extension/grovekeeper-0.1.0.vsix`.

## Usage

1. Open any folder inside a Git repository in VS Code.
2. Click the **Grovekeeper** icon in the Activity Bar to open the **Worktrees** tree view.
3. Run **Grovekeeper: Discover Worktrees** (or **Grovekeeper: Open Dashboard** from the Command Palette / view title bar).
4. Use inline tree actions or dashboard cards to **Prepare**, **Prepare & Start**, **Start**, **Stop**, **Restart**, open localhost URLs, stream service logs, or **Clean Stale Environments**.
5. Optional: Add `.grovekeeper.json` at the worktree root to customize services, `dependsOn` ordering, health checks, port ranges, and env rules (or omit it for zero-config Node.js script auto-discovery).

## Features

- **Sidebar Tree View:** Worktrees, preparation state, dependency strategy, services, allocated ports, and status badges.
- **Webview Dashboard:** Worktree cards, allocated ports, clickable localhost URLs, live log viewer, and lifecycle actions (`Prepare`, `Prepare & Start`, `Start`, `Stop`, `Restart`, `Clean`).
- **12 Commands:** `Discover Worktrees`, `Refresh Worktrees`, `Open Dashboard`, `Prepare Environment`, `Prepare & Start`, `Start All Services`, `Stop All Services`, `Restart Services`, `Show Ports`, `Open Application`, `Show Logs`, and `Clean Stale Environments`.
- **Notifications & Log Streaming:** Warnings and info messages from Core Engine events (`service:failed`, `port:reassigned`), engine diagnostics in the **Grovekeeper** Output channel, and streamed service log tails.

## Build, Test & Packaging

Run from the repository root:

```sh
node scripts/pnpm.mjs --filter ./packages/vscode-extension build
node scripts/pnpm.mjs exec vitest run packages/vscode-extension/tests
npm run package:vsix
```

### Packaging notes

- The extension `package.json` name is `grovekeeper` (unscoped lowercase, as required by VS Code Marketplace / `vsce`), not `@grovekeeper/vscode-extension`.
- At runtime the extension is CommonJS (`dist/extension.js`). `tsup` marks `vscode` external and bundles `@grovekeeper/core` and its runtime dependencies, so the packaged `.vsix` requires no runtime `node_modules`.
