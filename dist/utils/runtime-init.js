/** Coalesce concurrent starts; retain success and allow retry after a failed attempt. */
export function createInitializer(start) {
    let pending;
    return () => {
        if (!pending) {
            // Defer start so a synchronous failure cannot race the pending assignment.
            pending = Promise.resolve().then(start).catch((error) => {
                pending = undefined;
                throw error;
            });
        }
        return pending;
    };
}
//# sourceMappingURL=runtime-init.js.map