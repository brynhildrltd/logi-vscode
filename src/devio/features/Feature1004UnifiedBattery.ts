import { Publisher } from '../events';
import { Feature } from './Feature';

/**
 * Status tuple of the unified battery feature. Positions follow the wire:
 * `stateOfCharge` = byte 0, `level` = index of the lowest set bit of byte 1,
 * `chargingStatus` = byte 2 & 7; the remaining fields are kept raw.
 */
export interface UnifiedBatteryStatus {
    stateOfCharge: number;
    /** 0…3, or undefined when the device reported no level bit (status getter only). */
    level: number | undefined;
    chargingStatus: number;
    field3: number;
    field4: number;
    field5: number;
}

export interface UnifiedBatteryCapabilities {
    field0: number;
    field1: number;
    field2: number;
}

export namespace Feature1004UnifiedBattery {
    export interface BatteryStatus {
        onBatteryStatus(status: UnifiedBatteryStatus): void;
    }
}

/** Unified battery: level buckets plus state of charge and charging status. */
export class Feature1004UnifiedBattery extends Feature {
    static readonly featureId = 0x1004;

    readonly batteryStatusPublisher = new Publisher<Feature1004UnifiedBattery.BatteryStatus>();

    async getCapabilities(): Promise<UnifiedBatteryCapabilities> {
        const r = await this.sendFeatureCommand(0);
        Feature.requireLength(r, this.version >= 3 ? 3 : 2);
        return { field0: r[0], field1: r[1], field2: this.version >= 3 ? r[2] : 0 };
    }

    async getStatus(): Promise<UnifiedBatteryStatus> {
        const r = await this.sendFeatureCommand(1);
        Feature.requireLength(r, this.version <= 3 ? 4 : this.version === 4 ? 5 : 6);
        let level: number | undefined;
        for (let bit = 0; bit < 4; bit++) {
            if (r[1] & (1 << bit)) {
                level = bit;
                break;
            }
        }
        return {
            stateOfCharge: r[0],
            level,
            chargingStatus: r[2],
            field3: r[3],
            field4: this.version >= 4 ? r[4] : 0,
            field5: this.version >= 5 ? r[5] : 0,
        };
    }

    override onFeatureReport(event: number, payload: Uint8Array): void {
        if (event !== 0) {
            return;
        }
        const p = new Uint8Array(6);
        p.set(payload.subarray(0, 6));
        const level = p[1] & 0x01 ? 0 : p[1] & 0x02 ? 1 : p[1] & 0x04 ? 2 : 3;
        const status: UnifiedBatteryStatus = {
            stateOfCharge: p[0],
            level,
            chargingStatus: p[2] & 7,
            field3: p[3] & 7,
            field4: p[4] & 1,
            field5: p[5] & 1,
        };
        this.batteryStatusPublisher.publish((s) => s.onBatteryStatus?.(status));
    }
}
