export interface Subscription {
    id: string;
    groupId: string;
    singermid: string;
    enabled?: boolean;
    [key: string]: unknown;
}
export interface SubscriptionState {
    subs: Subscription[];
}
/** Recheck constraints against the latest store, after all network awaits. */
export declare function appendSubscription(store: SubscriptionState, candidate: Subscription, max: number): 'added' | 'duplicate' | 'limit';
/** Deleted, disabled or replaced subscriptions must not be resurrected by a scan. */
export declare function findActiveSubscription(store: SubscriptionState, original: Subscription): Subscription | undefined;
