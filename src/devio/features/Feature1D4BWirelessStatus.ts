import { Publisher } from '../events';
import { Feature } from './Feature';

export namespace Feature1D4BWirelessStatus {
    export interface Report {
        onWirelessStatusEvent(reconnect: boolean, configNeeded: boolean, powerswitch: boolean): void;
    }
}

/** Wireless status: tells the host the device reconnected and may need configuration. */
export class Feature1D4BWirelessStatus extends Feature {
    static readonly featureId = 0x1d4b;

    readonly reportPublisher = new Publisher<Feature1D4BWirelessStatus.Report>();

    override onFeatureReport(_event: number, payload: Uint8Array): void {
        if (payload.length < 3) {
            return;
        }
        const reconnect = payload[0] === 1;
        const configNeeded = payload[1] === 1;
        const powerswitch = payload[2] === 1;
        this.reportPublisher.publish((s) => s.onWirelessStatusEvent?.(reconnect, configNeeded, powerswitch));
    }
}
