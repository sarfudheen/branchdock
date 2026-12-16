# Development

## 1. Prerequisites

- Node.js `>=22.18.0` (Node 24 LTS recommended). The state store uses the built-in `node:sqlite` module, available without a flag from Node 22.13 and 23.4.
- pnpm `12.29.0` through Corepack (`corepack enable`), or prefix commands with `corepack pnpm`.
- Git 2.30 or newer, with worktree support (standard in modern Git).

## 2. Setup

```sh
corepack enable
pnpm install
pnpm typecheck
```

`pnpm-workspace.yaml` approves the `esbuild` lifecycle script, which pnpm 12 requires before it runs dependency build scripts.

If `pnpm` is not on `PATH`, use `corepack pnpm install` and `corepack pnpm typecheck`.

## 3. Scripts

| Command | Purpose |
| --- | --- |
| `pnpm typecheck` | Build the Core Engine runtime and declarations, then run `tsc --noEmit` in every package |
| `pnpm build` | Build the Core Engine (ESM + CJS + declarations), CLI (ESM), MCP server (ESM), and VS Code extension (CommonJS bundle) with tsup |
| `pnpm test` | Run Vitest once |
| `pnpm test:watch` | Run Vitest in watch mode |

Run one test file:

```sh
pnpm vitest run packages/core/tests/ports/allocator.test.ts
```

The root scripts call `corepack pnpm`, so they also work when `pnpm` is not on `PATH`. Package builds use tsup; Core declarations are emitted with `tsc -p tsconfig.json --emitDeclarationOnly` because TypeScript 7 does not provide the compiler API that tsup's `--dts` option needs.

## 4. Workspace layout

```text
.
├── packages/
│   ├── core/                    @worktree-manager/core
│   │   ├── src/
│   │   │   ├── util/            async helpers, path helpers
│   │   │   ├── worktree/        git.ts, discovery.ts, types.ts
│   │   │   ├── configuration/   schema.ts, load.ts, services.ts
│   │   │   ├── dependencies/    fingerprint.ts, strategy.ts, manager.ts, workspace.ts, types.ts
│   │   │   ├── environment/     env-files.ts, types.ts
│   │   │   ├── ports/           allocator.ts, types.ts
│   │   │   ├── processes/       spawn, ownership, terminate, logs, health, service-graph, command-line, run-command, types
│   │   │   ├── state/           schema.ts, driver.ts, sqlite.ts, store.ts, repository.ts, locks.ts
│   │   │   ├── events/          Typed event bus
│   │   │   ├── logging/         pino logger
│   │   │   ├── engine.ts        WorktreeEnvironmentEngine contract
│   │   │   ├── engine-impl.ts   CoreEngine implementation
│   │   │   ├── errors.ts        WorktreeManagerError and error codes
│   │   │   ├── common.ts        OperationOptions
│   │   │   └── index.ts         Public exports
│   │   ├── tests/               Vitest unit tests and integration/ tests
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── cli/                     @worktree-manager/cli, bin: gk
│   │   ├── src/
│   │   │   ├── index.ts         Entry point, SIGINT/SIGTERM handling
│   │   │   ├── program.ts       Command definitions, actions, --all batching
│   │   │   ├── format.ts        Human-readable output
│   │   │   ├── output.ts        JSON envelopes and error conversion
│   │   │   └── exit-codes.ts    Stable exit-code mapping
│   │   ├── tests/               Exit-code unit tests and end-to-end tests
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── mcp-server/              @worktree-manager/mcp-server, bin: gk-mcp
│   │   ├── src/
│   │   │   ├── index.ts         Entry point, startup allowlist check, stdio transport
│   │   │   ├── tools.ts         Tool schemas and handlers, error results
│   │   │   └── allowlist.ts     WORKTREE_MANAGER_ALLOWED_ROOTS parsing and path checks
│   │   ├── tests/               Allowlist unit tests and stdio end-to-end tests
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── vscode-extension/        worktree-environment-manager, extension host entry
│       ├── src/
│       │   ├── extension.ts     Entry point, command registration, VS Code host adapter
│       │   ├── controller.ts    Thin engine coordinator, dashboard messages, log polling
│       │   ├── tree.ts          Tree data provider over the view model
│       │   ├── dashboard.ts     Webview panel lifecycle and message bridge
│       │   ├── webview.ts       Dashboard HTML, escaping, CSP, and client script
│       │   ├── model.ts         View model, tree nodes, status badges, command targets
│       │   └── logging.ts       Output channel logger for engine diagnostics
│       ├── media/icon.svg       Activity bar icon
│       ├── tests/               Model, webview, controller, activation, and bundle tests
│       ├── tsup.config.ts       CommonJS bundle config with vscode external
│       ├── package.json
│       └── tsconfig.json
├── examples/
│   └── worktree-manager.json
├── docs/
│   ├── architecture.md
│   ├── cli.md
│   ├── configuration.md
│   ├── development.md
│   ├── mcp-configuration.md
│   └── vscode-extension.md
├── tests/
│   ├── global-setup.ts          Builds dist files for CLI, MCP, and extension tests
│   └── vscode-stub.ts           Fake vscode module used by extension tests
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── vitest.config.ts
```

