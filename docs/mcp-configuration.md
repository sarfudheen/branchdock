# MCP server and client configuration

Status: Phase 4 complete. The MCP server is the package `@worktree-manager/mcp-server` with the binary `gk-mcp`. It is a thin client: it validates input with Zod, enforces the repository allowlist, and delegates every operation to `@worktree-manager/core`. It uses the official `@modelcontextprotocol/sdk` over stdio. Stdout is used only for the MCP protocol; diagnostics go to stderr.

## Tools

| Tool | Input | Output (JSON text) |
| --- | --- | --- |
| `list_worktrees` | `repoPath?` | `Worktree[]` |
| `prepare_worktree` | `worktreePath`, `force?` | `PreparationResult` |
| `prepare_and_start_worktree` | `worktreePath`, `force?`, `serviceNames?` | `PrepareAndStartResult` |
| `start_services` | `worktreePath`, `serviceNames?` | `ServiceResult[]` |
| `stop_services` | `worktreePath`, `serviceNames?` | `{ "stopped": true }` |
| `get_worktree_status` | `worktreePath` | `WorktreeEnvironmentStatus` |
| `get_worktree_ports` | `worktreePath` | `PortAllocation[]` |
| `get_service_logs` | `worktreePath`, `serviceName`, `tail?` | `{ "service": "<name>", "logs": "<text>" }` |

- `repoPath` is the repository root or any path inside it. When omitted, `list_worktrees` uses the server working directory, which must also be inside an allowed root.
- `worktreePath` is a path to a registered Git worktree. It is resolved to its canonical path before use.
- `serviceNames` is a non-empty list of service names. The engine adds transitive dependencies automatically. The `start_services` result includes the listed services and their dependencies. `stop_services` also stops running dependents.
- `force` replaces existing dependencies and re-runs dependency preparation.
- `tail` is a positive integer number of trailing log lines.
- The tool input schemas are validated by the MCP SDK with Zod. Invalid arguments return a tool error result (`isError: true`).

Success results return one text content block whose text is the JSON encoding of the engine result.

Engine and allowlist failures return a tool error result (`isError: true`) with one text content block:

```json
{
  "code": "WORKTREE_NOT_PREPARED",
  "message": "Worktree is not prepared: /code/app-agent. Run prepareWorktree or prepareAndStart first.",
  "details": { "path": "/code/app-agent", "status": "discovered" }
}
```

`details` is omitted when the error has none. `code` is an `EngineErrorCode` or `PATH_NOT_ALLOWED` when a path is outside the allowlist. `UNEXPECTED_ERROR` is used for errors that are neither engine nor allowlist errors. Results never include env values or secrets.

## Repository allowlist

The server reads `WORKTREE_MANAGER_ALLOWED_ROOTS`, a list of absolute directory paths separated by the platform path delimiter (`:` on Linux/macOS, `;` on Windows). Every repository or worktree path passed to a tool must resolve inside one of those roots.

- Unset or empty values, relative paths, missing directories, and non-directory paths make the server exit with status 1 and an error on stderr before it accepts any request.
- Roots are canonicalized with `realpath` at startup. Each tool path is resolved to its canonical path (including symlinks) before the containment check, so a symlink inside an allowed root cannot reach a target outside the roots.
- A rejected path returns `PATH_NOT_ALLOWED` without revealing whether the outside path exists.

Example:

```text
WORKTREE_MANAGER_ALLOWED_ROOTS=/home/dev/code:/home/dev/worktrees
```

## Build first

The snippets assume the workspace is built (`pnpm build`) and either `gk-mcp` is on `PATH`, or the server is started with `node /absolute/path/to/worktree-manager/packages/mcp-server/dist/index.js`.

## Claude Code

Project file `.mcp.json` in the repository root:

```json
{
  "mcpServers": {
    "worktree-manager": {
      "command": "gk-mcp",
      "args": [],
      "env": {
        "WORKTREE_MANAGER_ALLOWED_ROOTS": "/absolute/path/to/repos"
      }
    }
  }
}
```

Or add it from the terminal:

```sh
claude mcp add worktree-manager \
  --env WORKTREE_MANAGER_ALLOWED_ROOTS=/absolute/path/to/repos \
  -- gk-mcp
```

## Cursor

Project file `.cursor/mcp.json` (or global `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "worktree-manager": {
      "command": "gk-mcp",
      "args": [],
      "env": {
        "WORKTREE_MANAGER_ALLOWED_ROOTS": "/absolute/path/to/repos"
      }
    }
  }
}
```

## Codex

Global file `~/.codex/config.toml`:

```toml
[mcp_servers.worktree-manager]
command = "gk-mcp"
args = []
env = { WORKTREE_MANAGER_ALLOWED_ROOTS = "/absolute/path/to/repos" }
```

## Running from a source checkout without a global install

Replace `command` and `args` with:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/worktree-manager/packages/mcp-server/dist/index.js"],
  "env": {
    "WORKTREE_MANAGER_ALLOWED_ROOTS": "/absolute/path/to/repos"
  }
}
```

Use forward slashes in JSON paths on Windows, for example `C:/Users/me/code`.
