import type { EngineEventBus, EngineEventMap, EngineEventName } from './types.js';

/**
 * In-process typed event bus. Listener errors are isolated so a failing
 * subscriber cannot break an engine operation.
 */
export function createEventBus(): EngineEventBus {
  const handlers = new Map<EngineEventName, Set<(payload: never) => void>>();

  const add = <K extends EngineEventName>(
    event: K,
    handler: (payload: EngineEventMap[K]) => void,
    once: boolean,
  ): (() => void) => {
    const set = handlers.get(event) ?? new Set();
    handlers.set(event, set);
    const wrapped = (payload: EngineEventMap[K]): void => {
      if (once) {
        set.delete(wrapped as (payload: never) => void);
      }
      try {
        handler(payload);
      } catch {
        // Isolate listener failures.
      }
    };
    set.add(wrapped as (payload: never) => void);
    return () => {
      set.delete(wrapped as (payload: never) => void);
    };
  };

  return {
    on(event, handler) {
      return add(event, handler, false);
    },
    once(event, handler) {
      return add(event, handler, true);
    },
    off(event, handler) {
      handlers.get(event)?.delete(handler as (payload: never) => void);
    },
    emit(event, payload) {
      const set = handlers.get(event);
      if (!set) {
        return;
      }
      for (const handler of [...set]) {
        (handler as (value: EngineEventMap[EngineEventName]) => void)(payload);
      }
    },
  };
}
