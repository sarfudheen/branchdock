# Architecture

Status: Phase 6 complete (Core Engine, thin CLI with stable exit codes and JSON output, thin stdio MCP server with an allowlist, thin VS Code extension with tree view and dashboard, VSIX packaging, and multi-agent validation).

## 1. Design rules

1. **One engine.** `@worktree-manager/core` owns all orchestration, state, and business logic.
2. **Thin clients.** The CLI, MCP server, and VS Code extension only parse input, call the engine, and format output.
3. **No VS Code dependency in core.** Core runs on plain Node.js and never imports `vscode`.
4. **Repository-scoped shared state.** State and logs live in `<git-common-dir>/worktree-manager/`. No tracked file is modified for state.
5. **Idempotent and safe under concurrency.** Every operation can run again, can be cancelled with an `AbortSignal`, and can run at the same time from several processes.
6. **Secret-safe by construction.** Env values, service `env` values, and secrets never go into SQLite, event payloads, or engine logs.
7. **No daemon.** Phase 1–7 uses embedded mode. The engine can be embedded in each client and coordinates through SQLite, lock files, and log files.

## 2. System view

```text
  AI coding agents (Claude Code, Cursor, Codex, Copilot)
                    │
          ┌─────────┴─────────┐
          ▼                   ▼
      [ CLI ]           [ MCP server ]
          │                   │
          └─────────┬─────────┘
                    ▼
┌─────────────────────────────────────────────────────────┐
│              @worktree-manager/core                     │
│                                                         │
│  Worktree     Configuration   Events       Logging     │
│  Dependencies Environment     Ports        Processes   │
│  State (SQLite + locks)                                 │
└───────────────────────────┬─────────────────────────────┘
                            ▼
        <git-common-dir>/worktree-manager/
          ├── state.db        (SQLite, WAL)
          ├── locks/          (proper-lockfile lock directories)
          └── logs/<worktree-id>/<service>.log
                            ▲
                            │ embedded engine instance
┌───────────────────────────┴─────────────────────────────┐
│        VS Code extension (tree view, webview, commands) │
└─────────────────────────────────────────────────────────┘
```

Canonical state directory name is `worktree-manager`. (The diagram in the project brief shows `worktree-mgr` in one place; this document and all code use `worktree-manager`.)

## 3. Core Engine modules

| Module | Responsibility | Public types |
| --- | --- | --- |
| `worktree/` | Parse `git worktree list --porcelain`, resolve the common Git dir, derive stable worktree IDs, select the reference worktree, reconcile state, clean stale entries | `Worktree`, `PreparationResult`, `PrepareAndStartResult`, `WorktreeEnvironmentStatus`, `CleanupResult` |
| `configuration/` | Load and validate `.worktree-manager.json` with Zod, apply defaults, enforce safe paths, resolve service definitions and auto-discovery | `WorktreeManagerConfig`, `worktreeManagerConfigSchema` |
| `dependencies/` | Detect the package manager, compute dependency fingerprints, choose a strategy, link dependencies, run installs | `DependencyDecision`, `DependencyFingerprint`, `DependencyPreparationResult` |
| `environment/` | Copy env files from the reference worktree, generate the local override file, update `.git/info/exclude` | `EnvironmentPreparationResult` |
| `ports/` | Allocate unique ports under a lock and SQLite transaction, verify socket availability, recover from bind conflicts | `PortAllocation`, `PortReassignment` |
| `processes/` | Spawn detached services, redirect logs, run health probes, persist ownership, stop process trees, enforce service limits | `ManagedProcessRecord`, `ServiceRuntimeStatus`, `LogOptions` |
| `state/` | SQLite driver port, schema, migrations, repository operations, inter-process locks | `SqliteDriver`, `STATE_MIGRATIONS`, table row types |
| `events/` | Typed in-process event bus | `EngineEventMap`, `EngineEventBus` |
| `logging/` | Structured logger (pino) writing to stderr or a file, never stdout | `Logger`, `LogLevel` |

The public contract is `WorktreeEnvironmentEngine` in `packages/core/src/engine.ts`, re-exported from `packages/core/src/index.ts`.

### 3.1 Internal boundaries (for a future daemon)

The engine is composed from small internal services: `GitAdapter`, `StateStore`, `LockManager`, `ConfigLoader`, `DependencyManager`, `EnvironmentManager`, `PortManager`, `ProcessManager`, `EventBus`, `Logger`. Clients only see `WorktreeEnvironmentEngine`. A later daemon can host the same services behind IPC without changing the engine contract or any client.

## 4. Worktree discovery and identity

