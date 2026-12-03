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
import { Feature0003FirmwareInfo } from '../devio/features/Feature0003FirmwareInfo';
import { DeviceType, devType, usbProductType } from './DevioHelper';
import { CurveCatalog } from './curves/CurveCatalog';
import { ChargeState } from './curves/PowerModel';
import { BatteryGauge, ReadingStore } from './curves/BatteryGauge';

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
    /**
     * How it is connected, as G HUB names it: `USB` for a direct device; for a paired one its
     * receiver: `LIGHTSPEED`, `BOLT`, `UNIFYING` or `RECEIVER`.
     */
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
    /** The last 0x1001/0x1F20 sample and its percentage, if any (fed to the gauge when it arrives). */
    voltage?: { millivolts: number; state: ChargeState; percentage?: number };
    /** Turns the voltage into a percentage with the device's G HUB power model, once found. */
    gauge?: BatteryGauge;
    curveRequested?: boolean;
    /** The power model lookup is under way: no value is shown yet, rather than volts before the percentage. */
    curvePending?: boolean;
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
    /** One gauge per physical device, shared by its interfaces (receiver and cable). */
    private readonly gauges = new Map<string, BatteryGauge>();

    /**
     * `curves` turns voltages into percentages; without it voltage-only devices show volts.
     * `readings` keeps each device's last percentage across sessions, as G HUB does.
     */
    constructor(
        private readonly curves?: CurveCatalog,
        private readonly readings?: ReadingStore,
    ) {}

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
                connection: bus ? bus.connectionName() : 'USB',
                deviceType: bus ? DeviceType.INVALID_TYPE : usbProductType(hardware.pid),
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
                entry.gauge?.resume(Date.now());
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
            const type = await devType(device, this.busOf(device));
            if (type !== DeviceType.INVALID_TYPE) {
                entry.info.deviceType = type;
            }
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
        if (voltage || adc) {
            this.requestPowerModel(entry);
        }
    }

    /**
     * Look up the device's power model by its product ids: this interface's, and the model's on
     * every transport (0x0003), since a model file names only one of them. Until the lookup ends
     * the device shows no value (as before its first reading); without a model, its voltage.
     */
    private requestPowerModel(entry: Entry): void {
        const curves = this.curves;
        if (!curves || entry.curveRequested) {
            return;
        }
        entry.curveRequested = true;
        entry.curvePending = true;
        const device = entry.device;
        const settle = (): void => {
            entry.curvePending = false;
            entry.info.battery = this.voltageBattery(entry);
            this.changed();
        };
        void (async () => {
            const started = Date.now();
            const pids = [device.hardware.pid];
            // The physical device: its model and unit id are the same on every interface.
            let key = device.id;
            try {
                const firmware = await device.getFeature(Feature0003FirmwareInfo);
                if (firmware) {
                    const info = await firmware.getDeviceInfo();
                    const modelPids = [info.pid1, info.pid2, info.pid3].filter((p) => p !== 0);
                    pids.push(...modelPids);
                    if (info.unitId !== 0) {
                        key = `${hex4(modelPids[0] ?? device.hardware.pid)}-${info.unitId.toString(16).padStart(8, '0')}`;
                    }
                }
            } catch (e) {
                Log.debug('curves', `${device.id}: model product ids unavailable: ${errorText(e)}`);
            }
            const identified = Date.now();
            const model = await curves.find(pids);
            const hexPids = [...new Set(pids)].map(hex4).join(', ');
            const timing = `ids ${identified - started} ms, curves ${Date.now() - identified} ms`;
            Log.info('curves', `${device.id} (${hexPids}): ${model ? `power model 0x${hex4(model.pid)}` : 'no power model, showing volts'} (${timing})`);
            if (!model) {
                settle();
                return;
            }
            const now = Date.now();
            let gauge = this.gauges.get(key);
            if (gauge) {
                gauge.resume(now);
            } else {
                gauge = new BatteryGauge(model, entry.info.name, this.readings?.get(key), (r) => this.readings?.set(key, r), now);
                this.gauges.set(key, gauge);
            }
            entry.gauge = gauge;
            const v = entry.voltage;
            if (v) {
                v.percentage = gauge.sample(v.millivolts, v.state, now);
            }
            settle();
        })().catch((e) => {
            entry.curveRequested = false;
            Log.info('curves', `${device.id}: ${errorText(e)}`);
            settle();
        });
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

    /** 0x1001: a voltage; the percentage comes from the device's G HUB power model when there is one (§5.6.3). */
    private onBatteryVoltage(entry: Entry, i: BatteryVoltageInfo): void {
        // Bit 7: external power; then bits 0-2: 0 charging, 1 full, 2 not charging (Linux, Solaar;
        // Options+ forces 100 % on low3 == 1). Seen on a G Pro Wireless on its cable: 0x80.
        const state: ChargeState = !i.flagBit7 ? 'discharging' : i.flagLow3 === 0 ? 'charging' : i.flagLow3 === 1 ? 'full' : 'discharging';
        this.onVoltage(entry, i.millivolts, state);
    }

    /** 0x1F20: the measurement is a voltage in millivolts, handled like 0x1001. */
    private onADCMeasurement(entry: Entry, m: ADCMeasurement): void {
        // Flags: 0x01 discharging, 0x03 charging, 0x07 full, 0x0F unknown (Linux).
        const flags = (m.bit0 ? 1 : 0) | (m.bit1 ? 2 : 0) | (m.bit2 ? 4 : 0) | (m.bit3 ? 8 : 0);
        const state: ChargeState = flags === 0x03 ? 'charging' : flags === 0x07 ? 'full' : 'discharging';
        this.onVoltage(entry, m.measurement, state);
    }

    private onVoltage(entry: Entry, millivolts: number, state: ChargeState): void {
        Log.debug('battery', `${entry.device.id}: ${millivolts} mV ${state}`);
        entry.voltage = { millivolts, state, percentage: entry.gauge?.sample(millivolts, state, Date.now()) };
        entry.info.battery = this.voltageBattery(entry);
    }

    /**
     * A voltage sample as a `Battery`: the gauge's percentage when there is one (100 when full);
     * none while the power model is being looked up.
     */
    private voltageBattery(entry: Entry): Battery | undefined {
        const v = entry.voltage;
        if (!v || entry.curvePending) {
            return undefined;
        }
        const percentage = v.percentage ?? (v.state === 'full' ? 100 : undefined);
        return {
            deviceId: entry.info.deviceId,
            percentage,
            charging: v.state === 'charging',
            simpleBattery: false,
            criticalLevel: false,
            millivolts: v.millivolts,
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

function hex4(pid: number): string {
    return pid.toString(16).padStart(4, '0');
}
