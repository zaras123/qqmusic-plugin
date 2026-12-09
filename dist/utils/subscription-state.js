/** Recheck constraints against the latest store, after all network awaits. */
export function appendSubscription(store, candidate, max) {
    const active = store.subs.filter((sub) => sub.groupId === candidate.groupId && sub.enabled !== false);
    if (active.some((sub) => sub.singermid === candidate.singermid))
        return 'duplicate';
    if (active.length >= max)
        return 'limit';
    store.subs.push(candidate);
    return 'added';
}
/** Deleted, disabled or replaced subscriptions must not be resurrected by a scan. */
export function findActiveSubscription(store, original) {
    return store.subs.find((sub) => sub.id === original.id && sub.groupId === original.groupId &&
        sub.singermid === original.singermid && sub.enabled !== false);
}
//# sourceMappingURL=subscription-state.js.map