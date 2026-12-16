import { WorktreeManagerError } from '../errors.js';

/**
 * Splits a command string into argv with shell-like quoting, without
 * interpreting any shell operators. Pipes, redirection, and globbing stay
 * literal arguments.
 */
export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let tokenStarted = false;
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? '';

    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else if (char === '\\' && index + 1 < command.length) {
        const next = command[index + 1] ?? '';
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          index += 1;
        } else {
          current += char;
        }
      } else {
        current += char;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      tokenStarted = true;
      continue;
    }
    if (char === '\\') {
      if (index + 1 >= command.length) {
        throw new WorktreeManagerError('CONFIG_INVALID', 'Service command ends with an incomplete escape character.');
      }
      current += command[index + 1] ?? '';
      tokenStarted = true;
      index += 1;
      continue;
    }
    if (/\s/.test(char)) {
      if (tokenStarted) {
        tokens.push(current);
        current = '';
        tokenStarted = false;
      }
      continue;
    }
    current += char;
    tokenStarted = true;
  }

  if (quote !== null) {
    throw new WorktreeManagerError('CONFIG_INVALID', 'Service command has an unterminated quoted string.');
  }
  if (tokenStarted) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    throw new WorktreeManagerError('CONFIG_INVALID', 'Service command is empty.');
  }
  return tokens;
}

const PLACEHOLDER = /\$\{([^}]*)\}/g;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Replaces ${NAME} placeholders with engine-provided values. Unknown or
 * malformed placeholders fail with CONFIG_INVALID. Substituted values are not
 * re-scanned.
 */
export function interpolateCommand(
  tokens: readonly string[],
  variables: Readonly<Record<string, string>>,
): string[] {
  return tokens.map((token) =>
    token.replace(PLACEHOLDER, (_match, rawName: string) => {
      const name = rawName.trim();
      if (!VARIABLE_NAME.test(name) || !Object.hasOwn(variables, name)) {
        throw new WorktreeManagerError(
          'CONFIG_INVALID',
          `Unknown command placeholder "\${${rawName}}". Supported variables: ${Object.keys(variables).sort().join(', ')}.`,
        );
      }
      const value = variables[name];
      if (value === undefined || /[\0\r\n]/.test(value)) {
        throw new WorktreeManagerError(
          'CONFIG_INVALID',
          `Value for command placeholder "\${${name}}" contains unsupported control characters.`,
        );
      }
      return value;
    }),
  );
}

/** Returns true when a command template contains any ${...} placeholder. */
export function hasPlaceholders(template: string): boolean {
  PLACEHOLDER.lastIndex = 0;
  return PLACEHOLDER.test(template);
}