## 5. Module and build conventions

- The root `tsconfig.base.json` enables `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules`, and `noImplicitReturns`.
- Core, CLI, and MCP server use `"type": "module"` with `NodeNext` resolution. Relative imports in source include the `.js` extension.
- The VS Code extension package is CommonJS at runtime because the extension host loads it with `require`. Its source uses `ESNext` + `Bundler` settings and is bundled to CommonJS by tsup with `vscode` marked external. This keeps ESM `export` syntax in source.
- Core is built to both ESM and CJS (`dist/index.js`, `dist/index.cjs`) with type declarations, so both module systems can consume it.
- Do not use path aliases. Workspace packages are linked by pnpm and imported by package name.
- No native addons. Do not add `better-sqlite3`, `sqlite3`, or similar packages. State uses `node:sqlite`.
- Business logic belongs in `packages/core/src`. CLI, MCP, and the extension contain only argument parsing, input validation, allowlisting, formatting, and UI.
- Nothing writes diagnostics to stdout except machine-readable results. The logger writes to stderr or a log file. In CLI `--json` mode, stdout is one valid JSON document.
- Errors thrown to clients use `WorktreeManagerError` with a stable `EngineErrorCode` and secret-free details.

## 6. Phase status and gates

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Architecture, monorepo scaffold, engine contract, config schema, SQLite schema and migrations | Complete; Gate 1 approved |
| 2 | Core Engine implementation, unit tests, multi-worktree integration tests | Complete |
| 3 | CLI implementation and end-to-end tests | Complete |
| 4 | MCP server implementation and tool tests | Complete |
| 5 | VS Code extension (tree view, dashboard, commands, logs) | Complete |
| 6 | Multi-agent validation with 3+ worktrees and VSIX packaging | Complete |

## 7. Test layout (Phase 5)

Run all tests with `corepack pnpm test` (or `pnpm test` when pnpm is on `PATH`). Run one file with `corepack pnpm exec vitest run <path>`. Integration and end-to-end tests create temporary Git repositories, require `git` and `node` on `PATH`, and use random free port ranges to avoid collisions.

Unit tests (no Git repository required, under `packages/core/tests/`):

- `configuration/schema.test.ts`: defaults, valid examples, unknown keys, bad ranges, path traversal, duplicate names, unknown dependencies, cycles, bad stdout regex, generated file also listed in `copy`.
- `configuration/services.test.ts`: explicit service resolution, workspace script auto-discovery, port range key precedence.
- `worktree/porcelain.test.ts`: main, linked, detached, bare, locked, prunable, spaces in paths, missing final newline.
- `dependencies/strategy.test.ts`, `dependencies/fingerprint.test.ts`: strategy selection table, fingerprint stability and change detection.
- `ports/allocator.test.ts`: sequential allocation, reservation reuse, range exhaustion, conflict skip with a fake bind checker.
- `state/store.test.ts`: migrations, cascades, unique ports, store CRUD.
- `environment/generated-env.test.ts`: namespaced ports, unique bare `PORT`, quoting, timestamp preservation, generated file writer.
- `processes/command-line.test.ts`, `ownership.test.ts`, `logs.test.ts`, `service-graph.test.ts`: command tokenizer and interpolation, process ownership/reconciliation with a fake inspector, log tail and rotation, service dependency graph.

Integration tests (real temporary Git repositories, under `packages/core/tests/integration/`):

- `prepare.test.ts`: `git worktree add` with three linked worktrees and detached HEAD, concurrent `Promise.all` prepares with unique ports, generated env files and `.git/info/exclude`, idempotent re-prepare, env copy/exclude/no-overwrite/overwrite, duplicate `PORT`, tracked generated file rejected, auto dependency strategies (cached-install via offline `npm ci`, verified-reference symlink, conflict and `force`, mismatched explicit symlink), secret absence in state/logs, concurrent same-worktree prepares from two engines, unprepared and aborted calls.
- `services.test.ts`: dependency-ordered start, HTTP/TCP/stdout readiness, URLs, log tail, status, idempotent starts, dependent stop, selected start/restart, full stop with socket release, EADDRINUSE reassignment and retry, stale PID reconciliation after an external kill, failed service blocking dependents while independent services start, `maxConcurrentServices`.
- `cleanup.test.ts`: remove a worktree while its services run, `cleanStaleWorktrees` stops processes, frees ports, removes rows and logs, ports are reusable; a reused PID with a mismatched start token is never signalled.

CLI tests (under `packages/cli/tests/`):