- Source of truth: `git worktree list --porcelain`. The parser handles `worktree <path>`, `HEAD <sha>`, `branch <ref>`, `bare`, `detached`, `locked [reason]`, and `prunable [reason]`. Unknown attributes are ignored so newer Git versions do not break parsing.
- Shared Git dir: `git rev-parse --path-format=absolute --git-common-dir`, resolved against the starting directory as a fallback for older Git versions.
- The first porcelain entry is the primary (main) worktree. `referenceWorktree` defaults to it.
- Worktree ID: `wt_` + first 16 hex characters of SHA-256 over the canonical absolute worktree path. The ID is stable across processes and restarts for the same path.
- Discovery is independent of how the worktree was created. No VS Code workspace event is used.
- Discovery runs on every engine call: it compares current `git worktree list --porcelain` output with `state.db`. Added worktrees are upserted; rows that Git no longer lists (including `git worktree prune` and deleted directories) are marked stale and removed by `cleanStaleWorktrees`.
- `referenceWorktree` resolution: an explicit `referenceWorktreePath` option wins, then `.worktree-manager.json` `referenceWorktree`. A relative config value resolves from the primary worktree root. The result must be a worktree that Git currently lists; otherwise the engine throws `REFERENCE_WORKTREE_NOT_FOUND`.

## 5. Shared state, locking, and SQLite bundling

### 5.1 Layout

```text
<git-common-dir>/worktree-manager/
  state.db                     SQLite database
  state.db-wal, state.db-shm   WAL files (created by SQLite)
  locks/
    state.lock                 lock directory used by proper-lockfile
    worktree-<id>.lock         per-worktree preparation/start lock
  logs/
    <worktree-id>/
      <service>.log            stdout + stderr of the current and last run
      <service>.log.1          one rotated generation
```

The directory is created with owner-only permissions where the OS supports it (`0700`; log files `0600`).

### 5.2 SQLite bundling decision

**Decision: use `node:sqlite` (`DatabaseSync`) as the only state driver.**

Why this fits the packaging constraint:

- It is built into Node.js. There is no C++ addon, no `node-gyp` build, and no Electron ABI mismatch. A `.vsix` only ships JavaScript.
- The module is available without a flag from Node.js 22.13 and 23.4. The project requires Node.js `>=22.18.0` (Node 24 LTS is recommended).
- VS Code 1.121 and newer ship Electron 37+ with Node 24. Electron 37.2.3 fixed `require('node:sqlite')`; the extension sets `engines.vscode` to `^1.121.0`, so the extension host and the CLI use the same driver and the same file format.
- Runtime check: when the state store opens, it loads `node:sqlite` inside a guarded dynamic import. If the module is missing, the engine throws `WorktreeManagerError` with code `STATE_DRIVER_UNAVAILABLE` and a message that names the minimum runtime versions.
- SQLite writes use `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`, `PRAGMA synchronous = NORMAL`, and `PRAGMA foreign_keys = ON`.
- `SqliteDriver` in `packages/core/src/state/driver.ts` keeps SQLite behind a small synchronous port (prepared statements, `exec`, `transaction`); `packages/core/src/state/sqlite.ts` implements it with `node:sqlite`. The storage layer stays replaceable.

**Why `sql.js` is not used as a fallback:** `sql.js` keeps the database in memory and writes a new file on commit. It cannot read WAL frames. If one process used `node:sqlite` in WAL mode while another process used `sql.js` on the same repository, writes could be lost or the file could be replaced while WAL frames are pending. A two-driver repository is not safe. If support for older runtimes becomes necessary, a `sql.js` adapter must be selected repository-wide through a driver marker file, must use a non-WAL journal mode, and must keep the state lock for every read and write. That is a separate design change, not a silent fallback.

### 5.3 Concurrency model

- SQLite WAL lets readers continue while one writer works. `busy_timeout = 5000` handles short write contention.
- Multi-step critical sections also hold a `proper-lockfile` lock in `locks/`:
  - `state.lock`: migrations, port allocation (read free ports → bind check → insert reservation), worktree state transitions, cleanup.
  - `worktree-<id>.lock`: prepare, prepare-and-start, and cleanup of the same worktree. A second caller waits, then observes the finished state and returns an idempotent result.
