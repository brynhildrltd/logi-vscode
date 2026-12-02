import * as vscode from 'vscode';
import { DeviceInfo, WarningLevel, Battery } from '../battery/BatteryModel';
import { DeviceType } from '../battery/DevioHelper';

/** Icon per device type: codicons, or the Lucide glyphs contributed in package.json. */
const TYPE_ICONS: ReadonlyMap<DeviceType, string> = new Map([
    [DeviceType.KEYBOARD, 'keyboard'],
    [DeviceType.NUMPAD, 'keyboard'],
    [DeviceType.MOUSE, 'lucide-mouse'],
    [DeviceType.TRACKBALL, 'lucide-joystick'],
    [DeviceType.TOUCHPAD, 'lucide-touchpad'],
    [DeviceType.HEADSET, 'lucide-headset'],
    [DeviceType.MICROPHONE, 'lucide-mic'],
    [DeviceType.SPEAKER, 'lucide-speaker'],
]);
const DEFAULT_ICON = 'device-desktop';

/** Device list order: lower first, others 99, keyboards last; ties by id. */
const TYPE_ORDER: ReadonlyMap<DeviceType, number> = new Map([
    [DeviceType.DIAL, 1],
    [DeviceType.CONTEXTUAL_KEYS, 2],
    [DeviceType.MOUSE, 3],
    [DeviceType.TOUCHPAD, 4],
    [DeviceType.TRACKBALL, 5],
    [DeviceType.CAMERA, 6],
    [DeviceType.ILLUMINATION_LIGHT, 7],
    [DeviceType.HEADSET, 8],
    [DeviceType.PRESENTER, 9],
    [DeviceType.RECEIVER, 10],
    [DeviceType.KEYBOARD, 100],
]);
const OTHER_ORDER = 99;

/** Battery tiers by percentage: at least GOOD is fine, at least LOW is low, below is critical. */
const TIER_GOOD = 34;
const TIER_LOW = 11;

const enum Tier {
    Ok,
    Low,
    Critical,
}

const STRINGS = {
    connectDevices: 'CONNECT YOUR DEVICE(S)',
    charging: 'Charging',
    chargingPercentage: (n: number) => `Charging ${n}%`,
    percentage: (n: number) => `Battery level ${n}%`,
    full: 'Battery is full',
    good: 'Battery level is good',
    low: 'Battery level is low',
    critical: 'Battery level is critical',
};

/** One status bar item showing every Logitech device and its battery. */
export class StatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private started = false;
    private devices: DeviceInfo[] = [];

    constructor(command: string) {
        this.item = vscode.window.createStatusBarItem('logi-vscode.status', vscode.StatusBarAlignment.Right, 50);
        this.item.name = 'Logi Status';
        this.item.command = command;
    }

    /** The first enumeration has finished: the item appears. Until then nothing is shown. */
    markStarted(): void {
        this.started = true;
        this.render();
    }

    update(devices: DeviceInfo[]): void {
        this.devices = devices;
        this.render();
    }

    private render(): void {
        if (!this.started) {
            this.item.hide();
            return;
        }
        const listed = StatusBar.listed(this.devices);
        if (listed.length === 0) {
            this.item.text = '$(plug)';
            this.item.tooltip = STRINGS.connectDevices;
            this.item.backgroundColor = undefined;
            this.item.show();
            return;
        }
        this.item.text = listed.map((d) => StatusBar.segment(d)).join('  ');
        this.item.tooltip = listed.map((d) => `${d.name}: ${StatusBar.describe(d)}`).join('\n');
        const worst = Math.max(Tier.Ok, ...listed.map((d) => StatusBar.tier(d)));
        this.item.backgroundColor =
            worst === Tier.Critical
                ? new vscode.ThemeColor('statusBarItem.errorBackground')
                : worst === Tier.Low
                  ? new vscode.ThemeColor('statusBarItem.warningBackground')
                  : undefined;
        this.item.show();
    }

    /**
     * Devices that are listed: connected devices known to have a battery, except virtual
     * devices, sorted by type. Unlike Options+, an inactive device is not listed, so a
     * device that moved to another transport (e.g. onto its cable) shows once. A device
     * whose features could not be read (such as a webcam that rejects HID++ writes) is
     * not listed.
     */
    private static listed(devices: DeviceInfo[]): DeviceInfo[] {
        return devices
            .filter((d) => d.connected && d.hasBattery === true && d.deviceType !== DeviceType.VIRTUAL_DEVICE)
            .sort((a, b) => {
                const order = StatusBar.order(a) - StatusBar.order(b);
                return order !== 0 ? order : a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
            });
    }

    private static order(d: DeviceInfo): number {
        return TYPE_ORDER.get(d.deviceType) ?? OTHER_ORDER;
    }

    /** The icon, and the battery once it has been read. */
    private static segment(d: DeviceInfo): string {
        const icon = `$(${TYPE_ICONS.get(d.deviceType) ?? DEFAULT_ICON})`;
        if (!d.battery) {
            return icon;
        }
        return `${icon} ${StatusBar.value(d.battery)}`;
    }

    private static value(b: Battery): string {
        const charging = b.charging ? '$(zap)' : '';
        if (b.percentage !== undefined) {
            return `${Math.round(b.percentage)}%${charging}`;
        }
        if (b.level !== undefined) {
            return `${WarningLevel[b.level]}${charging}`;
        }
        if (b.millivolts !== undefined) {
            return `${(b.millivolts / 1000).toFixed(2)}V${charging}`;
        }
        return charging;
    }

    private static describe(d: DeviceInfo): string {
        const b = d.battery;
        if (!b) {
            return '';
        }
        if (b.percentage !== undefined) {
            const n = Math.round(b.percentage);
            const text = b.charging ? STRINGS.chargingPercentage(n) : STRINGS.percentage(n);
            // A percentage from a voltage is an estimate: show the reading it came from.
            return b.millivolts !== undefined ? `${text} (${(b.millivolts / 1000).toFixed(2)} V)` : text;
        }
        if (b.charging) {
            return STRINGS.charging;
        }
        if (b.level !== undefined) {
            return b.level >= WarningLevel.FULL
                ? STRINGS.full
                : b.level >= WarningLevel.GOOD
                  ? STRINGS.good
                  : b.level >= WarningLevel.LOW
                    ? STRINGS.low
                    : STRINGS.critical;
        }
        return b.millivolts !== undefined ? `${(b.millivolts / 1000).toFixed(2)} V` : '';
    }

    private static tier(d: DeviceInfo): Tier {
        const b = d.battery;
        if (!b || b.charging) {
            return Tier.Ok;
        }
        if (b.percentage !== undefined) {
            return b.percentage >= TIER_GOOD ? Tier.Ok : b.percentage >= TIER_LOW ? Tier.Low : Tier.Critical;
        }
        if (b.level !== undefined) {
            return b.level >= WarningLevel.GOOD ? Tier.Ok : b.level >= WarningLevel.LOW ? Tier.Low : Tier.Critical;
        }
        return Tier.Ok;
    }

    dispose(): void {
        this.item.dispose();
    }
}
