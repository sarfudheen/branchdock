$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..")

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js (>=22.18.0) is required but was not found on PATH."
  exit 1
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Error "Git (>=2.30) is required but was not found on PATH."
  exit 1
}

if (-not (Get-Command pnpm -ErrorAction SilentlyContinue) -and (Get-Command corepack -ErrorAction SilentlyContinue)) {
  try {
    corepack enable | Out-Null
  } catch {
    # setup.mjs will fall back to npx pnpm@12.29.0
  }
}

Push-Location $RepoRoot
try {
  & node (Join-Path $ScriptDir "setup.mjs") @args
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