- Lock options are configurable through `EngineOptions.lock` (stale threshold default 30 s, retries default 100, retry delay 50–1000 ms). A lock wait that times out throws `LOCK_TIMEOUT`.
- Port allocation runs inside a `BEGIN IMMEDIATE` SQLite transaction under `state.lock`. Socket checks (`net.createServer().listen` on the loopback interface) happen inside the lock. This prevents two agents in the same repository from choosing the same port.
- Different repositories have separate state databases. They cannot see each other's reservations. The OS bind check and the EADDRINUSE recovery path cover that case.
- Stale `preparing` rows: if a process dies during preparation, the next prepare or status call resets the row to `discovered` (or `error` when a `last_error` exists) before it continues.

### 5.4 Schema and migrations

The schema is in `packages/core/src/state/schema.ts`.

| Table | Key | Purpose |
| --- | --- | --- |
| `schema_migrations` | `version` | Applied migration versions |
| `worktrees` | `id`, unique `canonical_path` | Worktree identity, branch/HEAD, preparation status, dependency strategy + rationale + fingerprint, generated env file path, last error |
| `services` | `(worktree_id, name)` | Resolved service definitions: directory, command, range key, port variable, `dependsOn` JSON, health check JSON, source, config order. **No `env` values.** |
| `port_allocations` | `(worktree_id, service_name)`, unique `port` | Reserved ports. Deleted by cascade when the worktree row is deleted. |
| `processes` | `(worktree_id, service_name)` | Current managed process: PID, PGID, start token, command signature, command, directory, port, log path, status, exit code, timestamps |

Migration plan:

1. On open, create `schema_migrations` if it does not exist and read the highest applied version.
2. Apply each migration in `STATE_MIGRATIONS` with a higher version, one transaction per migration, then insert its version row.
3. Never edit an applied migration. Add a new entry with `version + 1`.
4. `STATE_SCHEMA_VERSION` is 1.
5. `STRICT` tables and `CHECK` constraints catch invalid status values and enforce unique ports at the database level.

## 6. Prepare and Prepare & Start workflow

`prepareWorktree(worktreePath, options)` steps:

1. **Resolve** the path (canonical `realpath`), verify it is a registered worktree, and read its Git metadata.
2. **Load config** from `<worktree>/.worktree-manager.json` and validate it with Zod. Missing file means defaults (`configSource: 'defaults'`). Keep the existing file text for error messages; never echo values.
3. **Mark** the worktree `preparing` in `state.db` under the per-worktree lock.
4. **Dependencies** (section 7).
5. **Environment files** (section 8). Copy eligible files from the reference worktree.
6. **Resolve services**: explicit `services` list, or auto-discovery when it is empty (section 9.4).
7. **Ports**: keep existing reservations for the same service; allocate new ones for new services (section 10).
8. **Write** the generated env override file with ports and metadata (section 8.3).
9. **Persist** service definitions, dependency decision, and `preparation_status = 'ready'` with `prepared_at`. Emit events.

`prepareAndStart` runs the same prepare step (an already ready worktree is a no-op unless `force` is set), then calls the service start logic. A preparation error aborts the call. During start, a failing service never hides healthy services: results include every requested service with `ready`, `already-running`, `failed`, or `blocked`. Dependents of a failed service are `blocked` with error code `SERVICE_DEPENDENCY_FAILED`. Calling `startServices` for a worktree that has not been prepared throws `WORKTREE_NOT_PREPARED`.

Idempotency rules:

- A ready worktree with the same config, unchanged dependency fingerprint, existing allocations, and existing env files returns `status: 'already-prepared'` and makes no destructive change.
- `force` allows replacement of dependencies. It does not overwrite env files; only `environment.overwrite: true` does that.
- Starting a service that is already running and healthy returns `already-running` and does not spawn a second process.

Cancellation:

- `AbortSignal` is checked between phases and while waiting for locks and health probes.
- On abort during prepare, the engine stops install subprocesses it started, releases locks, keeps completed artifacts, and records a non-ready status. It throws `OPERATION_ABORTED`.
- On abort during start, the engine stops only services started by that call that are not yet ready. Services that were already running before the call keep running.
- Detached services that are already ready are not owned by the caller and keep running when a CLI command exits. That is the continuity requirement.

## 7. Dependency management

### 7.1 Package manager detection

1. `packageManager` in the root `package.json` (for example `pnpm@12.29.0`).
2. Lockfile: `pnpm-lock.yaml` → `yarn.lock` → `package-lock.json`.
3. Fallback: `npm`.
4. An explicit `packageManager` value in `.worktree-manager.json` wins over detection. If the lockfile contradicts it, the engine records a warning.

Yarn classic (1.x) and Yarn Berry (2+) get different install flags. Berry is detected from `.yarnrc.yml`, `.yarn/releases`, or a `yarn@2+` `packageManager` field.

### 7.2 Dependency fingerprint

