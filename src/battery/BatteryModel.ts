import { Publisher, Log, errorText } from '../devio/events';
import { Device } from '../devio/Device';
import { DeviceManager } from '../devio/DeviceManager';
import { UnifyingBus } from '../devio/UnifyingBus';
import { UnifyingDevice } from '../devio/hardware/UnifyingDevice';
import { Feature } from '../devio/features/Feature';
import { Feature0005DeviceNameType } from '../devio/features/Feature0005DeviceNameType';
import { Feature1000BatteryUnifiedLevelStatus, BatteryLevelStatus } from '../devio/features/Feature1000BatteryUnifiedLevelStatus';
import { Feature1001BatteryVoltage, BatteryVoltageInfo } from '../devio/features/Feature1001BatteryVoltage';
import { Feature1004UnifiedBattery, UnifiedBatteryStatus } from '../devio/features/Feature1004UnifiedBattery';
import { Feature1D4BWirelessStatus } from '../devio/features/Feature1D4BWirelessStatus';

/** Battery warning levels; the values are percentages. */
export enum WarningLevel {
    DEAD = 0,
    CRITICAL = 15,
    LOW = 30,
    GOOD = 50,
    GREAT = 90,
    FULL = 100,
}

/** Published battery state of one device. */
export interface Battery {
    deviceId: string;
    percentage?: number;
    charging: boolean;
    simpleBattery: boolean;
    criticalLevel: boolean;
    level?: WarningLevel;
    millivolts?: number;
}

export interface DeviceInfo {
    deviceId: string;
    name: string;
    /** Receiver name for a paired device, "direct" otherwise. */
    connection: string;
    connected: boolean;
    battery?: Battery;
}

export namespace BatteryModel {
    export interface Change {
        onChange(devices: DeviceInfo[]): void;
    }
}

interface Entry {
    device: Device;
    info: DeviceInfo;
    feature?: Feature;
    refreshing?: Promise<void>;
}

/** 0x1004 level index → warning level. */
const UNIFIED_LEVELS = [WarningLevel.CRITICAL, WarningLevel.LOW, WarningLevel.GOOD, WarningLevel.FULL];

/**
 * Follows every HID++ device, reads its name and battery, listens to battery
 * events, and publishes the resulting `Battery` per device.
 */
export class BatteryModel implements DeviceManager.ArrivalRemoval {
    readonly changePublisher = new Publisher<BatteryModel.Change>();
    private readonly entries = new Map<Device, Entry>();
    private readonly buses = new Map<string, UnifyingBus>();

    snapshot(): DeviceInfo[] {
        return [...this.entries.values()].map((e) => e.info);
    }

