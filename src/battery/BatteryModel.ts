import { Publisher, Log, errorText } from '../devio/events';
import { Device } from '../devio/Device';
import { DeviceManager } from '../devio/DeviceManager';
import { UnifyingBus } from '../devio/UnifyingBus';
import { UnifyingDevice } from '../devio/hardware/UnifyingDevice';
import { Feature } from '../devio/features/Feature';
import { Timer } from '../devio/Timer';
import { Feature0005DeviceNameType } from '../devio/features/Feature0005DeviceNameType';
import { Feature1000BatteryUnifiedLevelStatus, BatteryLevelStatus } from '../devio/features/Feature1000BatteryUnifiedLevelStatus';
import { Feature1001BatteryVoltage, BatteryVoltageInfo } from '../devio/features/Feature1001BatteryVoltage';
import { Feature1004UnifiedBattery, UnifiedBatteryStatus } from '../devio/features/Feature1004UnifiedBattery';
import { Feature1D4BWirelessStatus } from '../devio/features/Feature1D4BWirelessStatus';
import { Feature1F20ADCMeasurement, ADCMeasurement } from '../devio/features/Feature1F20ADCMeasurement';
import { DeviceType, devType } from './DevioHelper';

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
    deviceType: DeviceType;
    connected: boolean;
    /** Whether the device has a battery feature; undefined until its features have been read. */
    hasBattery?: boolean;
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
    discovered: boolean;
    features: Feature[];
    pollTimer: Timer;
    refreshing?: Promise<void>;
}

