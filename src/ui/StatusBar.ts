import * as vscode from 'vscode';
import { DeviceInfo, WarningLevel, Battery } from '../battery/BatteryModel';
import { DeviceType } from '../battery/DevioHelper';

/** Icon per device type: codicons, or the Lucide glyphs contributed in package.json. */
const TYPE_ICONS: ReadonlyMap<DeviceType, string> = new Map([
    [DeviceType.KEYBOARD, 'keyboard'],
    [DeviceType.NUMPAD, 'keyboard'],
    [DeviceType.MOUSE, 'mouse'],
    [DeviceType.TRACKBALL, 'joystick'],
    [DeviceType.TOUCHPAD, 'touchpad'],
    [DeviceType.HEADSET, 'headset'],
    [DeviceType.MICROPHONE, 'mic'],
    [DeviceType.SPEAKER, 'speaker'],
]);
const DEFAULT_ICON = 'device-desktop';
const SPINNER = '$(sync~spin)';
const CACHE_KEY = 'logi.lastDevices';

/** What the status bar shows for one device; also what is cached between sessions. */
interface Segment {
    name: string;
    icon: string;
    value: string;
    detail: string;
}

/** One status bar item showing the battery of every connected Logitech device. */
export class StatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private started = false;
    private refreshing = false;
    private devices: DeviceInfo[] = [];
    private cached: Segment[];

    constructor(
        command: string,
        private readonly state: vscode.Memento,
    ) {
        this.cached = state.get<Segment[]>(CACHE_KEY, []);
        this.item = vscode.window.createStatusBarItem('logi-vscode.status', vscode.StatusBarAlignment.Right, 50);
        this.item.name = 'Logi Status';
        this.item.command = command;
        this.render();
        this.item.show();
    }

    get isRefreshing(): boolean {
        return this.refreshing;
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
        const visible = StatusBar.segments(this.devices);
        if (visible.length) {
            const spin = this.refreshing ? `  ${SPINNER}` : '';
            this.item.text = StatusBar.text(visible) + spin;
            this.item.tooltip = visible.map((s) => s.detail).join('\n');
            this.item.backgroundColor = this.devices.some(
                (d) => d.connected && d.battery?.criticalLevel && !d.battery.charging,
            )
                ? new vscode.ThemeColor('statusBarItem.warningBackground')
                : undefined;
            this.cached = visible;
            void this.state.update(CACHE_KEY, visible);
            return;
        }
        this.item.backgroundColor = undefined;
        if (!this.started || this.refreshing) {
            // Discovery still running: show the last known values with a spinner.
            if (this.cached.length) {
                this.item.text = `${StatusBar.text(this.cached)}  ${SPINNER}`;
                this.item.tooltip = 'Updating Logitech battery status…';
            } else {
                this.item.text = `${SPINNER} logi`;
                this.item.tooltip = 'Looking for Logitech devices…';
            }
            return;
        }
        this.item.text = '$(question) no logi';
        this.item.tooltip = 'No Logitech HID++ devices responding.';
        this.cached = [];
        void this.state.update(CACHE_KEY, []);
    }

    /** Connected devices with battery data, one per name. */
    private static segments(devices: DeviceInfo[]): Segment[] {
        const byName = new Map<string, Segment>();
        for (const d of devices) {
            if (d.connected && d.battery) {
                byName.set(d.name, {
                    name: d.name,
                    icon: TYPE_ICONS.get(d.deviceType) ?? DEFAULT_ICON,
                    value: StatusBar.value(d.battery),
                    detail: `${d.name}: ${StatusBar.describe(d.battery)}`,
                });
            }
        }
        return [...byName.values()];
    }

    private static text(segments: Segment[]): string {
        return segments.map((s) => `$(${s.icon}) ${s.value}`).join('  ');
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

    private static describe(b: Battery): string {
        const parts: string[] = [];
        if (b.percentage !== undefined) {
            parts.push(`${Math.round(b.percentage)}%`);
        } else if (b.level !== undefined) {
            parts.push(WarningLevel[b.level].toLowerCase());
        }
        if (b.millivolts !== undefined) {
            parts.push(`${(b.millivolts / 1000).toFixed(2)} V`);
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
