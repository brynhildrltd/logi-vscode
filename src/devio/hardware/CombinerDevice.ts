import { Publisher, Log, errorText } from '../events';
import { DevioError, DevioErrorCode } from '../DevioError';
import { IHardwareDevice } from './IHardwareDevice';
import { HardwareDevice } from './HardwareDevice';

/** HID++ output reports, smallest first: report id and total length. */
export const OUTPUT_REPORTS: readonly { id: number; length: number }[] = [
    { id: 0x10, length: 7 },
    { id: 0x11, length: 20 },
];

/**
 * The HID collections of one physical device, presented as a single device.
 *
 * Reads from every collection are merged. A write goes out as the smallest
 * output report that fits the packet, zero-padded to that report's length,
 * with byte 0 set to its report id, on the collection that accepts that report.
 * Which collection accepts which report is learned by trying, because node-hid
 * does not expose the report descriptor.
 */
export class CombinerDevice extends IHardwareDevice {

    private readonly pieces: HardwareDevice[] = [];
    /** piece → report id → accepted? */
    private readonly accepts = new Map<HardwareDevice, Map<number, boolean>>();
    private closed = false;

    constructor(readonly path: string, first: HardwareDevice) {
        super();
        this.addPiece(first);
    }

    get vid(): number {
        return this.pieces[0].vid;
    }
    get pid(): number {
        return this.pieces[0].pid;
    }
    get product(): string | undefined {
        return this.pieces[0].product;
    }

    hasPiece(piece: HardwareDevice): boolean {
        return this.pieces.includes(piece);
    }

    addPiece(piece: HardwareDevice): void {
        if (this.pieces.some((p) => p.path === piece.path)) {
            return; // the same OS handle serves several usages (macOS)
        }
        this.pieces.push(piece);
        this.pieces.sort((a, b) => a.usage - b.usage);
        this.accepts.set(piece, new Map());
        piece.readPublisher.subscribe({ onRead: (data) => this.readPublisher.publish((s) => s.onRead?.(data)) });
        if (this.isConnected()) {
            piece.open().catch((e) => Log.error('-hid-', `open ${piece.path} failed: ${errorText(e)}`));
        }
    }

    isConnected(): boolean {
        return !this.closed;
    }

    verifyConnectionFollowingTimeout(): boolean {
        return !this.closed;
    }

    async open(): Promise<void> {
        const results = await Promise.allSettled(this.pieces.map((p) => p.open()));
        if (results.every((r) => r.status === 'rejected')) {
            throw new DevioError(DevioErrorCode.FailedToOpenDevice, String((results[0] as PromiseRejectedResult).reason));
        }
    }

    async write(data: Uint8Array): Promise<void> {
        if (data.length === 0) {
            throw new DevioError(DevioErrorCode.Failure, 'WriteTooShort');
        }
        if (this.closed) {
            throw new DevioError(DevioErrorCode.DeviceRemoved);
        }
        const candidates = OUTPUT_REPORTS.filter((r) => data.length <= r.length);
        if (candidates.length === 0) {
            throw new DevioError(DevioErrorCode.WriteExceedsCollectionSize);
        }
        let lastError: unknown;
        for (const report of candidates) {
            for (const piece of this.pieces) {
                const known = this.accepts.get(piece)?.get(report.id);
                if (known === false || !piece.isConnected()) {
                    continue;
                }
                const buffer = new Uint8Array(report.length);
                buffer.set(data);
                buffer[0] = report.id;
                try {
                    await piece.write(buffer);
                    this.accepts.get(piece)?.set(report.id, true);
                    return;
                } catch (e) {
                    lastError = e;
                    if (known === true) {
                        throw new DevioError(DevioErrorCode.WriteTimeout, errorText(e));
                    }
                    this.accepts.get(piece)?.set(report.id, false);
                }
            }
        }
        throw new DevioError(DevioErrorCode.WriteExceedsCollectionSize, lastError ? errorText(lastError) : undefined);
    }

    async close(): Promise<void> {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this.fastDisconnectPublisher.publish((s) => s.onFastDisconnect?.());
        this.connectPublisher.publish((s) => s.onDisconnect?.());
        await Promise.allSettled(this.pieces.map((p) => p.close()));
    }
}
