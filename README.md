# Grovekeeper

A development environment orchestrator for Git worktrees and AI coding agents.

Create a Git worktree and get an independently runnable development environment: its own dependencies, env files, ports, detached service processes, and logs. Run the main branch and multiple agent worktrees concurrently without repeating project setup.

## Features

- **Worktree discovery and shared state:** Discovers worktrees via `git worktree list --porcelain` with stable worktree IDs and stores shared state in `<git-common-dir>/grovekeeper/` (`state.db` in SQLite WAL mode, `locks/`, and `logs/`). No tracked repository files are modified for state.
- **Dependency preparation:** Supports `auto`, `symlink` (directory junctions on Windows), `cached-install`, and `install` strategies across `npm`, `pnpm`, and `yarn`, with lockfile fingerprinting.
- **Environment management:** Copies configured `.env*` files from a reference worktree, writes a generated override file (default `.env.worktree.local`) excluded via `.git/info/exclude`, and keeps env values out of SQLite, events, and logs.
- **Conflict-free port allocation:** Allocates ports across configurable ranges under inter-process locks and SQLite transactions, with OS bind checks and `EADDRINUSE` recovery.
- **Service orchestration:** Starts detached services in `dependsOn` order, runs `http`, `tcp`, or `stdout` health probes, rotates and tails logs, verifies process ownership before signalling, and cleans up stale worktree state.
- **Zero native addons:** Uses Node's built-in `node:sqlite` (`DatabaseSync`), avoiding `node-gyp` builds and Electron ABI mismatches in the VS Code extension.

## Architecture

`@grovekeeper/core` is a standalone TypeScript package with no VS Code dependency. The CLI (`gk`), MCP server (`gk-mcp`), and VS Code extension (`grovekeeper`) are thin clients that embed the engine and coordinate across processes through repository-scoped shared state in `<git-common-dir>/grovekeeper/`. See [docs/architecture.md](docs/architecture.md) for the full design.

### System & Module Architecture

```mermaid
flowchart TB
  subgraph Clients["Thin Clients (packages/)"]
    CLI["gk CLI (packages/cli/src/program.ts)"]
    MCP["gk-mcp Server (packages/mcp-server/src/tools.ts)"]
    VSC["VS Code Extension (packages/vscode-extension/src/controller.ts)"]
  end

  subgraph Core["@grovekeeper/core (packages/core/src/)"]
    Engine["CoreEngine (engine-impl.ts)"]
    WT["worktree/ (discovery, git)"]
    CFG["configuration/ (Zod schema, auto-discovery)"]
    DEP["dependencies/ (fingerprint, strategy, manager)"]
    ENV["environment/ (copy, generated env)"]
    PRT["ports/ (allocator, bind check)"]
    PRC["processes/ (service-graph, spawn, health, ownership, terminate, logs)"]
    STT["state/ (node:sqlite driver, store, locks)"]
    EVT["events/ & logging/ (EventBus, pino)"]

    Engine --> WT
    Engine --> CFG
    Engine --> DEP
    Engine --> ENV
    Engine --> PRT
    Engine --> PRC
    Engine --> STT
    Engine --> EVT
  end

  subgraph Shared["Repository Shared State ({git-common-dir}/grovekeeper/)"]
    DB["state.db (SQLite WAL)"]
    Locks["locks/ (state.lock, worktree-{id}.lock)"]
    Logs["logs/{worktree-id}/{service}.log"]
    GitEx["{git-common-dir}/info/exclude"]
    Procs["Detached Service Process Trees"]
  end

  CLI -->|"WorktreeEnvironmentEngine"| Engine
  MCP -->|"Allowlist + WorktreeEnvironmentEngine"| Engine
  VSC -->|"WorktreeEnvironmentEngine + EventBus"| Engine

  STT --> DB
  STT --> Locks
  PRC --> Logs
  PRC --> Procs
  ENV --> GitEx
```

### Prepare & Start Flow (`prepareWorktree` / `startServices`)

```mermaid
flowchart TD
  Start["Client calls prepareWorktree / startServices / prepareAndStart"] --> WLock["Acquire worktree-{id}.lock"]
  WLock --> GitDisc["listRegisteredWorktrees via git worktree list --porcelain"]
  GitDisc --> Upsert["Upsert worktrees in state.db & set preparing"]
  Upsert --> LoadCfg["loadWorktreeConfig (.grovekeeper.json or defaults)"]
  LoadCfg --> RefWT["Resolve referenceWorktree (default: primary worktree)"]
  RefWT --> Deps["prepareDependencies: auto selects symlink, cached-install, or install"]
  Deps --> EnvCopy["copyEnvironmentFiles & resolveServiceDefinitions"]
  EnvCopy --> SLock["Acquire state.lock"]
  SLock --> PortAlloc["synchronizePorts + isPortBindable in BEGIN IMMEDIATE tx"]
  PortAlloc --> GenEnv["writeGeneratedEnvFile (.env.worktree.local) & update info/exclude"]
  GenEnv --> PersistReady["Persist services & set preparation_status = ready"]
  PersistReady --> Reconcile["reconcileProcesses (verify PID + startToken + commandSignature)"]
  Reconcile --> Topo["expandWithDependencies (topological dependsOn order)"]
  Topo --> Spawn["spawnDetachedService (shell: false, detached: true, unref)"]
  Spawn --> Probe["waitForHealth (http / tcp / stdout / liveness)"]
  Probe -->|"EADDRINUSE (up to 3 attempts)"| Reassign["Reallocate port under state.lock & retry"]
  Reassign --> Spawn
  Probe -->|"Healthy"| Ready["Service ready (detached process outlives CLI)"]
  Probe -->|"Failed"| Block["Mark failed & block dependents (SERVICE_DEPENDENCY_FAILED)"]
```

