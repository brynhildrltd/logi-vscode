import { Publisher, Log } from '../events';
import { DevioError, DevioErrorCode } from '../DevioError';
import type { UnifyingBus } from '../UnifyingBus';
import { IHardwareDevice } from './IHardwareDevice';

/**
 * A device paired to a receiver, reached through the receiver's HID interface.
 * Requests to it carry device index `slot + 1`.
 */
export class UnifyingDevice extends IHardwareDevice {

    readonly path: string;
    readonly vid: number;

    private connected = false;
    private disconnectedSinceLastWrite = false;

    constructor(
        private readonly bus: UnifyingBus,
        readonly slot: number,
        readonly pid: number,
        readonly deviceType: number,
        readonly protocolType: number,
    ) {
        super();
        this.path = `${bus.hardware.path}#${slot + 1}`;
        this.vid = bus.hardware.vid;
    }

    get product(): string | undefined {
        return undefined;
    }

    isConnected(): boolean {
        return this.connected;
    }

    verifyConnectionFollowingTimeout(): boolean {
        return !this.disconnectedSinceLastWrite;
    }

    async open(): Promise<void> {
        // The receiver's interface is already open.
    }

    async write(data: Uint8Array): Promise<void> {
        if (data.length < 2) {
            throw new DevioError(DevioErrorCode.Failure, 'write data too short');
        }
        if (!this.connected) {
            throw new DevioError(DevioErrorCode.NotConnected, 'device not connected');
        }
        // The device index is written into the request itself, so the reply matches it.
        data[1] = this.slot + 1;
        await this.bus.hardware.write(data);
        this.disconnectedSinceLastWrite = false;
    }

    async close(): Promise<void> {
        this.processDisconnect();
    }

    /** A report from the receiver addressed to this slot. */
    deliver(report: Uint8Array): void {
        this.readPublisher.publish((s) => s.onRead?.(report));
    }

    onConnect(): void {
        this.connected = true;
        this.connectPublisher.publish((s) => s.onConnect?.());
    }

    processDisconnect(): void {
        if (!this.connected) {
            return;
        }
        this.connected = false;
        this.disconnectedSinceLastWrite = true;
        Log.info('unifying', `${this.path} disconnected`);
        this.fastDisconnectPublisher.publish((s) => s.onFastDisconnect?.());
        this.connectPublisher.publish((s) => s.onDisconnect?.());
    }
}
