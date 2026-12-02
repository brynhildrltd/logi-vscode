import type { Device, SendOptions } from '../Device';
import { DevioError, DevioErrorCode } from '../DevioError';

/** Constructor plus feature id: how a device instantiates a feature it found. */
export interface FeatureCreator<T extends Feature> {
    readonly featureId: number;
    new (device: Device, index: number, version: number): T;
}

const SHORT_REPORT_ID = 0x10;
const LONG_REPORT_ID = 0x11;
const SHORT_REPORT_LENGTH = 7;

/** Base of every HID++ 2.0 feature. */
export abstract class Feature {
    constructor(
        readonly device: Device,
        /** Per-device feature index. */
        readonly index: number,
        /** Feature version from IRoot GetFeature. */
        readonly version: number,
    ) {}

    /** Build the request packet for function `fn`: `[report id, 0xFF, index, fn << 4 | swid, params…]`. */
    buildFeatureCommand(fn: number, params: readonly number[] = []): Uint8Array {
        const packet = [SHORT_REPORT_ID, 0xff, this.index, (fn & 0x0f) << 4, ...params];
        if (packet.length > SHORT_REPORT_LENGTH) {
            packet[0] = LONG_REPORT_ID;
        }
        return Uint8Array.from(packet);
    }

    /** Send function `fn` and resolve with the reply parameters (the bytes after the 4-byte header). */
    async sendFeatureCommand(fn: number, params: readonly number[] = [], echo: readonly number[] = []): Promise<Uint8Array> {
        const options: SendOptions = { usesSwid: true, echo };
        const reply = await this.device.send(this.buildFeatureCommand(fn, params), options);
        return reply.subarray(4);
    }

    /** Fail with `CommandResponseTooShort` unless the reply has at least `length` bytes. */
    protected static requireLength(resp: Uint8Array, length: number): void {
        if (resp.length < length) {
            throw new DevioError(DevioErrorCode.CommandResponseTooShort);
        }
    }

    /** An event from the device: function number `event`, parameters `payload`. */
    onFeatureReport(_event: number, _payload: Uint8Array): void {}
}
