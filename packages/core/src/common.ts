/**
 * Options accepted by every engine operation.
 */
export interface OperationOptions {
  /**
   * Cancels the operation at the next safe checkpoint. Cleanup of locks and
   * partially started resources still runs.
   */
  signal?: AbortSignal;
}
