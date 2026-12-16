#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePnpmRunner, runPnpm, spawnCli } from './pnpm.mjs';

const MIN_NODE = [22, 18, 0];
const MIN_GIT = [2, 30, 0];
const MIN_VSCODE = [1, 121, 0];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseVersion(raw) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionAtLeast(actual, minimum) {
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] > minimum[i]) {
      return true;
    }
    if (actual[i] < minimum[i]) {
      return false;
    }
  }
  return true;
}

function captureCommand(command, args) {
  return spawnCli(command, args, { cwd: repoRoot, stdio: 'pipe' });
}

function printUsage() {
  console.log(`Grovekeeper preflight & setup

Usage:
  node scripts/setup.mjs [options]

Options:
  --check              Run pre-installation checks only (no install or build)
  --link               Link gk and gk-mcp globally via pnpm link --global
  --vsix               Package the VS Code extension (.vsix)
  --install-extension  Package and install the VS Code extension via "code" CLI
  -h, --help           Show this help message
`);
}

async function runPreflight({ requireCodeCli }) {
  const errors = [];
  const notes = [];

  const nodeVersion = parseVersion(process.versions.node);
  if (!nodeVersion || !versionAtLeast(nodeVersion, MIN_NODE)) {
    errors.push(`Node.js >=${MIN_NODE.join('.')} is required (found ${process.versions.node}).`);
  } else {
    notes.push(`Node.js v${process.versions.node} (ok)`);
  }

  try {
    const sqlite = await import('node:sqlite');
    if (typeof sqlite.DatabaseSync !== 'function') {
      errors.push('node:sqlite DatabaseSync is unavailable in this Node.js build.');
    } else {
      notes.push('node:sqlite DatabaseSync (ok)');
    }
  } catch (error) {
    errors.push(`Failed to load built-in node:sqlite: ${error.message}`);
  }

  const gitResult = captureCommand('git', ['--version']);
  const gitVersion = gitResult.status === 0 ? parseVersion(gitResult.stdout) : null;
  if (!gitVersion || !versionAtLeast(gitVersion, MIN_GIT)) {
    errors.push(
      `Git >=${MIN_GIT.join('.')} with worktree support is required (${gitResult.stdout?.trim() || 'not found'}).`,
    );
  } else {
    notes.push(`Git ${gitVersion.join('.')} (ok)`);
  }

  const pnpmRunner = resolvePnpmRunner();
  notes.push(`pnpm runner: ${pnpmRunner.label}`);

  if (requireCodeCli) {
    const codeResult = captureCommand('code', ['--version']);
    const rawCodeVersion = codeResult.stdout?.split(/\r?\n/)[0]?.trim() || '';
    const codeVersion = codeResult.status === 0 ? parseVersion(rawCodeVersion) : null;
    if (codeResult.status !== 0) {
      errors.push('VS Code CLI ("code") was not found on PATH (needed for --install-extension).');
    } else if (codeVersion && !versionAtLeast(codeVersion, MIN_VSCODE)) {
      errors.push(
        `VS Code >=${MIN_VSCODE.join('.')} is required for node:sqlite support (found ${rawCodeVersion}).`,
      );
    } else {
      notes.push(`VS Code CLI ${rawCodeVersion || 'installed'} (ok)`);
    }
  }

  console.log('Preflight checks:');
  for (const note of notes) {
    console.log(`  - ${note}`);
  }
  if (errors.length > 0) {
    console.error('\nPreflight failed:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  return pnpmRunner;
}

function runCheckedPnpm(args, runner, cwd = repoRoot) {
  const result = runPnpm(args, { runner, cwd });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function linkGlobals(runner) {
  const binCheck = runPnpm(['bin', '-g'], { runner, cwd: repoRoot, stdio: 'pipe' });
  if (binCheck.status !== 0) {
    console.warn('\nSkipping global link: pnpm global bin directory is not configured on PATH.');
    console.warn('Run "pnpm setup" (or add pnpm\'s global bin folder to PATH), then re-run with --link.');
    console.warn('Alternatively, run directly with Node:');
    console.warn(`  node "${path.join(repoRoot, 'packages/cli/dist/index.js')}" --help`);
    console.warn(`  node "${path.join(repoRoot, 'packages/mcp-server/dist/index.js')}"`);
    return;
  }

  console.log('\nLinking gk and gk-mcp globally...');
  runCheckedPnpm(['link', '--global'], runner, path.join(repoRoot, 'packages/cli'));
  runCheckedPnpm(['link', '--global'], runner, path.join(repoRoot, 'packages/mcp-server'));
  console.log(`Linked binaries into ${binCheck.stdout.trim()}`);
}

function packageVsix(runner) {
  console.log('\nPackaging VS Code extension (.vsix)...');
  runCheckedPnpm(['package:vsix'], runner);
  const extDir = path.join(repoRoot, 'packages/vscode-extension');
  const vsix = fs
    .readdirSync(extDir)
    .filter((file) => file.endsWith('.vsix'))
    .sort()
    .pop();
  if (!vsix) {
    console.error('Expected a .vsix file in packages/vscode-extension after packaging.');
    process.exit(1);
  }
  const vsixPath = path.join(extDir, vsix);
  console.log(`Created ${vsixPath}`);
  return vsixPath;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('-h') || args.has('--help')) {
    printUsage();
    return;
  }

  const checkOnly = args.has('--check') || args.has('--preflight-only');
  const shouldLink = args.has('--link');
  const installExtension = args.has('--install-extension');
  const shouldVsix = args.has('--vsix') || installExtension;

  const runner = await runPreflight({ requireCodeCli: installExtension });
  if (checkOnly) {
    return;
  }

  console.log('\nInstalling workspace dependencies...');
  runCheckedPnpm(['install'], runner);

  console.log('\nBuilding packages...');
  runCheckedPnpm(['build'], runner);

  if (shouldLink) {
    linkGlobals(runner);
  }

  if (shouldVsix) {
    const vsixPath = packageVsix(runner);
    if (installExtension) {
      console.log('\nInstalling VS Code extension...');
      const installResult = spawnCli('code', ['--install-extension', vsixPath, '--force'], {
        cwd: repoRoot,
      });
      if (installResult.status !== 0) {
        process.exit(installResult.status ?? 1);
      }
    }
  }

  console.log('\nGrovekeeper setup complete.');
  console.log(`CLI entry: node "${path.join(repoRoot, 'packages/cli/dist/index.js')}" --help`);
  console.log(`MCP entry: node "${path.join(repoRoot, 'packages/mcp-server/dist/index.js')}"`);
}

await main();
