/** Coalesce concurrent starts; retain success and allow retry after a failed attempt. */
export function createInitializer(start: () => void | Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined
  return () => {
    if (!pending) {
      // Defer start so a synchronous failure cannot race the pending assignment.
      pending = Promise.resolve().then(start).catch((error: unknown) => {
        pending = undefined
        throw error
      })
    }
    return pending
  }
}
