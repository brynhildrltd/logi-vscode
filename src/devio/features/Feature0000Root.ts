import type { SendOptions } from '../Device';
import { DevioError, DevioErrorCode } from '../DevioError';
import { rand } from '../Timer';
import { Feature } from './Feature';

export interface GetFeatureResult {
    index: number;
    obsolete: boolean;
    hidden: boolean;
    engineering: boolean;
    profile: boolean;
    version: number;
}

export interface GetProtocolVersionResult {
    protocol: number;
    targetsw: number;
    pingReceived: number;
}

/** IRoot, always at feature index 0. */
export class Feature0000Root extends Feature {
    static readonly featureId = 0x0000;

    async getFeature(featureId: number): Promise<GetFeatureResult> {
        const r = padded(await this.sendFeatureCommand(0, [featureId >> 8, featureId & 0xff]), 3);
        return {
            index: r[0],
            obsolete: (r[1] & 0x80) !== 0,
            hidden: (r[1] & 0x40) !== 0,
            engineering: (r[1] & 0x20) !== 0,
            profile: (r[1] & 0x10) !== 0,
            version: r[2],
        };
    }

    /** The ping: the reply must echo the ping byte. */
    async getProtocolVersion(ping = Feature0000Root.newPing()): Promise<GetProtocolVersionResult> {
        const r = await this.sendFeatureCommand(1, [0, 0, ping], [2]);
        Feature.requireLength(r, 3);
        if (r[2] !== ping) {
            throw new DevioError(DevioErrorCode.PingDidNotMatch);
        }
        return { protocol: r[0], targetsw: r[1], pingReceived: r[2] };
    }

    /** Packet and options of a ping, for sending below the retry layer. */
    buildPing(ping = Feature0000Root.newPing()): [Uint8Array, SendOptions] {
        return [this.buildFeatureCommand(1, [0, 0, ping]), { usesSwid: true, echo: [2] }];
    }

    static newPing(): number {
        return 0x10 + (rand() % 0xf0);
    }
}

function padded(data: Uint8Array, length: number): Uint8Array {
    if (data.length >= length) {
        return data;
    }
    const out = new Uint8Array(length);
    out.set(data);
    return out;
}
