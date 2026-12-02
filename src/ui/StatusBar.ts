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
    [DeviceType.CAMERA, 'device-camera'],
]);
const DEFAULT_ICON = 'circuit-board';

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
    /** Between the connection and the battery in the hover (an em space, which Markdown keeps). */
    gap: '   ',
    /** The status bar text when no device with a battery is connected. */
    noBatteryDevices: 'Logi',
    reading: '…',
};

/** From this percentage the hover's battery icon is full (three bars). */
const ICON_FULL = 67;

/**
 * One status bar item: the connected Logitech devices that have a battery, with their battery;
 * its hover lists every connected Logitech device, as G HUB's device list does.
 */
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
        const detected = StatusBar.detected(this.devices);
        const listed = detected.filter((d) => d.hasBattery === true);
        this.item.tooltip = detected.length === 0 ? STRINGS.connectDevices : StatusBar.hover(detected);
        if (listed.length === 0) {
            this.item.text = STRINGS.noBatteryDevices;
            this.item.backgroundColor = undefined;
            this.item.show();
            return;
        }
        this.item.text = listed.map((d) => StatusBar.segment(d)).join('  ');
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
     * Devices in the hover: connected devices, except virtual devices, sorted by type. Those
     * known to have a battery are also in the status bar. Unlike Options+, an inactive device
     * is not listed, so a device that moved to another transport (e.g. onto its cable) shows
     * once.
     */
    private static detected(devices: DeviceInfo[]): DeviceInfo[] {
        return devices
            .filter((d) => d.connected && d.deviceType !== DeviceType.VIRTUAL_DEVICE)
            .sort((a, b) => {
                const order = StatusBar.order(a) - StatusBar.order(b);
                return order !== 0 ? order : a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
            });
    }

    private static order(d: DeviceInfo): number {
        return TYPE_ORDER.get(d.deviceType) ?? OTHER_ORDER;
    }

    private static icon(d: DeviceInfo): string {
        return `$(${TYPE_ICONS.get(d.deviceType) ?? DEFAULT_ICON})`;
    }

    /**
     * The hover, laid out as G HUB's device list: per device its icon and name, then a line with
     * its connection (icon and name, `$(zap)` before it while charging) and its battery (icon and
     * `73%`); dividers between devices.
     */
    private static hover(devices: DeviceInfo[]): vscode.MarkdownString {
        const blocks = devices.map((d) => {
            // As G HUB: a plug for a cable, waves for a receiver, the bolt just left of it.
            const charging = d.hasBattery === true && d.battery?.charging ? '$(zap) ' : '';
            const icon = d.connection === 'USB' ? '$(plug)' : '$(lucide-wifi)';
            const connection = `${charging}${icon} ${d.connection}`;
            const details = [connection, StatusBar.batteryDetail(d)].filter((s) => s).join(STRINGS.gap);
            return `${StatusBar.icon(d)} **${escape(d.name)}**  \n${details}`;
        });
        return new vscode.MarkdownString(blocks.join('\n\n---\n\n'), true);
    }

    /** `<battery icon> 73%`; nothing without a battery, or when none is known (as G HUB). */
    private static batteryDetail(d: DeviceInfo): string {
        if (d.hasBattery !== true) {
            return '';
        }
        if (!d.battery) {
            return STRINGS.reading;
        }
        return [`$(${StatusBar.batteryIcon(d.battery)})`, StatusBar.valueText(d.battery)].filter((s) => s).join(' ');
    }

    /**
     * The level, charging or not (charging shows as `$(zap)` beside it): full from 67 %, medium,
     * low, critical (the status bar's tiers). Warning levels are percentages too (GOOD 50, GREAT 90).
     */
    private static batteryIcon(b: Battery): string {
        const level = b.percentage ?? b.level;
        if (level === undefined) {
            return 'lucide-battery';
        }
        const tier = StatusBar.levelTier(b);
        return tier === Tier.Critical
            ? 'lucide-battery-warning'
            : tier === Tier.Low
              ? 'lucide-battery-low'
              : level >= ICON_FULL
                ? 'lucide-battery-full'
                : 'lucide-battery-medium';
    }

    /** The icon, and the battery once it has been read. */
    private static segment(d: DeviceInfo): string {
        const icon = StatusBar.icon(d);
        if (!d.battery) {
            return icon;
        }
        return `${icon} ${StatusBar.value(d.battery)}`;
    }

    /** The status bar's value: `73%`, `GOOD` or `3.91V`, then `$(zap)` when charging. */
    private static value(b: Battery): string {
        return `${StatusBar.valueText(b)}${b.charging ? '$(zap)' : ''}`;
    }

    private static valueText(b: Battery): string {
        if (b.percentage !== undefined) {
            return `${Math.round(b.percentage)}%`;
        }
        if (b.level !== undefined) {
            return WarningLevel[b.level];
        }
        if (b.millivolts !== undefined) {
            return `${(b.millivolts / 1000).toFixed(2)}V`;
        }
        return '';
    }

    private static tier(d: DeviceInfo): Tier {
        return d.battery ? StatusBar.batteryTier(d.battery) : Tier.Ok;
    }

    /** The status bar's warning: none while charging. */
    private static batteryTier(b: Battery): Tier {
        return b.charging ? Tier.Ok : StatusBar.levelTier(b);
    }

    private static levelTier(b: Battery): Tier {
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

/** Text as literal Markdown: no formatting, dividers or theme icons from device names. */
function escape(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+\-.!|<>$~]/g, '\\$&');
}
