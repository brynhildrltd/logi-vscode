import { Publisher, Log, errorText } from './events';
import { Device } from './Device';
import { IHardwareBus } from './hardware/IHardwareBus';
import { IHardwareDevice } from './hardware/IHardwareDevice';
import { UnifyingDevice } from './hardware/UnifyingDevice';
import { UnifyingBus, RECEIVER_MAX_DEVICES } from './UnifyingBus';
import { rand } from './Timer';

export namespace DeviceManager {
    export interface ArrivalRemoval {
        onArrival(device: Device): void;
        onRemoval(device: Device): void;
    }
}

/**
 * Turns hardware devices into HID++ devices: a receiver becomes a
 * `UnifyingBus` (whose paired devices arrive as further hardware devices),
 * anything else a `Device`.
 */
export class DeviceManager implements IHardwareBus.PlugUnplug {
    readonly arrivalRemovalPublisher = new Publisher<DeviceManager.ArrivalRemoval>();

    /** Software id shared by new devices: random in 10…14. */
    private swid = (rand() % 5) + 10;
    private readonly devices = new Map<IHardwareDevice, Device>();
    private readonly unplugged = new Set<IHardwareDevice>();

    constructor(bus: IHardwareBus) {
        bus.plugUnplugPublisher.subscribe(this);
    }

    getSwid(): number {
        return this.swid;
    }

    setSwid(value: number): void {
        this.swid = value >= 1 && value <= 15 ? value : (rand() % 5) + 10;
    }

    getDevices(): Device[] {
        return [...this.devices.values()];
    }

    onPlug(hardware: IHardwareDevice): void {
        this.unplugged.delete(hardware);
        this.makeDevice(hardware).catch((e) => Log.error('devio', `making device for ${hardware.path} failed: ${errorText(e)}`));
    }

    onUnplug(hardware: IHardwareDevice): void {
        this.unplugged.add(hardware);
        const device = this.devices.get(hardware);
        if (!device) {
            return;
        }
        this.devices.delete(hardware);
        device.dispose(); // a bus unplugs its children first
        this.arrivalRemovalPublisher.publish((s) => s.onRemoval?.(device));
        void hardware.close();
    }

    private async makeDevice(hardware: IHardwareDevice): Promise<void> {
        const maxDevices = hardware instanceof UnifyingDevice ? undefined : RECEIVER_MAX_DEVICES.get(hardware.pid);
        await hardware.open();
        if (this.unplugged.has(hardware)) {
            return;
        }
        let device: Device;
        if (maxDevices !== undefined) {
            Log.info('devio', `making a unifying bus for ${hardware.path} (maxDevices=${maxDevices})`);
            const bus = new UnifyingBus(hardware, this.swid, maxDevices);
            bus.plugUnplugPublisher.subscribe(this);
            device = bus;
        } else {
            Log.info('devio', `making a device for ${hardware.path}`);
            device = new Device(hardware, this.swid);
        }
        this.devices.set(hardware, device);
        this.arrivalRemovalPublisher.publish((s) => s.onArrival?.(device));
        if (device instanceof UnifyingBus) {
            await device.start();
        }
    }

    dispose(): void {
        for (const hardware of [...this.devices.keys()]) {
            this.onUnplug(hardware);
        }
    }
}