A SHA-256 fingerprint covers everything that can change the installed tree:

- package manager name and lockfile hash;
- contents of root and workspace `package.json` files;
- workspace config (`pnpm-workspace.yaml`, `workspaces` in `package.json`);
- package manager config (`.npmrc`, `.yarnrc.yml`);
- Node.js major version, `process.platform`, and `process.arch`.

The state stores the combined fingerprint together with the decision and rationale in `worktrees`.

### 7.3 Strategy selection (`auto`)

`auto` evaluates the reference worktree and the target worktree, then picks one strategy:

| Condition | Selected strategy |
| --- | --- |
| No lockfile in the repository | `install` |
| Target worktree is its own reference worktree (the primary worktree) | `cached-install` |
| Reference has no `node_modules` directory | `cached-install` (or `install` when there is no lockfile) |
| Fingerprints differ (lockfile, manifests, package manager, Node major, platform, or arch) | `cached-install` |
| Native addons detected | `cached-install` |
| Reference fingerprint not verified in `state.db` | `cached-install` |
| All checks pass: parity, same platform, verified reference, no native addons | `symlink` |

The rationale string records the deciding condition, for example: `symlink: lockfile and manifest fingerprints match the verified reference worktree; no native addons detected`.

Native addon detection is a conservative heuristic: `binding.gyp` files, `.node` binaries in the reference `node_modules` (bounded scan), or dependencies on native tooling such as `node-gyp`, `node-pre-gyp`, `@mapbox/node-pre-gyp`, `prebuild-install`, `node-addon-api`, or `nan` in manifests. A false positive only makes `auto` choose `cached-install`, which is safe.

Explicit strategies:

- `symlink`: requires matching fingerprints, an existing reference `node_modules`, and a different reference worktree. Without a verified reference it still links but records a warning. If parity fails, or the target is its own reference, it throws `DEPENDENCY_CONFLICT` instead of linking mismatched dependencies.
- `cached-install`: runs the package manager with offline/cache-preferring flags.
- `install`: runs a clean standard install. If a target lockfile is present, frozen/CI mode is used.

### 7.4 Commands and target rules

| Manager | `cached-install` | `install` |
| --- | --- | --- |
| pnpm | `pnpm install --prefer-offline --frozen-lockfile` | `pnpm install --frozen-lockfile` (or `pnpm install` without a lockfile) |
| npm | `npm ci --prefer-offline --no-audit --no-fund` (or `npm install --prefer-offline --no-audit --no-fund` without a lockfile) | `npm ci --no-audit --no-fund` (or `npm install --no-audit --no-fund`) |
| yarn classic | `yarn install --prefer-offline --frozen-lockfile` | `yarn install --frozen-lockfile` |
| yarn berry | `yarn install --immutable` with the global cache | `yarn install --immutable` |

Rules:

- All commands run only in the target worktree. The engine never runs an install in the reference worktree and never changes the reference `node_modules`.
- Linking creates a directory symlink (`fs.symlink(target, path, 'dir')` on POSIX) or a directory junction (`fs.symlink(target, path, 'junction')` on Windows, no administrator rights needed). Both use an absolute target. The target `node_modules` itself is removed with `lstat` + unlink/rmdir; the link target is never touched.
- Removing a link uses `lstat` first and unlinks the link itself. Recursive deletion must never follow a symlink into the reference worktree.
- If target `node_modules` exists and is not `force`:
  - matching recorded fingerprint and intact link/install → `already-satisfied`;
  - otherwise → `DEPENDENCY_CONFLICT`, and nothing is changed.
- With `force`, the target `node_modules` is unlinked or removed first, then the chosen strategy runs.
- Install subprocesses run without a shell, use the target worktree as `cwd`, stream output to the engine logger at debug level (never stdout), and honor `AbortSignal`.

## 8. Environment files

### 8.1 Copy rules

- Patterns come from `environment.copy` (defaults: `.env`, `.env.local`, `.env.development`, `.env.development.local`).
- Exact names are read from the reference worktree directly. Glob patterns use Node's `path.matchesGlob` against a bounded walk of the reference worktree that skips `.git` and `node_modules`.
- `environment.exclude` wins over `copy` (defaults: `.env.production`, `.env.*.production`).
- Missing files and non-regular files (directories, devices, symlinks) are skipped and listed with a reason.
- Existing target files are kept unless `environment.overwrite` is `true`. Skipped existing files are listed with reason `exists`.
- Copy preserves file mode where the OS supports it. The engine never modifies the reference env files.
- The generated override file is never copied from the reference worktree.

