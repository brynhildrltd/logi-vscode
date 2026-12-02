import { Publisher } from '../events';
import { Feature } from './Feature';

export interface BatteryLevelStatus {
    batteryDischargeLevel: number;
    batteryDischargeNextLevel: number;
    batteryStatus: number;
}

export interface BatteryCapability {
    numberOfLevels: number;
    flags: number;
    nominalBatteryLife: number;
    batteryCriticalLevel: number;
}

export namespace Feature1000BatteryUnifiedLevelStatus {
    export interface Report {
        onBatteryLevelStatus(status: BatteryLevelStatus): void;
    }
}

/** Battery level as a percentage with discharge status. */
export class Feature1000BatteryUnifiedLevelStatus extends Feature {
    static readonly featureId = 0x1000;

    readonly reportPublisher = new Publisher<Feature1000BatteryUnifiedLevelStatus.Report>();

    async getBatteryLevelStatus(): Promise<BatteryLevelStatus> {
        const r = await this.sendFeatureCommand(0);
        Feature.requireLength(r, 3);
        return Feature1000BatteryUnifiedLevelStatus.decodeLevelStatus(r);
    }

    async getBatteryCapability(): Promise<BatteryCapability> {
        const r = await this.sendFeatureCommand(1);
        Feature.requireLength(r, 5);
        return {
            numberOfLevels: r[0],
            flags: r[1],
            nominalBatteryLife: (r[2] << 8) | r[3],
            batteryCriticalLevel: r[4],
        };
    }

    override onFeatureReport(_event: number, payload: Uint8Array): void {
        if (payload.length < 3) {
            return;
        }
        const status = Feature1000BatteryUnifiedLevelStatus.decodeLevelStatus(payload);
        this.reportPublisher.publish((s) => s.onBatteryLevelStatus?.(status));
    }

    private static decodeLevelStatus(r: Uint8Array): BatteryLevelStatus {
        return { batteryDischargeLevel: r[0], batteryDischargeNextLevel: r[1], batteryStatus: r[2] };
    }
}
