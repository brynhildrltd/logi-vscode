import * as HID from 'node-hid';
import { Publisher, Log, errorText, hex } from '../events';
import { IHardwareDevice } from './IHardwareDevice';

/**
 * One HID collection, opened through hidapi (node-hid) on Windows and macOS.
 *
 * node-hid does not expose
 * the report descriptor, so this class does not size reports itself; that is
 * done by `CombinerDevice`, which learns which output reports each collection accepts.
 */
export class HardwareDevice extends IHardwareDevice {

    readonly path: string;
    readonly vid: number;
    readonly pid: number;
    readonly product: string | undefined;
    readonly usagePage: number;
    readonly usage: number;

    private hid: HID.HIDAsync | undefined;
    private opening: Promise<void> | undefined;

    constructor(info: HID.Device) {
        super();
        this.path = info.path ?? '';
        this.vid = info.vendorId;
        this.pid = info.productId;
        this.product = info.product;
        this.usagePage = info.usagePage ?? 0;
        this.usage = info.usage ?? 0;
    }

    isConnected(): boolean {
        return this.hid !== undefined;
    }

    verifyConnectionFollowingTimeout(): boolean {
        return this.isConnected();
    }

    open(): Promise<void> {
        this.opening ??= this.doOpen();
        return this.opening;
    }

    private async doOpen(): Promise<void> {
        // Never seize the device: other software (Options+, G HUB, the OS) keeps using it.
        const hid = await HID.HIDAsync.open(this.path, { nonExclusive: true });
        this.hid = hid;
        Log.info('-hid-', `open path=${this.path} usagePage=0x${hex4(this.usagePage)} usage=0x${hex4(this.usage)}`);
        hid.on('data', (data: Buffer) => {
            const report = new Uint8Array(data);
            Log.debug('-hid-', `[R]: ${hex(report)} len=${report.length}`);
            this.readPublisher.publish((s) => s.onRead?.(report));
        });
        hid.on('error', (e: unknown) => {
            Log.error('-hid-', `read failed on ${this.path}: ${errorText(e)}`);
            void this.close();
        });
    }

    async write(data: Uint8Array): Promise<void> {
        const hid = this.hid;
        if (!hid) {
            throw new Error('device not open');
        }
        Log.debug('-hid-', `[W]: ${hex(data)} len=${data.length}`);
        const written = await hid.write(Buffer.from(data));
        if (written < 0) {
            throw new Error(`write failed (${written})`);
        }
    }

    async close(): Promise<void> {
        const hid = this.hid;
        this.hid = undefined;
        this.opening = undefined;
        if (!hid) {
            return;
        }
        this.fastDisconnectPublisher.publish((s) => s.onFastDisconnect?.());
        this.connectPublisher.publish((s) => s.onDisconnect?.());
        try {
            await hid.close();
        } catch {
            // already gone
        }
    }
}

function hex4(n: number): string {
    return n.toString(16).padStart(4, '0');
}