### 8.2 Generated override file

- Path: `environment.generatedEnvFile` (default `.env.worktree.local`), relative to the worktree root.
- Written atomically (temporary file in the same directory, then rename) with owner-only mode `0600` on POSIX.
- Added to `<git-common-dir>/info/exclude` (idempotently). Tracked `.gitignore` files are never edited.
- If Git already tracks the generated file in the worktree, preparation fails with `ENV_GENERATED_FILE_TRACKED` instead of modifying a tracked file.

Variables written (names only are reported in results and events):

| Variable | Value |
| --- | --- |
| `WORKTREE_MANAGER_WORKTREE_ID` | Worktree ID |
| `WORKTREE_MANAGER_WORKTREE_PATH` | Canonical worktree path |
| `WORKTREE_MANAGER_BRANCH` | Branch name, or empty when detached |
| `WORKTREE_MANAGER_GENERATED_AT` | ISO-8601 timestamp |
| `WORKTREE_MANAGER_<SERVICE>_PORT` | Allocated port for each service (`<SERVICE>` is the service name in upper snake case) |
| `<portVariable>` | Allocated port, **only when that variable name is unique among the worktree's services** |

Why the last rule exists: two services commonly both use `PORT`. One file cannot hold `PORT=4200` and `PORT=3000`. Each service process always receives its own `portVariable` in its process environment. The shared file gets the unambiguous `<portVariable>` value only when no other service uses that name; the namespaced `WORKTREE_MANAGER_<SERVICE>_PORT` values are always present.

Values are always double-quoted and escaped for dotenv parsers. The timestamp is kept when all other content is unchanged, so repeated prepares do not rewrite the file. Control characters that could inject new lines are rejected.

### 8.3 Service command interpolation

- Commands are tokenized like a shell word list (quotes and backslash escapes) and executed **without a shell**. Pipes, redirection, command substitution, and glob expansion are not available; use a package script for complex commands.
- `${NAME}` is replaced in every token after splitting. Supported names: the service's `portVariable` (for example `${PORT}`, `${VITE_PORT}`), `WORKTREE_PATH`, `WORKTREE_ID`, `WORKTREE_BRANCH`, `SERVICE_NAME`, and `PORT` as an alias of the service's allocated port. An unknown placeholder fails preparation with `CONFIG_INVALID`.
- Values are validated (port is an integer; no control characters) and inserted as a single argv token. They are never passed through a shell parser.
- Service `env` values are literal and are not interpolated.
- On Windows, `cross-spawn` resolves `.cmd` shims such as `npm.cmd` and escapes arguments, so `shell: true` is not needed.

## 9. Port allocation and process management

### 9.1 Allocation

- Range key resolution for a service: `service.portRange` if set, else the service name if it exists in `ports.ranges`, else `default`.
- Strategy `incremental`: scan the inclusive range from start to end and pick the lowest port that is not reserved in `port_allocations` and passes the socket bind check.
- Bind check: create a TCP server with exclusive use on `127.0.0.1:<port>`, then close it.
- Allocation and reservation happen under `state.lock` in a `BEGIN IMMEDIATE` transaction. Existing reservations for a service are kept on re-prepare. A service definition change to a different range releases the old reservation and allocates a new port. Reservations for services that no longer exist are released on re-prepare.
- Exhausted range: `PORT_RANGE_EXHAUSTED` with the range key and bounds in the error details.
- Port reuse across worktrees is intentional: each worktree gets a unique port, for example frontend 4200/4201/4202 and backend 3000/3001/3002.

### 9.2 Bind conflict recovery

An external process can claim a port after allocation. Recovery covers this:

1. While a service is starting, the engine watches the child process exit, new log output, and the readiness probe.
2. If the process exits early or the log contains `EADDRINUSE` / `address already in use`, the engine treats it as a port conflict for that service.
3. Under `state.lock`, it releases the old port and allocates a new port from the same range (skipping the conflicting port).
4. It updates `port_allocations`, regenerates the generated env file, updates in-memory argv/env, and starts the service again.
5. Up to 3 attempts per start call. Each attempt emits `port:reassigned`. A third failure returns `failed` with `PORT_CONFLICT`.

A service that stays alive but fails its health check does not trigger port reassignment unless log output shows a bind error. It is reported as `SERVICE_HEALTH_TIMEOUT` with a hint to check the log.

### 9.3 Detached processes and log streaming

Spawn parameters:

