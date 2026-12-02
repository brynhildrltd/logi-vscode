import * as vscode from 'vscode';
import { DeviceInfo, WarningLevel, Battery } from '../battery/BatteryModel';
import { DeviceType } from '../battery/DevioHelper';

/** Icon per device type: codicons, or the Lucide glyphs contributed in package.json. */
const TYPE_ICONS: ReadonlyMap<DeviceType, string> = new Map([
    [DeviceType.KEYBOARD, 'keyboard'],
    [DeviceType.NUMPAD, 'keyboard'],
    [DeviceType.MOUSE, 'logi-mouse'],
    [DeviceType.TRACKBALL, 'logi-joystick'],
    [DeviceType.TOUCHPAD, 'logi-touchpad'],
    [DeviceType.HEADSET, 'logi-headset'],
    [DeviceType.MICROPHONE, 'logi-headset'],
    [DeviceType.SPEAKER, 'logi-speaker'],
]);
const DEFAULT_ICON = 'device-desktop';
const SPINNER = '$(sync~spin)';

/** One status bar item showing the battery of every connected Logitech device. */
export class StatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private started = false;
    private refreshing = false;
    private devices: DeviceInfo[] = [];

    constructor(command: string) {
        this.item = vscode.window.createStatusBarItem('logi-vscode.status', vscode.StatusBarAlignment.Right, 100);
        this.item.name = 'Logi Status';
        this.item.command = command;
        this.item.text = `${SPINNER} logi`;
        this.item.tooltip = 'Looking for Logitech devices…';
        this.item.show();
    }

    markStarted(): void {
        this.started = true;
        this.render();
    }

    /** Shows the spinner after the battery values while a refresh runs. */
    setRefreshing(refreshing: boolean): void {
        this.refreshing = refreshing;
        this.render();
    }

    update(devices: DeviceInfo[]): void {
        this.devices = devices;
        this.render();
    }

    private render(): void {
        const shown = this.devices.filter((d) => d.connected && d.battery);
        if (shown.length === 0) {
            if (!this.started || this.refreshing) {
                this.item.text = `${SPINNER} logi`;
                this.item.tooltip = 'Looking for Logitech devices…';
            } else {
                this.item.text = '$(question) no logi';
                this.item.tooltip = this.devices.length ? StatusBar.tooltip(this.devices) : 'No Logitech devices';
            }
            this.item.backgroundColor = undefined;
            return;
        }
        const spin = this.refreshing ? `  ${SPINNER}` : '';
        this.item.text = shown.map((d) => `$(${TYPE_ICONS.get(d.deviceType) ?? DEFAULT_ICON}) ${StatusBar.value(d.battery!)}`).join('  ') + spin;
        this.item.tooltip = StatusBar.tooltip(this.devices);
        this.item.backgroundColor = shown.some((d) => d.battery!.criticalLevel && !d.battery!.charging)
            ? new vscode.ThemeColor('statusBarItem.warningBackground')
            : undefined;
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
        return `?${charging}`;
    }

    private static tooltip(devices: DeviceInfo[]): vscode.MarkdownString {
        const md = new vscode.MarkdownString();
        for (const d of devices) {
            const battery = d.battery ? StatusBar.describe(d.battery) : 'battery unknown';
            const state = d.connected ? battery : d.battery ? `disconnected (last: ${battery})` : 'disconnected';
            const kind =
                d.deviceType === DeviceType.INVALID_TYPE ? '' : ` (${DeviceType[d.deviceType].toLowerCase().replace(/_/g, ' ')})`;
            md.appendMarkdown(`**${escape(d.name)}**${kind}: ${state}\n\n`);
        }
        md.appendMarkdown('_Click to refresh_');
        return md;
    }

    private static describe(b: Battery): string {
        const parts: string[] = [];
        if (b.percentage !== undefined) {
            parts.push(`${Math.round(b.percentage)}%`);
        }
        if (b.level !== undefined) {
            parts.push(WarningLevel[b.level].toLowerCase());
        }
        if (b.millivolts !== undefined) {
            parts.push(`${b.millivolts} mV`);
        }
        if (b.charging) {
            parts.push('charging');
        }
        if (b.criticalLevel) {
            parts.push('critical');
        }
        return parts.join(', ') || 'unknown';
    }

    dispose(): void {
        this.item.dispose();
    }
}

function escape(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}
