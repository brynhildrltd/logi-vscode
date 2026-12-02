import * as vscode from 'vscode';
import { DeviceInfo, WarningLevel, Battery } from '../battery/BatteryModel';
import { DeviceType } from '../battery/DevioHelper';

const SHORT_NAME_LENGTH = 14;

/** One status bar item showing the battery of every connected Logitech device. */
export class StatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private started = false;

    constructor(command: string) {
        this.item = vscode.window.createStatusBarItem('logi-vscode.battery', vscode.StatusBarAlignment.Right, 100);
        this.item.name = 'Logi battery';
        this.item.command = command;
        this.item.text = '$(sync~spin) Logi';
        this.item.tooltip = 'Looking for Logitech devices…';
        this.item.show();
    }

    markStarted(): void {
        this.started = true;
    }

    update(devices: DeviceInfo[]): void {
        const shown = devices.filter((d) => d.connected && d.battery);
        if (shown.length === 0) {
            if (!this.started && devices.length === 0) {
                return;
            }
            this.item.text = '$(circle-slash) Logi';
            this.item.tooltip = devices.length ? StatusBar.tooltip(devices) : 'No Logitech devices';
            this.item.backgroundColor = undefined;
            return;
        }
        this.item.text = shown.map((d) => `${StatusBar.shortName(d.name)} ${StatusBar.value(d.battery!)}`).join('  ');
        this.item.tooltip = StatusBar.tooltip(devices);
        this.item.backgroundColor = shown.some((d) => d.battery!.criticalLevel && !d.battery!.charging)
            ? new vscode.ThemeColor('statusBarItem.warningBackground')
            : undefined;
    }

    private static value(b: Battery): string {
        const prefix = b.charging ? '$(zap)' : b.criticalLevel ? '$(warning)' : '';
        if (b.percentage !== undefined) {
            return `${prefix}${Math.round(b.percentage)}%`;
        }
        if (b.level !== undefined) {
            return `${prefix}${WarningLevel[b.level]}`;
        }
        if (b.millivolts !== undefined) {
            return `${prefix}${(b.millivolts / 1000).toFixed(2)}V`;
        }
        return `${prefix}?`;
    }

    private static tooltip(devices: DeviceInfo[]): vscode.MarkdownString {
        const md = new vscode.MarkdownString();
        for (const d of devices) {
            const battery = d.battery ? StatusBar.describe(d.battery) : 'battery unknown';
            const state = d.connected ? battery : d.battery ? `disconnected (last: ${battery})` : 'disconnected';
            const kind =
                d.deviceType === DeviceType.INVALID_TYPE ? '' : `${DeviceType[d.deviceType].toLowerCase().replace(/_/g, ' ')}, `;
            md.appendMarkdown(`**${escape(d.name)}** (${kind}${escape(d.connection)}): ${state}\n\n`);
        }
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

    private static shortName(name: string): string {
        const trimmed = name.replace(/^Logitech\s+/i, '');
        return trimmed.length > SHORT_NAME_LENGTH ? `${trimmed.slice(0, SHORT_NAME_LENGTH - 1)}…` : trimmed;
    }

    dispose(): void {
        this.item.dispose();
    }
}

function escape(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}