- Executable and arguments: from the tokenizer and interpolation in section 8.3. `shell: false`, `detached: true`, `windowsHide: true`.
- `stdio`: `['ignore', fdOut, fdErr]`. `fdOut` and `fdErr` are file descriptors opened in append mode on `logs/<worktree-id>/<service>.log`.
- The child is `unref()`ed. The CLI can exit immediately and the service keeps running. VS Code and MCP later read the PID and log file from shared state.
- The process group is new (`detached: true` calls `setsid` on POSIX), so group termination with `-pid` reaches all descendants.
- Environment: parent environment + service `env` + `<portVariable>=<port>` + `WORKTREE_MANAGER_*` metadata variables. The generated env file is not merged automatically; applications load it with their own dotenv handling.

Log streaming model:

- The OS writes child output directly to the log file, so log capture does not depend on the engine process staying alive.
- Before each spawn, if the current log is at least 10 MiB, it is renamed to `<service>.log.1` (replacing the older rotated file). One rotated generation is kept.
- `getServiceLogs` reads at most `maxBytes` (default 256 KiB) from the end of the file, then returns the last `tail` lines (default 200). It never reads an unbounded file into memory.
- The `stdout` health check reads bytes appended to the log file after the spawn offset, splits them into lines, and matches the configured regular expression. Output is not piped through the engine.
- Clients that want a live view watch the log file path reported in `ServiceStatus` or subscribe to engine events in the same process. Cross-process log streaming is file-based, not event-based.

Managed process record: `pid`, `pgid`, `startToken`, `commandSignature` (SHA-256 of resolved argv and cwd), `command`, `directory`, `port`, `logFile`, `status`, `exitCode`, timestamps. This record is written before readiness is awaited and updated on exit.

### 9.4 Service discovery and ordering

- When `services` is non-empty, those definitions are used. Names, `dependsOn` references, self-dependencies, and cycles are validated by Zod.
- When `services` is empty, scripts named `dev`, `start`, `serve`, or `storybook` are discovered from the root `package.json` and workspace `package.json` files. The command is `<detected package manager> run <script>`. Root service names are the script names; workspace services use `<workspace-dir>-<script>`, disambiguated with the sanitized package name on collision. Health checks are omitted (process liveness only) unless configured.
- Start order is topological by `dependsOn`. Independent services may start concurrently. Services that depend on a failed service are marked `blocked` with error code `SERVICE_DEPENDENCY_FAILED` and never started.
- `maxConcurrentServices` limits the number of running services in one worktree environment. Running services count toward the limit. Exceeding it throws `SERVICE_LIMIT_EXCEEDED`; selecting a subset with `--service`/`serviceNames` is allowed.
- `serviceNames` selection always adds transitive dependencies. Unknown names throw `SERVICE_NOT_FOUND`.
- Stop order is the reverse of start order. Stopping a named service also stops its running dependents first, so no service is left pointing at a stopped dependency.

### 9.5 Health checks

| Type | Probe | Pass condition |
| --- | --- | --- |
| `http` | `GET http://127.0.0.1:<port><path>` | Any 2xx or 3xx response before `timeoutMs` |
| `tcp` | TCP connect to `127.0.0.1:<port>` | Connection succeeds before `timeoutMs` |
| `stdout` | New log output after spawn | A line or chunk matches `pattern` before `timeoutMs` |
| omitted | Process liveness | Child is still alive one probe interval after spawn |

A failed probe terminates the process tree started by that call (unless it was already running before the call) and returns `failed` with `SERVICE_HEALTH_TIMEOUT`. If the process exits first, the result is `failed` with `SERVICE_START_FAILED` and the exit code. Port variables are injected as environment variables and also available for command interpolation.

### 9.6 Process ownership, reconciliation, and termination

Before the engine signals any PID, it verifies ownership:

1. The PID is alive (`process.kill(pid, 0)`).
2. The current OS start token equals the recorded `startToken`.
3. For extra safety on stop, the command line matches `commandSignature` where the OS exposes it.

Start tokens by platform:

| Platform | Token source |
| --- | --- |
| Linux / WSL2 | `/proc/sys/kernel/random/boot_id` + field 22 (starttime) of `/proc/<pid>/stat` |
| macOS | `ps -o lstart= -p <pid>` |
| Windows | PowerShell `Get-CimInstance Win32_Process` creation date (UTC) |

If the start token differs, the PID was reused by an unrelated process. The engine never signals it. It clears the stale record and reports `PROCESS_OWNERSHIP_MISMATCH` for explicit stop calls; status queries mark the service stopped/unknown and set `stalePidReconciled`.

Termination:

