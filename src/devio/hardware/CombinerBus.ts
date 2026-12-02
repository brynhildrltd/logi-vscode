import { Publisher, Log } from '../events';
import { IHardwareBus } from './IHardwareBus';
import { IHardwareDevice } from './IHardwareDevice';
import { CombinerDevice } from './CombinerDevice';
import { HardwareDevice } from './HardwareDevice';

/**
 * Groups the HID collections of one physical device into one `CombinerDevice`.
 *
 * Collections that arrive in the same scan are collected first, then the
 * combined device is announced once. Unplugging any piece unplugs the
 * combined device.
 */
export class CombinerBus extends IHardwareBus implements IHardwareBus.PlugUnplug {

    private readonly devices = new Map<string, CombinerDevice>();
    private readonly unannounced = new Set<CombinerDevice>();
    private flushScheduled = false;

    constructor(bus: IHardwareBus) {
        super();
        bus.plugUnplugPublisher.subscribe(this);
    }

    onPlug(hardware: IHardwareDevice): void {
        if (!(hardware instanceof HardwareDevice)) {
            return;
        }
        const key = CombinerBus.physicalKey(hardware.path);
        const existing = this.devices.get(key);
        if (existing) {
            existing.addPiece(hardware);
            return;
        }
        const device = new CombinerDevice(key, hardware);
        this.devices.set(key, device);
        this.unannounced.add(device);
        if (!this.flushScheduled) {
            this.flushScheduled = true;
            setImmediate(() => this.flush());
        }
    }

    onUnplug(hardware: IHardwareDevice): void {
        for (const [key, device] of this.devices) {
            if (hardware instanceof HardwareDevice && device.hasPiece(hardware)) {
                this.devices.delete(key);
                const announced = !this.unannounced.delete(device);
                Log.info('-hid-', `producing unPlug event for combined device ${key}`);
                void device.close();
                if (announced) {
                    this.plugUnplugPublisher.publish((s) => s.onUnplug?.(device));
                }
            }
        }
    }

    private flush(): void {
        this.flushScheduled = false;
        const ready = [...this.unannounced];
        this.unannounced.clear();
        for (const device of ready) {
            this.plugUnplugPublisher.publish((s) => s.onPlug?.(device));
        }
    }

    /**
     * Identity of the physical device behind a collection path.
     * Windows gives each collection its own path (`…&col01#…&0000#{guid}`,
     * `…&col02#…&0001#{guid}`); strip the collection parts. macOS paths are
     * already shared by all collections of a device.
     */
    static physicalKey(path: string): string {
        return path
            .toLowerCase()
            .replace(/&col[0-9a-f]+/, '')
            .replace(/&[0-9a-f]{4}(#\{[^}]*\})$/, '$1');
    }
}