    onArrival(device: Device): void {
        if (device instanceof UnifyingBus) {
            this.buses.set(device.hardware.path, device);
            return;
        }
        const hardware = device.hardware;
        const bus = hardware instanceof UnifyingDevice ? this.buses.get(hardware.path.replace(/#\d+$/, '')) : undefined;
        const entry: Entry = {
            device,
            info: {
                deviceId: device.id,
                name: hardware.product ?? `Logitech device 0x${hardware.pid.toString(16).padStart(4, '0')}`,
                connection: bus ? bus.receiverKindName() : 'direct',
                connected: device.isConnected(),
            },
        };
        this.entries.set(device, entry);
        device.connectPublisher.subscribe({
            onConnect: () => {
                entry.info.connected = true;
                this.refresh(entry);
            },
            onDisconnect: () => {
                entry.info.connected = false;
                this.changed();
            },
        });
        if (entry.info.connected) {
            this.refresh(entry);
        }
        this.changed();
    }

    onRemoval(device: Device): void {
        if (device instanceof UnifyingBus) {
            this.buses.delete(device.hardware.path);
            return;
        }
        if (this.entries.delete(device)) {
            this.changed();
        }
    }

    /** Re-read every connected device. */
    refreshAll(): void {
        for (const entry of this.entries.values()) {
            if (entry.info.connected) {
                this.refresh(entry);
            }
        }
    }

    private refresh(entry: Entry): void {
        entry.refreshing ??= this.doRefresh(entry)
            .catch((e) => Log.info('battery', `${entry.info.deviceId}: ${errorText(e)}`))
            .finally(() => {
                entry.refreshing = undefined;
                this.changed();
            });
    }

    private async doRefresh(entry: Entry): Promise<void> {
        const device = entry.device;
        if (!entry.feature) {
            await this.discover(entry);
        }
        const feature = entry.feature;
        if (feature instanceof Feature1000BatteryUnifiedLevelStatus) {
            this.onBatteryLevelStatus(entry, await feature.getBatteryLevelStatus());
        } else if (feature instanceof Feature1004UnifiedBattery) {
            this.onUnifiedBatteryStatus(entry, await feature.getStatus());
        } else if (feature instanceof Feature1001BatteryVoltage) {
            this.onBatteryVoltage(entry, await feature.getBatteryInfo());
        } else {
            Log.info('battery', `${device.id}: no supported battery feature`);
        }
    }

    /** One-time per device: name, wireless status, and which battery feature to use. */
    private async discover(entry: Entry): Promise<void> {
        const device = entry.device;
        const nameFeature = await device.getFeature(Feature0005DeviceNameType);
        if (nameFeature) {
            entry.info.name = await nameFeature.getDeviceName();
        }
        const wireless = await device.getFeature(Feature1D4BWirelessStatus);
        wireless?.reportPublisher.subscribe({
            onWirelessStatusEvent: (reconnect, configNeeded, powerswitch) =>
                device.onWirelessStatusEvent(reconnect, configNeeded, powerswitch),
        });

        const unified = await device.getFeature(Feature1004UnifiedBattery);
        if (unified) {
            unified.batteryStatusPublisher.subscribe({ onBatteryStatus: (s) => this.publishChange(entry, () => this.onUnifiedBatteryStatus(entry, s)) });
            entry.feature = unified;
            return;
        }
        const levelStatus = await device.getFeature(Feature1000BatteryUnifiedLevelStatus);
        if (levelStatus) {
            levelStatus.reportPublisher.subscribe({ onBatteryLevelStatus: (s) => this.publishChange(entry, () => this.onBatteryLevelStatus(entry, s)) });
            entry.feature = levelStatus;
            return;
        }
        const voltage = await device.getFeature(Feature1001BatteryVoltage);
        if (voltage) {
            voltage.reportPublisher.subscribe({ onBatteryInfoChange: (i) => this.publishChange(entry, () => this.onBatteryVoltage(entry, i)) });
            entry.feature = voltage;
        }
    }

    private publishChange(entry: Entry, update: () => void): void {
        entry.info.connected = true;
        update();
        this.changed();
    }

    /** 0x1000: percentage, charging from the status, critical when there is no next level. */
    private onBatteryLevelStatus(entry: Entry, s: BatteryLevelStatus): void {
        if (s.batteryStatus === 9) {
            return;
        }
        entry.info.battery = {
            deviceId: entry.info.deviceId,
            percentage: s.batteryDischargeLevel,
            charging: (s.batteryStatus & 3) !== 0,
            simpleBattery: true,
            criticalLevel: s.batteryDischargeNextLevel === 0,
        };
    }

    /** 0x1004: level bucket, charging, critical at the lowest level. */
    private onUnifiedBatteryStatus(entry: Entry, s: UnifiedBatteryStatus): void {
        if (s.stateOfCharge === 4) {
            return;
        }
        entry.info.battery = {
            deviceId: entry.info.deviceId,
            charging: s.chargingStatus === 1,
            simpleBattery: true,
            criticalLevel: s.level === 0,
            level: s.level === undefined ? undefined : UNIFIED_LEVELS[s.level],
        };
    }

    /** 0x1001: voltage only (the voltage → percentage curves are per-device data that is not available). */
    private onBatteryVoltage(entry: Entry, i: BatteryVoltageInfo): void {
        entry.info.battery = {
            deviceId: entry.info.deviceId,
            charging: false,
            simpleBattery: false,
            criticalLevel: false,
            millivolts: i.millivolts,
        };
    }

    private changed(): void {
        const devices = this.snapshot();
        this.changePublisher.publish((s) => s.onChange?.(devices));
    }
}
