# Worktree Environment Manager

A development environment orchestrator for Git worktrees and AI coding agents.

Create a Git worktree, and get an independently runnable development environment: its own dependencies, env files, ports, service processes, and logs. Run the main branch and several agent worktrees at the same time without repeating project setup.

## Status

**Phase 6 complete: the Core Engine, the CLI (`gk`), the stdio MCP server (`gk-mcp`), the VS Code extension, VSIX packaging, and multi-agent validation are implemented and tested.**

The repository currently contains:

- the finalized architecture proposal in [docs/architecture.md](docs/architecture.md);
- the pnpm workspace, TypeScript configs, and Vitest config;
- the complete Core Engine in `packages/core/src` (`@worktree-manager/core`);
- the thin CLI in `packages/cli/src` (`@worktree-manager/cli`);
- the thin stdio MCP server in `packages/mcp-server/src` (`@worktree-manager/mcp-server`);
- the thin VS Code extension in `packages/vscode-extension/src` (`worktree-environment-manager`): sidebar tree view, webview dashboard, commands, notifications, and log streaming;
- Vitest unit tests, temporary Git repository integration tests, CLI end-to-end tests, MCP tool tests, and VS Code extension tests;
- documentation in [docs/cli.md](docs/cli.md), [docs/configuration.md](docs/configuration.md), [docs/development.md](docs/development.md), [docs/mcp-configuration.md](docs/mcp-configuration.md), and [docs/vscode-extension.md](docs/vscode-extension.md).

Phase 6 validation and packaging checks are complete. See `docs/development.md` for scripts.

## Architecture in short

```text
CLI (gk) ─┐
MCP server         ─┼──▶ @worktree-manager/core ──▶ <git-common-dir>/worktree-manager/
VS Code extension  ─┘      (all business logic)        state.db, locks/, logs/
```

- **Core Engine first.** `@worktree-manager/core` is a standalone TypeScript package with no VS Code dependency. It owns worktree discovery, dependency reuse, env file handling, port allocation, detached service processes, health checks, state, and cleanup.
- **Thin clients.** The CLI, MCP server, and VS Code extension only delegate to the engine.
- **Shared state per repository.** SQLite in WAL mode, lock files, and service logs live in `<git-common-dir>/worktree-manager/`. No tracked project file is changed for state.
- **No native addons.** State uses the built-in `node:sqlite` module, so the VS Code `.vsix` has no ABI rebuild risk.
- **Cross-platform.** Directory junctions on Windows, POSIX process groups, `taskkill` on Windows, and OS-specific PID ownership checks.

See [docs/architecture.md](docs/architecture.md) for the full design, risks, and mitigations.

## Packages

| Package | Folder | Role | Phase |
| --- | --- | --- | --- |
| `@worktree-manager/core` | `packages/core` | Engine, schemas, state, orchestration | 2 |
| `@worktree-manager/cli` | `packages/cli` | `gk` command line tool | 3 |
| `@worktree-manager/mcp-server` | `packages/mcp-server` | `gk-mcp` stdio MCP server | 4 |
| `worktree-environment-manager` | `packages/vscode-extension` | VS Code tree view, dashboard, commands | 5 |

## Quick start (development)

```sh
corepack enable
pnpm install
pnpm typecheck
```

See [docs/development.md](docs/development.md) for scripts, conventions, and the test layout.

## CLI

```text
gk discover [--json]
gk prepare [--path <path> | --all] [--force] [--json]
gk start [--path <path> | --all] [--service <name>]... [--json]
gk prepare-start [--path <path>] [--force] [--service <name>]... [--json]
gk stop [--path <path> | --all] [--service <name>]... [--json]
gk restart [--path <path>] [--service <name>]... [--json]
gk status [--path <path> | --all] [--json]
gk ports [--path <path>] [--json]
gk logs [--path <path>] --service <name> [--tail <lines>] [--json]
gk clean [--json]
```

In `--json` mode, stdout contains only one valid JSON document; diagnostics go to stderr. Exit codes are stable and documented in [docs/cli.md](docs/cli.md) along with the JSON output shapes and examples.

## MCP server

`gk-mcp` is a stdio Model Context Protocol server with eight tools: `list_worktrees`, `prepare_worktree`, `prepare_and_start_worktree`, `start_services`, `stop_services`, `get_worktree_status`, `get_worktree_ports`, and `get_service_logs`. It starts only when `WORKTREE_MANAGER_ALLOWED_ROOTS` lists at least one absolute directory, and every tool path must resolve inside those roots. See [docs/mcp-configuration.md](docs/mcp-configuration.md) for tool inputs, error format, and client configuration.

## VS Code extension

The extension `worktree-environment-manager` adds a **Worktree Manager** activity bar view with worktrees, preparation state, dependency strategy, services, ports, and status badges. It also has a dashboard panel with worktree cards, allocated ports, clickable localhost URLs, a log viewer, and actions: Prepare, Prepare & Start, Start, Stop, Restart, and Clean. Commands include Discover Worktrees, Prepare Environment, Prepare & Start, Start All Services, Stop All Services, Restart Services, Show Ports, Open Application, Show Logs, Refresh Worktrees, Clean Stale Environments, and Open Dashboard. Notifications come from engine events, and logs stream from the shared log files through the engine. The extension is bundled with Core into one CommonJS file and needs VS Code `^1.121.0`. See [docs/vscode-extension.md](docs/vscode-extension.md).

## Configuration

Zero-config works for Node.js projects. Add `.worktree-manager.json` at the worktree root to define services, port ranges, env copy rules, and dependency strategy. Start from [examples/worktree-manager.json](examples/worktree-manager.json) and see [docs/configuration.md](docs/configuration.md).
