# Configuration

The engine reads `.branchdock.json` from the root of the worktree being prepared. If the file is missing, all defaults apply (zero-config). Commit the file to share it with every worktree.

The schema is defined in `packages/core/src/configuration/schema.ts` with Zod. Unknown keys are rejected, so typos fail with a clear error.

## 1. Complete example

```json
{
  "referenceWorktree": "../main",
  "packageManager": "auto",
  "dependencyStrategy": "auto",
  "maxConcurrentServices": 12,
  "environment": {
    "copy": [".env", ".env.local", ".env.development"],
    "exclude": [".env.production"],
    "overwrite": false,
    "generatedEnvFile": ".env.worktree.local"
  },
  "ports": {
    "strategy": "incremental",
    "ranges": {
      "frontend": [4200, 4299],
      "backend": [3000, 3099],
      "debug": [9229, 9329]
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

This file is also at `examples/branchdock.json`.

## 2. Top-level fields

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `referenceWorktree` | string | primary worktree | Worktree used as the source for dependency linking and env file copying. A relative path resolves from the primary worktree root. The result must be a registered Git worktree. |
| `packageManager` | `"auto" \| "npm" \| "pnpm" \| "yarn"` | `"auto"` | Package manager for dependency preparation. `auto` uses `packageManager` in `package.json`, then lockfiles (`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`), then npm. |
| `dependencyStrategy` | `"auto" \| "symlink" \| "cached-install" \| "install"` | `"auto"` | How `node_modules` is provided. See the architecture document for selection rules. |
| `maxConcurrentServices` | integer 1–64 | `12` | Maximum number of running services in one worktree environment. |
| `environment` | object | see below | Env file copy rules and generated file name. |
| `ports` | object | see below | Port range definitions. |
| `services` | array | `[]` | Explicit service definitions. Empty means auto-discovery from `package.json` scripts. |

## 3. `environment`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `copy` | string[] | `[".env", ".env.local", ".env.development", ".env.development.local"]` | Relative file names or glob patterns to copy from the reference worktree. |
| `exclude` | string[] | `[".env.production", ".env.*.production"]` | Patterns that are never copied. `exclude` wins over `copy`. |
| `overwrite` | boolean | `false` | When `true`, existing files in the target worktree are replaced. When `false`, existing files are kept. |
| `generatedEnvFile` | string | `".env.worktree.local"` | Relative path of the generated override file. Must not also be listed in `copy`. |

Rules:

- Paths must be relative, must not contain `..`, and must not start with `/`, `\`, or a drive letter.
- Glob patterns use Node's `path.matchesGlob` syntax. Matching files are searched in the reference worktree, skipping `.git` and `node_modules`.
- Only regular files are copied. Symlinks and directories are skipped with a reason.
- The generated file is added to `<git-common-dir>/info/exclude`. Preparation fails if the file is already tracked by Git.
- The generated file contains port and worktree metadata (see section 7). Values in copied `.env` files are never stored in SQLite, events, or engine logs.

## 4. `ports`

```json
{
  "strategy": "incremental",
  "ranges": {
    "frontend": [4200, 4299],
    "backend": [3000, 3099],
    "debug": [9229, 9329]
  }
}
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `strategy` | `"incremental"` | `"incremental"` | Pick the lowest free port in the range. |
| `ranges` | object of `[start, end]` | `frontend: [4200, 4299]`, `backend: [3000, 3099]`, `debug: [9229, 9329]`, `default: [4000, 4099]` | Inclusive port ranges. Each port must be an integer from 1024 to 65535, and `start <= end`. |

Notes:

- When you define `ranges`, your object replaces the default set completely. Add a `default` range if services without an explicit range should still work.
- Range keys may use letters, digits, `_`, and `-`, and must start with a letter or digit.
- The range key for a service is: `service.portRange`, else the service name if it exists in `ranges`, else `"default"`.

## 5. `services`

Each service definition has these fields:

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | string | required | Service ID. Letters, digits, `_`, `-`; must start with a letter or digit; max 64 characters. Must be unique. |
| `group` | string | none | Optional UI group name (e.g. `"mcp"`, `"core"`) used to organize services in the VS Code tree and Dashboard. |
| `directory` | string | `"."` | Working directory relative to the worktree root. Must stay inside the worktree. |
| `command` | string | required | Command line. Split into arguments without a shell. Supports `${VAR}` interpolation (section 6). |
| `portVariable` | string | `"PORT"` | Environment variable that receives the allocated port for this service's process. |
| `portRange` | string | none | Key in `ports.ranges`. Must exist in `ports.ranges` when set. |
| `dependsOn` | string[] | `[]` | Services that must be running and ready before this service starts. Unknown names, self-dependencies, and cycles are rejected. |
| `healthCheck` | object | none | Readiness probe. Omit to check only that the process stays alive. |
| `env` | object (string values) | none | Extra environment variables for the service process. Never stored in state, events, or engine logs. |

### 5.1 Health checks

The `type` field selects the probe:

```json
{ "type": "http", "path": "/health", "timeoutMs": 30000, "intervalMs": 500 }
```

| Type | Fields | Pass condition |
| --- | --- | --- |
| `http` | `path` (default `"/"`, must start with `/`), `timeoutMs` (default 30000), `intervalMs` (default 500) | `GET http://127.0.0.1:<port><path>` returns 2xx or 3xx. Requires an allocated port. |
| `tcp` | `timeoutMs` (default 30000), `intervalMs` (default 500) | TCP connection to `127.0.0.1:<port>` succeeds. Requires an allocated port. |
| `stdout` | `pattern` (regular expression, max 500 chars), `timeoutMs` (default 30000) | New log output after spawn matches `pattern`. |