- `exit-codes.test.ts`: documented exit-code constants, mapping of every `EngineErrorCode`, and fallback for unknown codes.
- `e2e/cli.test.ts`: spawns the built CLI (`packages/cli/dist/index.js`) as a child process. Covers `discover` JSON and human output, `NOT_A_GIT_REPOSITORY`, JSON and human usage errors, `prepare`/`already-prepared`, generated env file, `ports`, `status`, `start --service` with dependency expansion, detached service continuity across separate CLI processes, log tail (JSON and human), `restart`, dependent stop, failed/blocked services with exit code 7, `--all` prepare/status/start/stop with per-worktree entries and partial failure exit code 3, `clean` with running services, and `clean` with a reused PID (exit code 8).

MCP server tests (under `packages/mcp-server/tests/`):

- `allowlist.test.ts`: unset/empty/relative/missing/non-directory root rejection, multiple roots with trimming and canonicalization, inside-root paths, sibling-prefix rejection, traversal, symlink escape, and missing-path error codes.
- `e2e/mcp.test.ts`: spawns the built server (`packages/mcp-server/dist/index.js`) and connects with the official MCP client over stdio. Covers startup refusal without `WORKTREE_MANAGER_ALLOWED_ROOTS`, `tools/list` (eight tools with descriptions and object schemas), allowlist rejection (`PATH_NOT_ALLOWED`) for outside, traversal, and symlink-escape paths, engine error mapping (`NOT_A_GIT_REPOSITORY`, `WORKTREE_NOT_PREPARED`, `SERVICE_NOT_FOUND`), input validation, and the full tool lifecycle: prepare, ports, status, start with dependency expansion, detached HTTP service check, log tail, dependent stop, and `prepare_and_start_worktree`.

VS Code extension tests (under `packages/vscode-extension/tests/`):

- `model.test.ts`: view model mapping, preparation and service badges, tree children, and command target extraction.
- `webview.test.ts`: HTML escaping, CSP nonce, action buttons, URLs, empty state, and log panel rendering.
- `controller.test.ts`: real Core engine and temporary Git repositories with a fake host. Covers discovery, quiet activation outside a repository, prepare, start, stop, restart, ports, open URL, log streaming and stop, engine event notifications for failed and blocked services, dashboard message handling, and stale cleanup.
- `extension.test.ts`: activates the extension with a fake `vscode` module (`tests/vscode-stub.ts`), checks every contributed command and the tree view, and runs prepare, prepare-and-start, show ports, open application, show logs, dashboard stop, start, stop, and clean through commands, quick pick, notifications, and a fake webview panel.
- `bundle.test.ts`: loads the built `dist/extension.js` with `require` through a `vscode` substitution, checks that Core is bundled, activates it, and verifies bundled discovery through `node:sqlite`.

The end-to-end and bundle tests spawn or load built artifacts. `tests/global-setup.ts` runs once per Vitest invocation and builds `packages/core/dist`, `packages/cli/dist`, `packages/mcp-server/dist`, and `packages/vscode-extension/dist` with tsup (CLI and MCP dependencies external; extension dependency tree bundled; declarations not cleaned). `vitest.config.ts` aliases `vscode` to `tests/vscode-stub.ts`.

Not covered in Phase 5 (belongs to later phases): loading the extension in a real VS Code window, VSIX packaging, and a test where services outlive the engine process on Windows/macOS. Platform coverage: the suite currently runs on Linux; Windows junction, `taskkill`, allowlist delimiter, and macOS start-token paths rely on unit-level platform checks and should be run on those systems in CI before release.

## 8. Verification performed

Phase 1:

- `corepack pnpm install` (pnpm 12.29.0) — completed, lockfile written.
- `tsc --noEmit` in all four packages — passed.
- Zod schema parse of `examples/worktree-manager.json` and rejection checks for invalid configs — passed.
- SQLite DDL and migration 1 applied to an in-memory `node:sqlite` database, with foreign-key cascade and unique-port constraint checks — passed.

Phase 2:

- `corepack pnpm --filter @worktree-manager/core typecheck` — passed.
- `corepack pnpm exec vitest run` — unit and integration test suites passed (see section 7 for coverage).

Phase 3:

- `corepack pnpm --filter @worktree-manager/core build` and `corepack pnpm --filter @worktree-manager/cli build` — passed.
- `corepack pnpm -r --if-present typecheck` — passed in all packages.
- `corepack pnpm exec vitest run` — Core unit/integration suites and CLI unit/end-to-end suites passed (see section 7 for coverage).

Phase 4:

- `corepack pnpm --filter @worktree-manager/mcp-server build` — passed.
- `corepack pnpm -r --if-present typecheck` — passed in all packages.
- `corepack pnpm exec vitest run` — Core, CLI, and MCP server suites passed (see section 7 for coverage).

Phase 5:

- `corepack pnpm --filter ./packages/vscode-extension build` — passed; `dist/extension.js` is one CommonJS bundle with Core bundled in and `vscode` external.
- `corepack pnpm typecheck` — passed in all packages.
- `corepack pnpm exec vitest run packages/vscode-extension/tests` — extension model, webview, controller, activation, and built-bundle suites passed (see section 7 for coverage).
- `corepack pnpm exec vitest run` — 24 test files and 160 tests passed across Core, CLI, MCP server, and the VS Code extension.
