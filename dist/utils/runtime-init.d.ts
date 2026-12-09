/** Coalesce concurrent starts; retain success and allow retry after a failed attempt. */
export declare function createInitializer(start: () => void | Promise<void>): () => Promise<void>;
