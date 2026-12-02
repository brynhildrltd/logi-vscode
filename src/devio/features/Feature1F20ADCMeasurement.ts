import { Publisher } from '../events';
import { Feature } from './Feature';

/** One ADC sample: a big-endian 16-bit measurement plus the status bits of byte 2. */
export interface ADCMeasurement {
    measurement: number;
    bit0: boolean;
    bit1: boolean;
    bit2: boolean;
    bit3: boolean;
}

/** ADC measurement: used as a battery voltage source. */
export class Feature1F20ADCMeasurement extends Feature {
    static readonly featureId = 0x1f20;

    readonly reportPublisher = new Publisher<Feature1F20ADCMeasurement.Report>();

    /** Function 0; `channel` must fit in the low nibble. */
    async getADCMeasurement(channel = 0): Promise<ADCMeasurement> {
        const r = await this.sendFeatureCommand(0, [channel & 0x0f]);
        Feature.requireLength(r, 3);
        return Feature1F20ADCMeasurement.decode(r);
    }

    override onFeatureReport(event: number, payload: Uint8Array): void {
        if (event !== 0 || payload.length < 4) {
            return;
        }
        const measurement = Feature1F20ADCMeasurement.decode(payload);
        this.reportPublisher.publish((s) => s.onStatusChange?.(measurement));
    }

    private static decode(r: Uint8Array): ADCMeasurement {
        return {
            measurement: (r[0] << 8) | r[1],
            bit0: (r[2] & 0x01) !== 0,
            bit1: (r[2] & 0x02) !== 0,
            bit2: (r[2] & 0x04) !== 0,
            bit3: (r[2] & 0x08) !== 0,
        };
    }
}

export namespace Feature1F20ADCMeasurement {
    export interface Report {
        onStatusChange(measurement: ADCMeasurement): void;
    }
}
