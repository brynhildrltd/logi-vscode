import { Feature } from './Feature';

/** Device information: entity count, unit id, transports and the model's product ids. */
export interface DeviceInfo0003 {
    entityCount: number;
    unitId: number;
    transport: number;
    pid1: number;
    pid2: number;
    pid3: number;
    extendedModelId: number;
    capabilities: number;
}

/** Product ids whose unit id is not unique; it is treated as 0. */
const ZEROED_UNIT_ID_PIDS: ReadonlySet<number> = new Set([0xb342, 0xb362]);

/** Firmware information. */
export class Feature0003FirmwareInfo extends Feature {
    static readonly featureId = 0x0003;

    /** Function 0, `GetEntityCount`; the reply is zero-padded to 16 bytes. */
    async getDeviceInfo(devicePid: number): Promise<DeviceInfo0003> {
        const r = new Uint8Array(16);
        r.set((await this.sendFeatureCommand(0)).subarray(0, 16));
        const u16 = (i: number) => (r[i] << 8) | r[i + 1];
        const unitId = ((r[1] << 24) | (r[2] << 16) | (r[3] << 8) | r[4]) >>> 0;
        return {
            entityCount: r[0],
            unitId: ZEROED_UNIT_ID_PIDS.has(devicePid) ? 0 : unitId,
            transport: u16(5),
            pid1: u16(7),
            pid2: u16(9),
            pid3: u16(11),
            extendedModelId: r[13],
            capabilities: r[14],
        };
    }

    /** Function 2: the serial number, printable characters of the first 12 bytes. */
    async getDeviceSerialNumber(): Promise<string> {
        const r = await this.sendFeatureCommand(2);
        Feature.requireLength(r, 12);
        return String.fromCharCode(...Array.from(r.subarray(0, 12)).filter((c) => c >= 0x20 && c < 0x7f));
    }
}
