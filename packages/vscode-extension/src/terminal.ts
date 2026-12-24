import * as vscode from 'vscode';
import type { WorktreeEnvironmentEngine } from '@branchdock/core';

function toTerminalLines(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}

interface ManagedTerminal {
  terminal: vscode.Terminal | null;
  timer: ReturnType<typeof setInterval> | null;
  lastText: string;
  closed: boolean;
}

/**
 * Streams service log files into native VS Code integrated terminal tabs via
 * Pseudoterminal, and opens interactive shells inside a worktree directory.
 */
export class ServiceTerminalManager implements vscode.Disposable {
  private readonly serviceTerminals = new Map<string, ManagedTerminal>();
  private readonly shellTerminals = new Map<string, vscode.Terminal>();
  private readonly closeSubscription: vscode.Disposable;
  private disposed = false;

  constructor(
    private readonly engine: WorktreeEnvironmentEngine,
    private readonly pollIntervalMs = 800,
  ) {
    this.closeSubscription = vscode.window.onDidCloseTerminal((closed) => {
      for (const [key, entry] of this.serviceTerminals.entries()) {
        if (entry.terminal === closed) {
          this.cleanupServiceEntry(key, entry);
        }
      }
      for (const [key, term] of this.shellTerminals.entries()) {
        if (term === closed) {
          this.shellTerminals.delete(key);
        }
      }
    });
  }

  private cleanupServiceEntry(key: string, entry: ManagedTerminal): void {
    entry.closed = true;
    if (entry.timer !== null) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
    this.serviceTerminals.delete(key);
  }

  async openServiceTerminal(
    worktreePath: string,
    serviceName: string,
    worktreeLabel: string,
    port: number | null,
    preserveFocus = false,
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    const key = `${worktreePath}::${serviceName}`;
    const existing = this.serviceTerminals.get(key);
    if (existing !== undefined && !existing.closed && existing.terminal !== null) {
      existing.terminal.show(preserveFocus);
      return;
    }

    const writeEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<void>();
    const portSuffix = port === null ? '' : ` :${port}`;
    const title = `Branchdock: ${serviceName} (${worktreeLabel}${portSuffix})`;

    const entry: ManagedTerminal = { terminal: null, timer: null, lastText: '', closed: false };
    this.serviceTerminals.set(key, entry);
    let polling = false;

    const poll = async (initial: boolean): Promise<void> => {
      if (polling || entry.closed || this.disposed) {
        return;
      }
      polling = true;
      try {
        const text = await this.engine.getServiceLogs(worktreePath, serviceName, { tail: 200 });
        if (entry.closed || this.disposed) {
          return;
        }
        if (text === entry.lastText) {
          if (initial && text.length === 0) {
            writeEmitter.fire('\x1b[2m(waiting for log output...)\x1b[0m\r\n');
          }
          return;
        }
        if (entry.lastText.length > 0 && text.startsWith(entry.lastText)) {
          const delta = text.slice(entry.lastText.length);
          writeEmitter.fire(toTerminalLines(delta));
        } else {
          if (entry.lastText.length > 0) {
            writeEmitter.fire('\r\n\x1b[2m--- log refreshed ---\x1b[0m\r\n');
          }
          writeEmitter.fire(toTerminalLines(text));
          if (text.length > 0 && !text.endsWith('\n')) {
            writeEmitter.fire('\r\n');
          }
        }
        entry.lastText = text;
      } catch (error) {
        if (initial && !entry.closed) {
          const message = error instanceof Error ? error.message : String(error);
          writeEmitter.fire(`\x1b[31m${toTerminalLines(message)}\x1b[0m\r\n`);
        }
      } finally {
        polling = false;
      }
    };

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        writeEmitter.fire(`\x1b[36m[${title}]\x1b[0m\r\n`);
        void poll(true);
        entry.timer = setInterval(() => {
          void poll(false);
        }, this.pollIntervalMs);
        entry.timer.unref?.();
      },
      close: () => {
        this.cleanupServiceEntry(key, entry);
        writeEmitter.dispose();
        closeEmitter.dispose();
      },
      handleInput: (data: string) => {
        // Allow Ctrl+L to clear and Ctrl+R to force-refresh tail in read-only log stream.
        if (data === '\x0c') {
          writeEmitter.fire('\x1b[2J\x1b[H');
        }
      },
    };

    const terminal = vscode.window.createTerminal({ name: title, pty });
    entry.terminal = terminal;
    if (entry.closed || this.disposed) {
      this.cleanupServiceEntry(key, entry);
      terminal.dispose();
      return;
    }
    terminal.show(preserveFocus);
  }

  openWorktreeShell(worktreePath: string, worktreeLabel: string): void {
    if (this.disposed) {
      return;
    }
    const existing = this.shellTerminals.get(worktreePath);
    if (existing !== undefined) {
      existing.show(false);
      return;
    }
    const terminal = vscode.window.createTerminal({
      name: `Branchdock: ${worktreeLabel}`,
      cwd: worktreePath,
    });
    this.shellTerminals.set(worktreePath, terminal);
    terminal.show(false);
  }

  dispose(): void {
    this.disposed = true;
    this.closeSubscription.dispose();
    for (const [key, entry] of [...this.serviceTerminals.entries()]) {
      this.cleanupServiceEntry(key, entry);
      entry.terminal?.dispose();
    }
    for (const term of this.shellTerminals.values()) {
      term.dispose();
    }
    this.shellTerminals.clear();
  }
}
