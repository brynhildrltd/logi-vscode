import { DevioError, DevioErrorCode } from '../DevioError';
import { Feature } from './Feature';

/** Device name and type. */
export class Feature0005DeviceNameType extends Feature {
    static readonly featureId = 0x0005;

    async getCount(): Promise<number> {
        const r = await this.sendFeatureCommand(0);
        Feature.requireLength(r, 1);
        return r[0];
    }

    async getDeviceName(): Promise<string> {
        const count = await this.getCount();
        const bytes: number[] = [];
        let charIndex = 0;
        while (charIndex < count) {
            const chunk = await this.sendFeatureCommand(1, [charIndex]);
            if (chunk.length === 0) {
                throw new DevioError(DevioErrorCode.NameTruncated);
            }
            bytes.push(...chunk);
            charIndex += chunk.length;
        }
        const name = bytes.slice(0, count);
        const nul = name.indexOf(0);
        return Buffer.from(nul >= 0 ? name.slice(0, nul) : name).toString('utf8');
    }

    async getDeviceType(): Promise<number> {
        const r = await this.sendFeatureCommand(2);
        Feature.requireLength(r, 1);
        return r[0];
    }
}
