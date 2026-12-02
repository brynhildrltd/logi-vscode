/**
 * Publisher / Subscriber: the observer pattern used throughout devio.
 *
 * Each event type is an interface of callbacks, e.g. `IHardwareBus.PlugUnplug`
 * with `onPlug` / `onUnplug`. A `Publisher<T>` keeps a set of subscribers that
 * implement `T` and calls one of their callbacks when the event happens.
 */
export interface Subscription {
    dispose(): void;
}

export class Publisher<T extends object> {
    private readonly subscribers = new Set<Partial<T>>();

    subscribe(subscriber: Partial<T>): Subscription {
        this.subscribers.add(subscriber);
        return { dispose: () => this.subscribers.delete(subscriber) };
    }

    /** Invoke `call` on every subscriber. A throwing subscriber does not stop the others. */
    publish(call: (subscriber: Partial<T>) => void): void {
        for (const subscriber of [...this.subscribers]) {
            try {
                call(subscriber);
            } catch (e) {
                Log.error('Publisher', `subscriber threw: ${errorText(e)}`);
            }
        }
    }

    clear(): void {
        this.subscribers.clear();
    }
}

/** Minimal logging facade; the extension wires it to an output channel. */
export const Log = {
    sink: undefined as ((line: string) => void) | undefined,
    verbose: false,
    info(source: string, message: string): void {
        Log.sink?.(`[${new Date().toISOString()}] ${source}: ${message}`);
    },
    debug(source: string, message: string): void {
        if (Log.verbose) {
            Log.info(source, message);
        }
    },
    error(source: string, message: string): void {
        Log.info(source, `ERROR ${message}`);
    },
};

export function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

export function hex(data: Uint8Array): string {
    return Array.from(data, (b) => b.toString(16).padStart(2, '0')).join(' ');
}
