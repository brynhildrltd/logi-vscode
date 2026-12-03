import * as path from 'path';
import * as vscode from 'vscode';
import { Log } from './devio/events';
import { HardwareBus } from './devio/hardware/HardwareBus';
import { CombinerBus } from './devio/hardware/CombinerBus';
import { DeviceManager } from './devio/DeviceManager';
import { BatteryModel } from './battery/BatteryModel';
import { StatusBar } from './ui/StatusBar';
import { CurveCatalog } from './battery/curves/CurveCatalog';
import { closeConnections } from './battery/curves/Depot';
import { GaugeReading, ReadingStore } from './battery/curves/BatteryGauge';

const SCAN_INTERVAL_MS = 3000;

let teardown: (() => void) | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const output = vscode.window.createOutputChannel('Logi');
    Log.sink = (line) => output.appendLine(line);
    Log.verbose = vscode.workspace.getConfiguration('logi').get<boolean>('verboseLog', false);

    const hardwareBus = new HardwareBus(SCAN_INTERVAL_MS);
    const combinerBus = new CombinerBus(hardwareBus);
    const deviceManager = new DeviceManager(combinerBus);
    const curves = new CurveCatalog(path.join(context.globalStorageUri.fsPath, 'ghub'), {
        download: () => vscode.workspace.getConfiguration('logi').get<boolean>('downloadBatteryCurves', true),
        localDepots:
            process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'LGHUB', 'depots') : undefined,
    });
    // Models on disk only (no download): ready by the time the first device is enumerated.
    void curves.load();
    // Each voltage-only device's last percentage, kept like G HUB keeps it (§5.6.3).
    const readings: ReadingStore = {
        get: (key) => context.globalState.get<GaugeReading>(`battery/${key}`),
        set: (key, reading) => void context.globalState.update(`battery/${key}`, reading),
    };
    const batteryModel = new BatteryModel(curves, readings);
    deviceManager.arrivalRemovalPublisher.subscribe(batteryModel);

    const statusBar = new StatusBar('logi-vscode.showLog');
    batteryModel.changePublisher.subscribe({ onChange: (devices) => statusBar.update(devices) });

    context.subscriptions.push(
        output,
        statusBar,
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
        closeConnections();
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
