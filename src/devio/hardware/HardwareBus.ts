import * as HID from 'node-hid';
import { Publisher, Log, errorText } from '../events';
import { Timer } from '../Timer';
import { IHardwareBus } from './IHardwareBus';
import { HardwareDevice } from './HardwareDevice';

export const LOGITECH_VID = 0x046d;
export const HIDPP_USAGE_PAGE = 0xff00;

/**
 * Source of HID++ collections that come and go.
 *
 * hidapi has no hot-plug notification, so the bus
 * re-enumerates on a timer and publishes `onPlug` / `onUnplug` for the
 * collections that appeared or disappeared since the previous scan.
 */
export class HardwareBus extends IHardwareBus {

    private readonly devices = new Map<string, HardwareDevice>();
    private readonly scanTimer = new Timer();
    private scanning = false;

    constructor(private readonly scanIntervalMs: number) {
        super();
        this.scanTimer.timerEventPublisher.subscribe({ onTimer: () => void this.scan() });
    }

    start(): Promise<void> {
        this.scanTimer.start(this.scanIntervalMs, true);
        return this.scan();
    }

    async scan(): Promise<void> {
        if (this.scanning) {
            return;
        }
        this.scanning = true;
        try {
            const found = new Map<string, HID.Device>();
            for (const info of await HID.devicesAsync()) {
                if (HardwareBus.isHidppCollection(info)) {
                    found.set(HardwareBus.key(info), info);
                }
            }
            for (const [key, device] of [...this.devices]) {
                if (!found.has(key)) {
                    this.devices.delete(key);
                    Log.info('-hid-', `remove HID interface, path=${device.path}`);
                    this.plugUnplugPublisher.publish((s) => s.onUnplug?.(device));
                }
            }
            for (const [key, info] of found) {
                if (!this.devices.has(key)) {
                    const device = new HardwareDevice(info);
                    this.devices.set(key, device);
                    Log.info('-hid-', `arrive HID interface, path=${device.path}`);
                    this.plugUnplugPublisher.publish((s) => s.onPlug?.(device));
                }
            }
        } catch (e) {
            Log.error('-hid-', `enumeration failed: ${errorText(e)}`);
        } finally {
            this.scanning = false;
        }
    }

    /** Forget a collection so the next scan reports it again (used after a failed open). */
    forget(device: HardwareDevice): void {
        for (const [key, d] of this.devices) {
            if (d === device) {
                this.devices.delete(key);
            }
        }
    }

    dispose(): void {
        this.scanTimer.stop();
        for (const device of this.devices.values()) {
            this.plugUnplugPublisher.publish((s) => s.onUnplug?.(device));
        }
        this.devices.clear();
    }

    /**
     * Logitech VID, non-zero PID, vendor usage page 0xFF00, usage 1 or 2.
     * (The input/output report length comparison cannot be made: node-hid does not report them.)
     */
    static isHidppCollection(info: HID.Device): boolean {
        return (
            info.vendorId === LOGITECH_VID &&
            info.productId !== 0 &&
            info.usagePage === HIDPP_USAGE_PAGE &&
            (info.usage === 0x0001 || info.usage === 0x0002) &&
            !!info.path
        );
    }

    private static key(info: HID.Device): string {
        return `${info.path}|${info.usagePage}|${info.usage}`;
    }
}