### Shared State Schema (`state.db`)

```mermaid
erDiagram
  schema_migrations {
    INTEGER version PK
    TEXT name
    TEXT applied_at
  }

  worktrees {
    TEXT id PK
    TEXT canonical_path UK
    TEXT common_dir
    TEXT branch
    TEXT head_sha
    INTEGER is_main
    INTEGER is_bare
    INTEGER is_detached
    TEXT reference_worktree_id FK
    TEXT preparation_status
    TEXT package_manager
    TEXT dependency_strategy
    TEXT dependency_fingerprint
    TEXT node_modules_kind
    TEXT generated_env_file
    TEXT prepared_at
    TEXT last_error
  }

  services {
    TEXT worktree_id PK,FK
    TEXT name PK
    INTEGER ordinal
    TEXT directory
    TEXT command
    TEXT range_key
    TEXT port_variable
    TEXT depends_on_json
    TEXT health_check_json
    TEXT source
  }

  port_allocations {
    TEXT worktree_id PK,FK
    TEXT service_name PK
    INTEGER port UK
    TEXT range_key
    TEXT allocated_at
  }

  processes {
    TEXT worktree_id PK,FK
    TEXT service_name PK
    INTEGER pid
    INTEGER pgid
    TEXT start_token
    TEXT command_signature
    TEXT command
    TEXT directory
    INTEGER port
    TEXT log_file
    TEXT status
    INTEGER exit_code
  }

  worktrees ||--o{ worktrees : "references"
  worktrees ||--o{ services : "defines (CASCADE)"
  worktrees ||--o{ port_allocations : "reserves (CASCADE)"
  worktrees ||--o{ processes : "owns (CASCADE)"
```

## Packages

| Package | Path | Role | Binary / Artifact |
| --- | --- | --- | --- |
| `@grovekeeper/core` | `packages/core` | Engine, schemas, state, orchestration | ESM + CJS library |
| `@grovekeeper/cli` | `packages/cli` | Command-line interface | `gk` |
| `@grovekeeper/mcp-server` | `packages/mcp-server` | Stdio MCP server | `gk-mcp` |
| `grovekeeper` | `packages/vscode-extension` | VS Code tree view, dashboard, commands | `dist/extension.js` / `.vsix` |

## Prerequisites & Quick Start

- **Node.js** `>=22.18.0` (built-in `node:sqlite`)
- **pnpm** `12.29.0` (via Corepack)
- **Git** `>=2.30` with worktree support

```sh
corepack enable
pnpm install
pnpm build
```

Common workspace scripts (see [docs/development.md](docs/development.md) for details):

| Script | Description |
| --- | --- |
| `pnpm typecheck` | Build Core declarations and run `tsc --noEmit` across all packages |
| `pnpm build` | Build Core, CLI, MCP server, and VS Code extension bundle |
| `pnpm test` | Run the Vitest unit, integration, CLI/MCP e2e, and extension test suites |
| `pnpm test:watch` | Run Vitest in watch mode |
| `pnpm package:vsix` | Package the VS Code extension into a `.vsix` archive |
| `pnpm validate` | Run `typecheck`, `test`, and `package:vsix` |

## CLI (`gk`)

After building, run via `gk` (if linked on `PATH`) or `node packages/cli/dist/index.js`:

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

In `--json` mode, stdout contains exactly one JSON document while diagnostics go to stderr. Exit codes and JSON envelopes are documented in [docs/cli.md](docs/cli.md).

## MCP server (`gk-mcp`)

`gk-mcp` is a stdio Model Context Protocol server exposing eight tools:

- `list_worktrees`
- `prepare_worktree`
- `prepare_and_start_worktree`
- `start_services`
- `stop_services`
- `get_worktree_status`
- `get_worktree_ports`
- `get_service_logs`

`gk-mcp` requires `GROVEKEEPER_ALLOWED_ROOTS` to list one or more absolute directory paths (separated by `:` on Linux/macOS or `;` on Windows). Every repository or worktree path passed to a tool must resolve inside those roots. See [docs/mcp-configuration.md](docs/mcp-configuration.md) for tool schemas and client setup (Claude Code, Cursor, Codex).

## VS Code extension

`grovekeeper` requires VS Code `^1.121.0` and adds:

- **Grovekeeper** activity bar view showing worktrees, preparation state, dependency strategy, services, ports, and status badges.
- **Dashboard panel** with worktree cards, allocated ports, clickable localhost URLs, live log viewer, and lifecycle actions (Prepare, Prepare & Start, Start, Stop, Restart, Clean).
- **12 commands:** Discover Worktrees, Refresh Worktrees, Open Dashboard, Prepare Environment, Prepare & Start, Start All Services, Stop All Services, Restart Services, Show Ports, Open Application, Show Logs, and Clean Stale Environments.

The extension bundles `@grovekeeper/core` into a single CommonJS entry point (`dist/extension.js`) with `vscode` external and no runtime `node_modules`. See [docs/vscode-extension.md](docs/vscode-extension.md).

## Configuration

Zero-config works out of the box for Node.js projects (auto-discovering `dev`, `start`, `serve`, and `storybook` scripts). Add `.grovekeeper.json` at the worktree root to customize services, `dependsOn` graphs, health checks, port ranges, env copy rules, and dependency strategy.

Start from [examples/grovekeeper.json](examples/grovekeeper.json) and see [docs/configuration.md](docs/configuration.md) for the full schema.

## Documentation

- [Architecture](docs/architecture.md)
- [Configuration](docs/configuration.md)
- [CLI Reference](docs/cli.md)
- [MCP Server Configuration](docs/mcp-configuration.md)
- [VS Code Extension](docs/vscode-extension.md)
- [Development Guide](docs/development.md)
