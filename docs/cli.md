# CLI

Status: Phase 3 complete. The CLI is the package `@worktree-manager/cli` with the binary `gk`. It is a thin client: it parses arguments, calls `@worktree-manager/core`, formats output, and maps errors to exit codes. All business logic stays in the Core Engine.

## 1. Build and run

```sh
corepack pnpm install
corepack pnpm build
node packages/cli/dist/index.js --help
```

`pnpm build` builds the workspace packages, including the Core Engine (`packages/core/dist`) and the CLI (`packages/cli/dist`). Install the workspace to get the `gk` binary on `PATH`.

## 2. Commands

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

| Command | Engine call | JSON `data` |
| --- | --- | --- |
| `discover` | `discoverWorktrees` | `Worktree[]` |
| `prepare` | `prepareWorktree` | `PreparationResult` (or bulk entries with `--all`) |
| `start` | `startServices` | `ServiceResult[]` (or bulk entries with `--all`) |
| `prepare-start` | `prepareAndStart` | `PrepareAndStartResult` |
| `stop` | `stopServices` | `{ "stopped": true }` (or bulk entries with `--all`) |
| `restart` | `restartServices` | `ServiceResult[]` |
| `status` | `getStatus` | `WorktreeEnvironmentStatus` (or bulk entries with `--all`) |
| `ports` | `getPorts` | `PortAllocation[]` |
| `logs` | `getServiceLogs` | `{ "service": "<name>", "logs": "<text>" }` |
| `clean` | `cleanStaleWorktrees` | `CleanupResult` |

Options:

| Option | Meaning |
| --- | --- |
| `--path <path>` | Worktree path. Defaults to the current directory. Relative paths resolve from the current directory. `discover` and `clean` use the current directory to find the repository. |
| `--all` | Apply to every registered worktree in the repository, except bare and prunable worktrees. Cannot be combined with `--path`. |
| `--service <name>` | Service name. Repeat the flag to select several services. The engine adds transitive dependencies and stops dependents. |
| `--force` | For `prepare` and `prepare-start`: replace existing dependencies and re-run dependency preparation. |
| `--tail <lines>` | For `logs`: number of trailing lines to print. Positive integer. Default from the engine is 200. |
| `--json` | Print one JSON document on stdout. Can be placed before or after the command name. Diagnostics go to stderr. |

`start`, `prepare-start`, and `restart` start detached services. The CLI process exits while the services keep running. Later CLI calls share state through `<git-common-dir>/worktree-manager/state.db`.

## 3. JSON output contract

`--json` mode writes exactly one JSON document to stdout. Human diagnostics and engine log lines go to stderr.

Success:

```json
{
  "ok": true,
  "command": "status",
  "data": {}
}
```

Command error:

```json
{
  "ok": false,
  "command": "start",
  "error": {
    "code": "WORKTREE_NOT_PREPARED",
    "message": "Worktree is not prepared: /code/app-agent. Run prepareWorktree or prepareAndStart first.",
    "details": { "path": "/code/app-agent", "status": "discovered" }
  }
}
```

`details` is omitted when the error has none. CLI-level error codes are `USAGE_ERROR` (invalid command line) and `UNEXPECTED_ERROR` (not an engine error).

Partial failure (`start`, `restart`, `prepare-start` with failed or blocked services; `clean` with errors):

```json
{
  "ok": false,
  "command": "prepare-start",
  "data": {
    "preparation": {},
    "services": [],
    "ready": false,
    "failedServices": ["bad"],
    "blockedServices": ["worker"],
    "durationMs": 12
  }
}
```

`error` is omitted because the per-service results in `data` hold the errors. The exit code is still non-zero (section 4).

Bulk (`--all`) result: `data` is an array with one entry per worktree in discovery order. Each entry has `path`, `ok`, and either `data` or `error`. The top-level `ok` is `true` only when every entry is `ok`. A failing worktree does not stop the remaining worktrees.

```json
{
  "ok": false,
  "command": "start",
  "data": [
    { "path": "/code/app", "ok": true, "data": [] },
    { "path": "/code/app-agent", "ok": false, "error": { "code": "WORKTREE_NOT_PREPARED", "message": "..." } }
  ]
}
```

Environment values, env file contents, and service `env` values never appear in CLI output.

In human mode, errors go to stderr as `gk: [CODE] message`. Command-line usage errors go to stderr as `gk: message` and stdout is empty.

## 4. Exit codes

| Code | Meaning | Error codes |
| --- | --- | --- |
| `0` | Success | none |
| `1` | Unexpected error | `UNEXPECTED_ERROR` |
| `2` | Command-line usage error | `USAGE_ERROR` |
| `3` | Path, repository, or worktree error | `INVALID_PATH`, `NOT_A_GIT_REPOSITORY`, `GIT_COMMAND_FAILED`, `WORKTREE_NOT_FOUND`, `WORKTREE_NOT_REGISTERED`, `WORKTREE_NOT_PREPARED`, `REFERENCE_WORKTREE_NOT_FOUND` |
| `4` | Configuration error | `CONFIG_INVALID`, `ENV_GENERATED_FILE_TRACKED` |
| `5` | Dependency error | `DEPENDENCY_CONFLICT`, `DEPENDENCY_INSTALL_FAILED`, `PACKAGE_MANAGER_UNSUPPORTED` |
| `6` | Port error | `PORT_RANGE_EXHAUSTED`, `PORT_CONFLICT` |
| `7` | Service error | `SERVICE_NOT_FOUND`, `SERVICE_LIMIT_EXCEEDED`, `SERVICE_START_FAILED`, `SERVICE_DEPENDENCY_FAILED`, `SERVICE_HEALTH_TIMEOUT` |
| `8` | Process error | `PROCESS_OWNERSHIP_MISMATCH`, `PROCESS_STOP_FAILED` |
| `9` | State, lock, or cleanup error | `LOCK_TIMEOUT`, `STATE_ERROR`, `STATE_DRIVER_UNAVAILABLE`, `CLEANUP_FAILED` |
| `130` | Operation aborted (for example SIGINT or SIGTERM) | `OPERATION_ABORTED` |

Rules:

- Exit codes `3` to `9` group engine error codes by area. The numbers are stable; new engine error codes must be added to the mapping in `packages/cli/src/exit-codes.ts` (TypeScript enforces completeness).
- Partial failures use the mapped code of the first failed service (`start`, `restart`, `prepare-start`) or the first cleanup error (`clean`). If no code exists, service failures use `7` and other partial failures use `1`.
- With `--all`, the exit code is the mapped code of the first failed entry. If the entry failed because a service did not become ready, its own exit code applies.
- `130` is the conventional shell code for an interrupted command.

## 5. Examples

```sh
# List worktrees of the repository that contains the current directory
gk discover --json

# Prepare a linked worktree and print the result as JSON
gk prepare --path ../feature-auth --json

# Prepare and start all services, then check status in another process
gk prepare-start --path ../feature-auth
gk status --path ../feature-auth --json

# Start only frontend and its dependencies
gk start --path ../feature-auth --service frontend --json

# Print the last 50 log lines of one service
gk logs --path ../feature-auth --service frontend --tail 50

# Stop everything and remove state of deleted worktrees
gk stop --all
gk clean --json
```