- POSIX: send `SIGTERM` to the process group (`process.kill(-pgid, 'SIGTERM')`), wait up to 5 s, then send `SIGKILL` to the group if members remain.
- Windows: `taskkill /PID <pid> /T` first (graceful close), wait up to 5 s, then `taskkill /PID <pid> /T /F` if the process remains. Windows has no POSIX signals, so the second step is the reliable path.
- Exit detection is reconciliation-based: a detached service is not watched after it becomes ready. `getStatus`, `startServices`, `stopServices`, and cleanup check ownership of recorded PIDs. A dead PID is marked `failed` (or `stopped` if it was stopping); a reused PID is never signalled and its stale record is cleared with `PROCESS_OWNERSHIP_MISMATCH`.
- Events: `service:exited` is emitted by the engine instance that performs the reconciliation, in its own process. Other clients see the updated state on their next call.

Stale worktree cleanup (`cleanStaleWorktrees`):

1. Discover current worktrees and compare with `state.db`.
2. For each DB worktree that Git no longer lists, mark it stale, stop all managed services (verify ownership first), release its ports, delete its rows (ports, services, and processes cascade), and remove its log directory. A row that Git still lists but whose directory is missing is also marked stale and cleaned.
3. On Windows, services are always stopped before cleanup so open file handles do not block directory cleanup. Log directory removal retries on `EBUSY`/`EPERM` and reports failures in `errors` without losing the rest of the result.
4. If a recorded PID fails ownership checks, it is never signalled: the record is cleared and `PROCESS_OWNERSHIP_MISMATCH` is reported in `errors`. Unregistered worktrees that never had state are ignored. The engine never deletes a worktree directory.

## 10. Cross-platform matrix

| Concern | Linux / macOS / WSL2 | Windows |
| --- | --- | --- |
| Dependency link | `fs.symlink(..., 'dir')` | `fs.symlink(..., 'junction')` (no admin rights) |
| Link removal | `unlink` on link | `unlink`/`rmdir` on junction, never recursive delete |
| Detached process | `detached: true` (setsid), `unref()` | `detached: true`, `windowsHide: true` |
| Tree stop | `process.kill(-pgid, SIGTERM)` → `SIGKILL` | `taskkill /PID /T` → `taskkill /PID /T /F` |
| Start token | `/proc` or `ps` | PowerShell CIM creation date |
| Path checks | `realpath`, relative containment | `realpath`, case-insensitive containment, drive and UNC rejection |
| Git common dir | `git rev-parse` | `git rev-parse` (Git for Windows) |
| Command shims | direct exec | `cross-spawn` resolves `.cmd` shims and escapes arguments |

## 11. Security

- **Path safety:** all worktree and repo inputs are canonicalized and verified against `git worktree list`. Service directories must resolve inside the worktree root. Config paths reject absolute paths, drive prefixes, UNC prefixes, `..`, and NUL bytes.
- **No shell injection:** service commands are parsed into argv and spawned with `shell: false`. Shell operators are not interpreted. Interpolated values are validated and inserted per argv token. Package-manager installs use fixed argv arrays. On Windows, `cross-spawn` handles `.cmd` shim escaping.
- **No secret persistence:** env file contents, generated env values, and service `env` maps are never written to SQLite, events, or engine logs. State and events store variable names and file names only. Engine logs never include resolved environment maps.
- **No accidental overwrite:** env files are copied only when absent or when `environment.overwrite` is true. `node_modules` is replaced only when absent, recognized as the engine's own matching install, or `force` is set. Generated env files must not be tracked by Git.
- **No unrelated process kills:** ownership verification (PID + start token + command signature) is mandatory before any signal.
- **MCP allowlisting:** the MCP server reads `WORKTREE_MANAGER_ALLOWED_ROOTS` (path delimiter separated), canonicalizes each root, and rejects every repo/worktree path outside those roots. An empty allowlist prevents the server from starting. This logic stays in the MCP adapter, not in core.
- **Least privilege files:** state directory `0700`, generated env file and logs `0600` on POSIX.
- **Child logs are app output:** the engine controls engine logs, not what a user's application prints. Users should not print secrets in service output.

## 12. Execution model

Phase 1–7 uses embedded mode: CLI, MCP server, and VS Code each instantiate `@worktree-manager/core` in their own process. The CLI is implemented in Phase 3 (see [cli.md](cli.md)), the MCP server in Phase 4 (see [mcp-configuration.md](mcp-configuration.md)), and the VS Code extension in Phase 5 (see [vscode-extension.md](vscode-extension.md)). Clients share:

- `state.db` (SQLite WAL + `busy_timeout`);
- lock files in `locks/`;
- service logs in `logs/`;
- ownership records in `processes`, which lets any client inspect or stop a service started by another client.

