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

/** Firmware information. */
export class Feature0003FirmwareInfo extends Feature {
    static readonly featureId = 0x0003;

    /** Function 0, `GetEntityCount`; the reply is zero-padded to 16 bytes. */
    async getDeviceInfo(): Promise<DeviceInfo0003> {
        const r = new Uint8Array(16);
        r.set((await this.sendFeatureCommand(0)).subarray(0, 16));
        const u16 = (i: number) => (r[i] << 8) | r[i + 1];
        return {
            entityCount: r[0],
            unitId: ((r[1] << 24) | (r[2] << 16) | (r[3] << 8) | r[4]) >>> 0,
            transport: u16(5),
            pid1: u16(7),
            pid2: u16(9),
            pid3: u16(11),
            extendedModelId: r[13],
            capabilities: r[14],
        };
    }

    /** The model's product id on each transport (receiver slot, USB, Bluetooth), zeros left out. */
    async getModelPids(): Promise<number[]> {
        const info = await this.getDeviceInfo();
        return [info.pid1, info.pid2, info.pid3].filter((p) => p !== 0);
    }
}