/** Voltage-based batteries are sampled on this period while connected. */
const VOLTAGE_POLL_MS = 60_000;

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
        const bus = this.busOf(device);
        const entry: Entry = {
            device,
            info: {
                deviceId: device.id,
                name: hardware.product ?? `Logitech device 0x${hardware.pid.toString(16).padStart(4, '0')}`,
                connection: bus ? bus.receiverKindName() : 'direct',
                deviceType: DeviceType.INVALID_TYPE,
                connected: device.isConnected(),
            },
            discovered: false,
            features: [],
            pollTimer: new Timer(),
        };
        entry.pollTimer.timerEventPublisher.subscribe({ onTimer: () => this.refresh(entry) });
        this.entries.set(device, entry);
        device.connectPublisher.subscribe({
            onConnect: () => {
                entry.info.connected = true;
                this.refresh(entry);
            },
            onDisconnect: () => {
                entry.info.connected = false;
                entry.pollTimer.stop();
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
        this.entries.get(device)?.pollTimer.stop();
        if (this.entries.delete(device)) {
            this.changed();
        }
    }

    /** Re-read every connected device. */
    /** Re-reads every connected device; settles when all reads have finished. */
    async refreshAll(): Promise<void> {
        const pending: Promise<void>[] = [];
        for (const entry of this.entries.values()) {
            if (entry.info.connected) {
                pending.push(this.refresh(entry));
            }
        }
        await Promise.all(pending);
    }

    private refresh(entry: Entry): Promise<void> {
        return entry.refreshing ??= this.doRefresh(entry)
            .catch((e) => Log.info('battery', `${entry.info.deviceId}: ${errorText(e)}`))
            .finally(() => {
                entry.refreshing = undefined;
                this.changed();
            });
    }

    /** Read every battery feature of the device. */
    private async doRefresh(entry: Entry): Promise<void> {
        if (!entry.discovered) {
            await this.discover(entry);
        }
        if (entry.features.length === 0) {
            Log.info('battery', `${entry.device.id}: no supported battery feature`);
        }
        for (const feature of entry.features) {
            if (feature instanceof Feature1000BatteryUnifiedLevelStatus) {
                this.onBatteryLevelStatus(entry, await feature.getBatteryLevelStatus());
            } else if (feature instanceof Feature1004UnifiedBattery) {
                this.onUnifiedBatteryStatus(entry, await feature.getStatus(), 'get');
            } else if (feature instanceof Feature1001BatteryVoltage) {
                this.onBatteryVoltage(entry, await feature.getBatteryInfo());
                entry.pollTimer.start(VOLTAGE_POLL_MS);
            } else if (feature instanceof Feature1F20ADCMeasurement) {
                this.onADCMeasurement(entry, await feature.getADCMeasurement(0));
                entry.pollTimer.start(VOLTAGE_POLL_MS);
            }
        }
    }

    /** Once per device: name, wireless status, and every battery feature it has. */
    private async discover(entry: Entry): Promise<void> {
        const device = entry.device;
        const nameFeature = await device.getFeature(Feature0005DeviceNameType);
        if (nameFeature) {
            entry.info.name = await nameFeature.getDeviceName();
        }
        try {
            entry.info.deviceType = await devType(device, this.busOf(device));
        } catch (e) {
            Log.info('battery', `${device.id}: device type unavailable: ${errorText(e)}`);
        }
        const wireless = await device.getFeature(Feature1D4BWirelessStatus);
        wireless?.reportPublisher.subscribe({
            onWirelessStatusEvent: (reconnect, configNeeded, powerswitch) =>
                device.onWirelessStatusEvent(reconnect, configNeeded, powerswitch),
        });

        const levelStatus = await device.getFeature(Feature1000BatteryUnifiedLevelStatus);
        if (levelStatus) {
            levelStatus.reportPublisher.subscribe({
                onBatteryLevelStatus: (s) => this.publishChange(entry, () => this.onBatteryLevelStatus(entry, s)),
            });
            entry.features.push(levelStatus);
        }
        const unified = await device.getFeature(Feature1004UnifiedBattery);
        if (unified) {
            unified.batteryStatusPublisher.subscribe({
                onBatteryStatus: (s) => this.publishChange(entry, () => this.onUnifiedBatteryStatus(entry, s, 'event')),
            });
            entry.features.push(unified);
        }
        const voltage = await device.getFeature(Feature1001BatteryVoltage);
        if (voltage) {
            voltage.reportPublisher.subscribe({
                onBatteryInfoChange: (i) => this.publishChange(entry, () => this.onBatteryVoltage(entry, i)),
            });
            entry.features.push(voltage);
        }
        const adc = await device.getFeature(Feature1F20ADCMeasurement);
        if (adc) {
            adc.reportPublisher.subscribe({
                onStatusChange: (m) => this.publishChange(entry, () => this.onADCMeasurement(entry, m)),
            });
            entry.features.push(adc);
        }
        entry.info.hasBattery = entry.features.length > 0;
        entry.discovered = true;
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

    /**
     * 0x1004: percentage is the state of charge; level bucket, charging, critical at the lowest level.
     * An event with state of charge 4, or a read with charging status 4, is not published.
     */
    private onUnifiedBatteryStatus(entry: Entry, s: UnifiedBatteryStatus, source: 'event' | 'get'): void {
        if ((source === 'event' ? s.stateOfCharge : s.chargingStatus) === 4) {
            return;
        }
        entry.info.battery = {
            deviceId: entry.info.deviceId,
            percentage: s.stateOfCharge,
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

    /** 0x1F20: the measurement is a voltage in millivolts, handled like 0x1001. */
    private onADCMeasurement(entry: Entry, m: ADCMeasurement): void {
        entry.info.battery = {
            deviceId: entry.info.deviceId,
            charging: false,
            simpleBattery: false,
            criticalLevel: false,
            millivolts: m.measurement,
        };
    }

    private busOf(device: Device): UnifyingBus | undefined {
        const hardware = device.hardware;
        return hardware instanceof UnifyingDevice ? this.buses.get(hardware.path.replace(/#\d+$/, '')) : undefined;
    }

    private changed(): void {
        const devices = this.snapshot();
        this.changePublisher.publish((s) => s.onChange?.(devices));
    }
}