`timeoutMs` must be 1 to 600000. `intervalMs` must be 10 to 60000.

### 5.2 Auto-discovery

When `services` is empty, the engine looks for scripts named `dev`, `start`, `serve`, and `storybook` in the root `package.json` and in workspace `package.json` files. Commands use the detected package manager, for example `pnpm run dev`. No health checks are added. Explicit `services` entries always replace auto-discovery.

## 6. Command interpolation

Service commands are not run through a shell. The engine splits the command into an argument list using shell-like quoting rules, then replaces `${NAME}` in each argument.

Supported variables:

| Variable | Value |
| --- | --- |
| `${<portVariable>}` | Allocated port for the service, for example `${PORT}`, `${VITE_PORT}`, `${API_PORT}` |
| `${PORT}` | Alias of the allocated port, even when `portVariable` has another name |
| `${WORKTREE_PATH}` | Canonical worktree path |
| `${WORKTREE_ID}` | Worktree ID |
| `${WORKTREE_BRANCH}` | Branch name, or empty when detached |
| `${SERVICE_NAME}` | Service name |

Example: `"command": "npm run start -- --port ${PORT}"` becomes `npm`, `run`, `start`, `--`, `--port`, `4200`.

Limits:

- Unknown `${NAME}` placeholders fail preparation with `CONFIG_INVALID`.
- Shell features such as pipes (`|`), redirection (`>`), `&&`, `$(...)`, and glob expansion are not available. Put complex logic in a package script.
- On Windows, `.cmd` shims such as `npm.cmd` are supported through `cross-spawn`.
- Service `env` values are literal and are not interpolated.

## 7. Generated env file variables

The generated file (default `.env.worktree.local`) contains:

| Variable | Value |
| --- | --- |
| `BRANCHDOCK_WORKTREE_ID` | Worktree ID, for example `wt_1a2b3c4d5e6f7a8b` |
| `BRANCHDOCK_WORKTREE_PATH` | Canonical worktree path |
| `BRANCHDOCK_BRANCH` | Branch name, or empty when detached |
| `BRANCHDOCK_GENERATED_AT` | ISO-8601 timestamp |
| `BRANCHDOCK_<SERVICE>_PORT` | Allocated port for each service, with the service name in upper snake case (for example `BRANCHDOCK_FRONTEND_PORT="4201"`) |
| `<portVariable>` | Allocated port for a service, written only when that variable name is used by exactly one service |

Example with `frontend` and `backend`, both with `portVariable: "PORT"`:

```dotenv
BRANCHDOCK_WORKTREE_ID="wt_1a2b3c4d5e6f7a8b"
BRANCHDOCK_WORKTREE_PATH="/code/app-agent-a"
BRANCHDOCK_BRANCH="feature/auth"
BRANCHDOCK_FRONTEND_PORT="4201"
BRANCHDOCK_BACKEND_PORT="3001"
BRANCHDOCK_GENERATED_AT="2026-12-16T10:00:00.000Z"
```

Because both services use `PORT`, no shared `PORT=` entry is written. Each service process still receives its own `PORT` value in its environment (`4201` for frontend, `3001` for backend).

## 8. Examples

### 8.1 Single-service application

```json
{
  "services": [
    {
      "name": "web",
      "command": "npm run dev -- --port ${PORT}",
      "healthCheck": { "type": "http", "path": "/" }
    }
  ]
}
```

`web` is not in the default ranges, so port allocation falls back to the `default` range `[4000, 4099]`.

### 8.2 Monorepo with workspace package managers

```json
{
  "referenceWorktree": "../main",
  "dependencyStrategy": "auto",
  "ports": {
    "strategy": "incremental",
    "ranges": {
      "frontend": [4200, 4299],
      "backend": [3000, 3099],
      "debug": [9229, 9329],
      "default": [4010, 4099]
    }
  },
  "services": [
    {
      "name": "frontend",
      "directory": "apps/web",
      "command": "pnpm run dev -- --port ${VITE_PORT}",
      "portVariable": "VITE_PORT",
      "dependsOn": ["backend"],
      "healthCheck": { "type": "http", "path": "/" }
    },
    {
      "name": "backend",
      "directory": "apps/api",
      "command": "pnpm run dev",
      "portVariable": "API_PORT",
      "dependsOn": ["debug"],
      "healthCheck": { "type": "http", "path": "/health" }
    },
    {
      "name": "debug",
      "directory": "apps/api",
      "command": "node --inspect=127.0.0.1:${DEBUG_PORT} dist/server.js",
      "portVariable": "DEBUG_PORT",
      "healthCheck": { "type": "tcp" }
    }
  ]
}
```

### 8.3 Zero-config

No file. The defaults from sections 2–4 apply. Services are discovered from package scripts; dependencies use the `auto` strategy; env files are copied from the primary worktree; ports come from the default ranges.

## 9. Validation errors

Validation errors are reported as `WorktreeManagerError` with code `CONFIG_INVALID`. The message lists one line per issue with the field path:

```text
Invalid .branchdock.json:
  - services.0.portRange: Unknown port range "api". Add it to ports.ranges or use one of: frontend, backend, debug, default.
  - services.1.dependsOn: Service dependency cycle: backend -> frontend -> backend.
```

The CLI writes this message to stderr. In `--json` mode, it is part of the JSON error object on stdout.