Engine events are in-process only. Cross-process state changes are observed by querying the engine or watching log files. There is no daemon in Phase 1–7. The internal service boundaries in section 3.1 make a daemon an optional later addition.

## 13. Key technical risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| `node:sqlite` missing in an older runtime or VS Code build | State store cannot open | Runtime check with clear `STATE_DRIVER_UNAVAILABLE`; require Node `>=22.18.0` and VS Code `^1.121.0` (Electron 37.2.3+; Node 24). Do not mix a WASM driver on the same WAL database. |
| Crash between two state writes leaves a worktree `preparing` | Status looks stuck | Reconciliation resets `preparing` rows on the next call; per-worktree lock prevents concurrent prepares. |
| Two external processes claim the same port between check and bind | Service fails to start | Detect early exit / `EADDRINUSE` in log; reallocate under lock, regenerate env file, and retry up to 3 times. Cross-repository races use the same path. |
| PID reuse after a crash | Wrong process killed | Verify PID + OS start token + command signature before signaling. Never kill on mismatch. |
| `sql.js` + `node:sqlite` mixed on one file | Lost writes or corrupted state | Not supported. Single driver (`node:sqlite`); driver port kept for a future repository-wide mode switch. |
| Shell injection through command templates or Windows shims | Arbitrary command execution | No shell, argv tokenizer, validated interpolation, `cross-spawn` shim escaping. |
| Windows file handles block worktree cleanup | Cleanup fails or leaves state | Stop managed services first; use junction-safe removal; retry log directory removal and report partial errors. |
| Symlinked `node_modules` with native addons or mismatched platform | Runtime crashes | `auto` requires fingerprint parity, verified reference, same platform and Node major, and no native addons before linking. Native heuristic is conservative. |
| Reference worktree is modified by accident | User's main checkout breaks | Engine only reads the reference. Link removal uses `lstat` and never recurses into a link target. Installs run only in the target worktree. |
| Two services share a `portVariable` (for example both use `PORT`) | Wrong port in a shared env file | Each service process gets its own port env. The shared generated file writes unambiguous `<portVariable>` only when unique, plus namespaced `WORKTREE_MANAGER_<SERVICE>_PORT` always. |
| Secrets leak into logs, events, or state | Credential exposure | No env values in DB/events/engine logs; env maps are allowlisted out of service rows; generated env files are excluded and owner-only. |
| Orphaned managed services after a worktree is removed | Ports stay bound; on Windows directory removal fails | `cleanStaleWorktrees` stops services before cleanup; reconciliation on status detects dead or missing processes. |
| Service logs grow without bound | Disk usage, slow reads | Rotate at 10 MiB before each spawn, keep one generation; `getServiceLogs` reads a bounded tail. |
| Health check false positive or slow start | Service reported ready too early or timed out | Per-service probes (HTTP/TCP/stdout/liveness) with explicit timeouts and per-service results; partial failures never hide healthy services. |
| Git porcelain format differences across Git versions | Wrong branch/path metadata | Parse only documented attributes and ignore unknown lines; fixtures in unit tests cover bare, detached, locked, and prunable worktrees. |
| VS Code `.vsix` packaging of a scoped package name | `vsce` rejects the extension | Extension `package.json` name is `worktree-environment-manager` (unscoped, required by VS Code). The folder remains `packages/vscode-extension`. Extension bundling uses CommonJS output and marks `vscode` external. |
| Command templates need shell syntax | User command fails | Documented limitation: no shell. Use package scripts for pipes, redirection, and environment expansion. |
| Detached child leaves a watcher open in the CLI | CLI process hangs after exit | Child stdio goes to file descriptors, not pipes; child is `unref()`ed; the engine closes its handles after readiness. |

## 14. Deviations from the initial stack list

| Item | Change | Reason |
| --- | --- | --- |
| SQLite WASM fallback | Not included; `node:sqlite` is the only driver | Avoids two-driver corruption on WAL databases. `sql.js` remains a possible future repository-wide mode. |
| VS Code package name | `worktree-environment-manager` instead of `@worktree-manager/vscode-extension` | VS Code extension IDs must be lowercase and unscoped; `vsce` rejects scoped names. |
| Extension minimum VS Code version | `^1.121.0` | Needs Electron 37.2.3+ so `node:sqlite` is available in the extension host. |
| Extension TypeScript module settings | `ESNext` + `Bundler` | The extension is bundled to CommonJS by tsup for the extension host; NodeNext would force CommonJS `export =` syntax on the source. |
