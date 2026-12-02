import { Publisher } from '../events';
import { IHardwareDevice } from './IHardwareDevice';

/** A source of hardware devices that come and go. */
export abstract class IHardwareBus {
    readonly plugUnplugPublisher = new Publisher<IHardwareBus.PlugUnplug>();
}

export namespace IHardwareBus {
    export interface PlugUnplug {
        onPlug(device: IHardwareDevice): void;
        onUnplug(device: IHardwareDevice): void;
    }
}
