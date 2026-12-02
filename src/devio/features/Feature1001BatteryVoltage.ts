import { Publisher } from '../events';
import { Feature } from './Feature';

/** Battery voltage sample: millivolts plus the flag bits of byte 2. */
export interface BatteryVoltageInfo {
    millivolts: number;
    flagBit7: boolean;
    flagBit4: boolean;
    flagBit3: boolean;
    flagLow3: number;
}

export namespace Feature1001BatteryVoltage {
    export interface Report {
        onBatteryInfoChange(info: BatteryVoltageInfo): void;
    }
}

/** Battery voltage. */
export class Feature1001BatteryVoltage extends Feature {
    static readonly featureId = 0x1001;

    readonly reportPublisher = new Publisher<Feature1001BatteryVoltage.Report>();

    async getBatteryInfo(): Promise<BatteryVoltageInfo> {
        const r = await this.sendFeatureCommand(0);
        Feature.requireLength(r, 3);
        return Feature1001BatteryVoltage.decode(r);
    }

    override onFeatureReport(event: number, payload: Uint8Array): void {
        if (event !== 0 || payload.length < 4) {
            return;
        }
        const info = Feature1001BatteryVoltage.decode(payload);
        this.reportPublisher.publish((s) => s.onBatteryInfoChange?.(info));
    }

    private static decode(r: Uint8Array): BatteryVoltageInfo {
        return {
            millivolts: (r[0] << 8) | r[1],
            flagBit7: (r[2] & 0x80) !== 0,
            flagBit4: (r[2] & 0x10) !== 0,
            flagBit3: (r[2] & 0x08) !== 0,
            flagLow3: r[2] & 0x07,
        };
    }
}
