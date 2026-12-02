import { Publisher } from '../events';

/** A raw report transport. It knows nothing about HID++. */
export abstract class IHardwareDevice {
    readonly readPublisher = new Publisher<IHardwareDevice.Read>();
    readonly connectPublisher = new Publisher<IHardwareDevice.Connect>();
    readonly fastDisconnectPublisher = new Publisher<IHardwareDevice.FastDisconnect>();

    /** Stable identity of this transport (an OS path, or bus path + slot). */
    abstract readonly path: string;
    abstract readonly vid: number;
    abstract readonly pid: number;
    /** Product string as reported by the OS, if any. */
    abstract readonly product: string | undefined;

    abstract isConnected(): boolean;
    /** After a request timed out: false when the device is known to have gone away since the write. */
    abstract verifyConnectionFollowingTimeout(): boolean;
    abstract open(): Promise<void>;
    abstract write(data: Uint8Array): Promise<void>;
    abstract close(): Promise<void>;
}

export namespace IHardwareDevice {
    export interface Read {
        onRead(data: Uint8Array): void;
    }
    export interface Connect {
        onConnect(): void;
        onDisconnect(): void;
    }
    export interface FastDisconnect {
        onFastDisconnect(): void;
    }
}
