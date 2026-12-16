# Worktree Environment Manager (VS Code extension)

This folder contains the VS Code extension. It is a thin presentation layer over `@worktree-manager/core`. It contains no orchestration, dependency, port, process, or state logic.

Status: Phase 5 complete. See `docs/vscode-extension.md` in the repository for the full guide.

## Features

- **Sidebar Tree View:** worktrees, preparation state, dependency strategy, services, ports, and status badges.
- **Webview Dashboard:** worktree cards, allocated ports, clickable localhost URLs, log viewer, and actions: Prepare, Prepare & Start, Start, Stop, Restart, Clean.
- **Commands:** Discover Worktrees, Prepare Environment, Prepare & Start, Start All Services, Stop All Services, Restart Services, Show Ports, Open Application, Show Logs, Refresh Worktrees, Clean Stale Environments, Open Dashboard.
- **Notifications and log streaming:** warnings and information from Core Engine events, and streamed service log tails read through the engine.

## Requirements

- VS Code `^1.121.0`. The extension host must expose `node:sqlite` (Electron 37.2.3+, Node 24) so it uses the same SQLite driver as the CLI and MCP server.
- Git with worktree support.

## Build and test

```sh
corepack pnpm --filter ./packages/vscode-extension build
corepack pnpm exec vitest run packages/vscode-extension/tests
```

## Packaging notes

- The extension `package.json` name is `worktree-environment-manager`, not `@worktree-manager/vscode-extension`, because VS Code extension IDs must be lowercase and unscoped.
- At runtime the extension is CommonJS (`dist/extension.js`). tsup bundles it with `vscode` marked external and Core bundled in, so the extension has no runtime `node_modules`.
- Package with `pnpm package` (runs tsup, then `vsce package`).
