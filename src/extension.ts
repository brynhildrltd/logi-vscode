import * as vscode from 'vscode';
import { Log } from './devio/events';
import { HardwareBus } from './devio/hardware/HardwareBus';
import { CombinerBus } from './devio/hardware/CombinerBus';
import { DeviceManager } from './devio/DeviceManager';
import { BatteryModel } from './battery/BatteryModel';
import { StatusBar } from './ui/StatusBar';

const SCAN_INTERVAL_MS = 3000;

let teardown: (() => void) | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const output = vscode.window.createOutputChannel('Logi');
    Log.sink = (line) => output.appendLine(line);
    Log.verbose = vscode.workspace.getConfiguration('logi').get<boolean>('verboseLog', false);

    const hardwareBus = new HardwareBus(SCAN_INTERVAL_MS);
    const combinerBus = new CombinerBus(hardwareBus);
    const deviceManager = new DeviceManager(combinerBus);
    const batteryModel = new BatteryModel();
    deviceManager.arrivalRemovalPublisher.subscribe(batteryModel);

    const statusBar = new StatusBar('logi-vscode.refresh', context.globalState);
    batteryModel.changePublisher.subscribe({ onChange: (devices) => statusBar.update(devices) });

    context.subscriptions.push(
        output,
        statusBar,
        vscode.commands.registerCommand('logi-vscode.refresh', async () => {
            if (statusBar.isRefreshing) {
                return;
            }
            statusBar.setRefreshing(true);
            try {
                await hardwareBus.scan();
                await batteryModel.refreshAll();
            } finally {
                statusBar.setRefreshing(false);
            }
        }),
        vscode.commands.registerCommand('logi-vscode.showLog', () => output.show()),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('logi.verboseLog')) {
                Log.verbose = vscode.workspace.getConfiguration('logi').get<boolean>('verboseLog', false);
            }
        }),
    );

    teardown = () => {
        hardwareBus.dispose();
        deviceManager.dispose();
        Log.sink = undefined;
    };
    context.subscriptions.push({ dispose: () => teardown?.() });

    await hardwareBus.start();
    setTimeout(() => {
        statusBar.update(batteryModel.snapshot());
        statusBar.markStarted();
    }, SCAN_INTERVAL_MS);
}

export function deactivate(): void {
    teardown?.();
    teardown = undefined;
}
