<p align="center">
  <img src="packages/vscode-extension/media/logo.png" alt="Grovekeeper icon" width="88" />
</p>

# Grovekeeper

A development environment orchestrator for Git worktrees and AI coding agents.

Create a Git worktree and get an independently runnable development environment: its own dependencies, env files, ports, detached service processes, and logs. Run the main branch and multiple agent worktrees concurrently without repeating project setup.

## Table of Contents

- [Prerequisites](#prerequisites)
- [Setup & Installation](#setup--installation)
  - [Option A: Automated setup scripts](#option-a-automated-setup-scripts)
  - [Option B: Manual step-by-step setup](#option-b-manual-step-by-step-setup)
- [Quick Start Walkthrough](#quick-start-walkthrough)
- [CLI (`gk`)](#cli-gk)
- [MCP Server (`gk-mcp`)](#mcp-server-gk-mcp)
- [VS Code Extension](#vs-code-extension)
- [Configuration (`.grovekeeper.json`)](#configuration-grovekeeperjson)
- [Features](#features)
- [Architecture](#architecture)
- [Packages & Development Scripts](#packages--development-scripts)
- [Documentation](#documentation)

## Prerequisites

- **Node.js `>=22.18.0`** (uses built-in `node:sqlite` `DatabaseSync`; Node 24 LTS or newer recommended)
- **Git `>=2.30`** with `git worktree` support
- **pnpm `12.29.0`** (if `pnpm` or `corepack` is not on `PATH`—for example on Node 25+ where Corepack is not bundled—the repo scripts automatically fall back to `npx -y pnpm@12.29.0`)
- **VS Code `^1.121.0`** *(optional, only required for the VS Code extension)*

Run the preflight check before installing to verify your environment:

```sh
node scripts/setup.mjs --check
```

## Setup & Installation

### Option A: Automated setup scripts

The bootstrap scripts run preflight checks (Node version, `node:sqlite`, Git version, `pnpm` availability), install workspace dependencies, and build all packages.

**macOS / Linux:**

```sh
git clone <repo-url> grovekeeper
cd grovekeeper
./scripts/install.sh --link
```

**Windows (PowerShell):**

```powershell
git clone <repo-url> grovekeeper
cd grovekeeper
.\scripts\install.ps1 --link
```

**Or directly via Node (any OS):**

```sh
node scripts/setup.mjs --link
```

Available setup flags:

| Flag | Effect |
| --- | --- |
| `--check` | Run preflight environment checks only (no install or build) |
| `--link` | Link `gk` and `gk-mcp` globally via `pnpm link --global` (requires pnpm's global bin dir on `PATH`) |
| `--vsix` | Package the VS Code extension into `packages/vscode-extension/grovekeeper-0.1.0.vsix` |
| `--install-extension` | Package the `.vsix` and install it into VS Code via `code --install-extension` |

> [!NOTE]
> If `--link` prints that pnpm's global bin directory is not on `PATH`, run `pnpm setup` (or add the printed bin directory to `PATH`) and re-run `node scripts/setup.mjs --link`, or invoke the built entry points directly with `node`.

### Option B: Manual step-by-step setup

1. **Verify prerequisites:**

   ```sh
   node scripts/setup.mjs --check
   ```

2. **Install dependencies and build all packages:**

   ```sh
   node scripts/pnpm.mjs install
   node scripts/pnpm.mjs build
   ```

   *(If `pnpm` is already on your `PATH`, you can run `pnpm install` and `pnpm build` directly.)*

3. **Make `gk` and `gk-mcp` available (choose one):**

   - **Global link (if pnpm global bin is configured):**

     ```sh
     pnpm --dir packages/cli link --global
     pnpm --dir packages/mcp-server link --global
     ```

   - **Direct Node invocation (no global install needed):**

     ```sh
     node /absolute/path/to/grovekeeper/packages/cli/dist/index.js --help
     node /absolute/path/to/grovekeeper/packages/mcp-server/dist/index.js
     ```

4. **Install the VS Code extension (optional):**

   ```sh
   node scripts/pnpm.mjs package:vsix
   code --install-extension packages/vscode-extension/grovekeeper-0.1.0.vsix
   ```

## Quick Start Walkthrough

Run Grovekeeper inside any Git repository that uses worktrees:

1. **Create a linked worktree for a feature or agent:**

   ```sh
   git worktree add ../my-app-feature -b feature/auth
   ```

2. **Optional — add `.grovekeeper.json` at the worktree root:**

   Zero-config works out of the box for Node.js projects (auto-discovering `dev`, `start`, `serve`, and `storybook` scripts). To customize ports, health checks, or service dependencies, copy [examples/grovekeeper.json](examples/grovekeeper.json) to `.grovekeeper.json`.

3. **Discover worktrees and prepare + start services:**

   ```sh
   gk discover
   gk prepare-start --path ../my-app-feature
   ```

4. **Inspect status, ports, and logs:**

   ```sh
   gk status --path ../my-app-feature
   gk ports --path ../my-app-feature
   gk logs --path ../my-app-feature --service frontend --tail 50
   ```

5. **Stop services and clean up deleted worktrees:**

   ```sh
   gk stop --all
   git worktree remove ../my-app-feature
   gk clean
   ```

## CLI (`gk`)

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

In `--json` mode, stdout emits exactly one JSON document while diagnostics go to stderr. See [docs/cli.md](docs/cli.md) for exit codes and JSON output envelopes.

## MCP Server (`gk-mcp`)

`gk-mcp` is a stdio Model Context Protocol server exposing eight tools:

- `list_worktrees`
- `prepare_worktree`
- `prepare_and_start_worktree`
- `start_services`
- `stop_services`
- `get_worktree_status`
- `get_worktree_ports`
- `get_service_logs`

`gk-mcp` refuses to start unless `GROVEKEEPER_ALLOWED_ROOTS` lists one or more absolute directory paths (separated by `:` on Linux/macOS or `;` on Windows). Every repository or worktree path passed to a tool must resolve inside those roots.

Example `.mcp.json` (Claude Code) or `.cursor/mcp.json` (Cursor) when `gk-mcp` is on `PATH`:

```json
{
  "mcpServers": {
    "grovekeeper": {
      "command": "gk-mcp",
      "args": [],
      "env": {
        "GROVEKEEPER_ALLOWED_ROOTS": "/absolute/path/to/repos"
      }
    }
  }
}
```

Or without a global link (use forward slashes in JSON paths on Windows):

```json
{
  "mcpServers": {
    "grovekeeper": {
      "command": "node",
      "args": ["/absolute/path/to/grovekeeper/packages/mcp-server/dist/index.js"],
      "env": {
        "GROVEKEEPER_ALLOWED_ROOTS": "/absolute/path/to/repos"
      }
    }
  }
}
```

See [docs/mcp-configuration.md](docs/mcp-configuration.md) for Codex TOML config, tool schemas, and error formats.

## VS Code Extension

The `grovekeeper` extension requires **VS Code `^1.121.0`** (Electron 37.2.3+ / Node 24+ for built-in `node:sqlite`) and shares state seamlessly with `gk` and `gk-mcp` via `<git-common-dir>/grovekeeper/state.db`.

### Install the extension

- **One command from the repo root:**

  ```sh
  # macOS / Linux
  ./scripts/install.sh --install-extension

  # Windows (PowerShell)
  .\scripts\install.ps1 --install-extension

  # Or via npm script
  npm run install:vsix
  ```

- **Or package and install manually:**

  ```sh
  npm run package:vsix
  code --install-extension packages/vscode-extension/grovekeeper-0.1.0.vsix --force
  ```

  Alternatively, in VS Code open **Extensions** (`Ctrl+Shift+X` / `Cmd+Shift+X`) → `...` → **Install from VSIX...** and choose `packages/vscode-extension/grovekeeper-0.1.0.vsix`.

### Features & usage

Open any Git repository folder in VS Code and click **Grovekeeper** in the Activity Bar:

- **Worktrees sidebar view:** Shows worktrees, preparation state, dependency strategy, services, allocated ports, and status badges.
- **Dashboard panel:** Run **Grovekeeper: Open Dashboard** for worktree cards, allocated ports, clickable localhost URLs, live log streaming, and lifecycle actions (`Prepare`, `Prepare & Start`, `Start`, `Stop`, `Restart`, `Clean`).
- **12 commands:** Discover Worktrees, Refresh Worktrees, Open Dashboard, Prepare Environment, Prepare & Start, Start All Services, Stop All Services, Restart Services, Show Ports, Open Application, Show Logs, and Clean Stale Environments.

The extension bundles `@grovekeeper/core` into a single CommonJS entry point (`dist/extension.js`) with `vscode` external and no runtime `node_modules`. See [packages/vscode-extension/README.md](packages/vscode-extension/README.md) and [docs/vscode-extension.md](docs/vscode-extension.md).

## Configuration (`.grovekeeper.json`)

Add `.grovekeeper.json` at a worktree root (commit it to share across worktrees), or omit it for zero-config Node.js auto-discovery:

```json
{
  "referenceWorktree": "../main",
  "dependencyStrategy": "auto",
  "ports": {
    "strategy": "incremental",
    "ranges": {
      "frontend": [4200, 4299],
      "backend": [3000, 3099]
    }
  },
  "services": [
    {
      "name": "frontend",
      "directory": "frontend",
      "command": "npm run start -- --port ${PORT}",
      "portVariable": "PORT",
      "dependsOn": ["backend"],
      "healthCheck": { "type": "http", "path": "/", "timeoutMs": 30000 }
    },
    {
      "name": "backend",
      "directory": "backend",
      "command": "npm run dev",
      "portVariable": "PORT",
      "healthCheck": { "type": "http", "path": "/health", "timeoutMs": 20000 }
    }
  ]
}
```

Start from [examples/grovekeeper.json](examples/grovekeeper.json) and see [docs/configuration.md](docs/configuration.md) for the full Zod-validated schema.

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

## Packages & Development Scripts

| Package | Path | Role | Binary / Artifact |
| --- | --- | --- | --- |
| `@grovekeeper/core` | `packages/core` | Engine, schemas, state, orchestration | ESM + CJS library |
| `@grovekeeper/cli` | `packages/cli` | Command-line interface | `gk` |
| `@grovekeeper/mcp-server` | `packages/mcp-server` | Stdio MCP server | `gk-mcp` |
| `grovekeeper` | `packages/vscode-extension` | VS Code tree view, dashboard, commands | `dist/extension.js` / `.vsix` |

Workspace scripts in [package.json](package.json) (see [docs/development.md](docs/development.md) for test layout and conventions):

| Script | Description |
| --- | --- |
| `npm run preflight` | Verify Node.js (`>=22.18.0`), `node:sqlite`, Git (`>=2.30`), and `pnpm` availability |
| `npm run setup` | Run preflight checks, install dependencies, and build all packages |
| `npm run link:bins` | Run setup and link `gk` / `gk-mcp` globally via `pnpm link --global` |
| `npm run install:vsix` | Run setup, package `.vsix`, and install it via `code --install-extension` |
| `npm run typecheck` | Build Core declarations and run `tsc --noEmit` across all packages |
| `npm run build` | Build Core, CLI, MCP server, and VS Code extension bundle |
| `npm test` | Run the Vitest unit, integration, CLI/MCP e2e, and extension test suites |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run package:vsix` | Package the VS Code extension into a `.vsix` archive |
| `npm run validate` | Run `typecheck`, `test`, and `package:vsix` |

## Documentation

- [Architecture](docs/architecture.md)
- [Configuration](docs/configuration.md)
- [CLI Reference](docs/cli.md)
- [MCP Server Configuration](docs/mcp-configuration.md)
- [VS Code Extension](docs/vscode-extension.md)
- [Development Guide](docs/development.md)
