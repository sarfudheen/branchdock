import { WorktreeManagerError } from '../errors.js';

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new WorktreeManagerError('OPERATION_ABORTED', 'The operation was aborted.');
  }
}

/**
 * Waits for ms milliseconds. Rejects with OPERATION_ABORTED when the signal
 * aborts during the wait.
 */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new WorktreeManagerError('OPERATION_ABORTED', 'The operation was aborted.'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new WorktreeManagerError('OPERATION_ABORTED', 'The operation was aborted.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
