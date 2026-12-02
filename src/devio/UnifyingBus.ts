import { Publisher, Log, errorText } from './events';
import { Device, ProtocolType } from './Device';
import { IHardwareBus } from './hardware/IHardwareBus';
import { IHardwareDevice } from './hardware/IHardwareDevice';
import { UnifyingDevice } from './hardware/UnifyingDevice';
import {
    HPP10Command,
    REGISTER_NOTIFICATIONS,
    SET_SHORT_REGISTER,
    SOFTWARE_PRESENT,
    WIRELESS_NOTIFICATIONS,
} from './HPP10Command';

/** Receivers and the number of devices each can pair, by receiver PID. */
export const RECEIVER_MAX_DEVICES: ReadonlyMap<number, number> = new Map([
    [0xc52b, 6],
    [0xc52f, 2],
    [0xc534, 2],
    [0xc539, 1],
    [0xc53a, 7],
    [0xc53b, 1],
    [0xc53d, 1],
    [0xc53e, 1],
    [0xc53f, 1],
    [0xc540, 1],
    [0xc541, 2],
    [0xc543, 1],
    [0xc545, 2],
    [0xc546, 6],
    [0xc547, 2],
    [0xc548, 6],
    [0xc54d, 2],
]);

/** LIGHTSPEED receivers, by PID (Solaar's receiver list, `base_usb.py`). */
const LIGHTSPEED_PIDS: ReadonlySet<number> = new Set([0xc539, 0xc53a, 0xc53d, 0xc53f, 0xc541, 0xc545, 0xc547, 0xc54d]);
/** Unifying receivers, by PID (Solaar); the other PIDs, apart from Bolt, are Nano receivers. */
const UNIFYING_PIDS: ReadonlySet<number> = new Set([0xc52b, 0xc532]);

export enum ReceiverKind {
    Bolt = 0,
    Unifying = 1,
    Other = 2,
}

const DEVICE_CONNECTION = 0x41;
const DEVICE_DISCONNECTION = 0x40;

/**
 * A receiver: an HID++ 1.0 device that is also a bus whose children are the
 * paired devices (`UnifyingDevice`).
 */
export class UnifyingBus extends Device implements IHardwareBus {
    readonly plugUnplugPublisher = new Publisher<IHardwareBus.PlugUnplug>();

    private readonly children = new Map<number, UnifyingDevice>();
    private readonly notificationBits = WIRELESS_NOTIFICATIONS | SOFTWARE_PRESENT;

    constructor(
        hardware: IHardwareDevice,
        swid: number,
        readonly maxDevices: number,
    ) {
        super(hardware, swid);
        this.protocol = ProtocolType.Hpp10;
    }

    receiverKind(): ReceiverKind {
        switch (this.hardware.pid) {
            case 0xc548:
            case 0xc546:
                return ReceiverKind.Bolt;
            case 0xc52f:
            case 0xc534:
                return ReceiverKind.Other;
            default:
                return ReceiverKind.Unifying;
        }
    }

    /** The connection as G HUB names it (`LIGHTSPEED`), and Solaar the receivers. */
    connectionName(): string {
        if (this.receiverKind() === ReceiverKind.Bolt) {
            return 'BOLT';
        }
        const pid = this.hardware.pid;
        return LIGHTSPEED_PIDS.has(pid) ? 'LIGHTSPEED' : UNIFYING_PIDS.has(pid) ? 'UNIFYING' : 'RECEIVER';
    }

    /** Enable notifications, then ask the receiver to announce every paired device. */
    async start(): Promise<void> {
        await this.enableReceiverNotifications();
        const state = HPP10Command.parseReceiverConnectionState(await this.send(HPP10Command.readReceiverConnectionState()));
        Log.info('unifying', `there are ${state.connectedDevices} devices connected to the Unifying receiver`);
        await this.enumerateDevicesAttempt();
    }

    async enumerateDevicesAttempt(): Promise<void> {
        Log.info('unifying', '===> Starting receiver enumeration...');
        await this.send(HPP10Command.setReceiverConnectionState(1));
    }

    /** Device kind from the pairing record (receivers other than Bolt): byte 11 of the reply. */
    async pairingDeviceKind(index: number): Promise<number> {
        return padded(await this.send(HPP10Command.readPairingInfo(index)))[11];
    }

    /** Device kind from the Bolt pairing record: byte 5 of the reply. */
    async blePairingDeviceKind(index: number): Promise<number> {
        return padded(await this.send(HPP10Command.bleProReadPairingInfo(index)))[5];
    }

    private enableReceiverNotifications(): Promise<void> {
        return this.shortRegisterBitOperation(REGISTER_NOTIFICATIONS, [0x00, this.notificationBits, 0x00], [0, 0, 0]);
    }

    /** Read-modify-write of a short register. */
    async shortRegisterBitOperation(register: number, set: readonly number[], clear: readonly number[]): Promise<void> {
        const resp = await this.send(HPP10Command.readShortRegister(register));
        const value = [0, 1, 2].map((i) => (resp[4 + i] | set[i]) & ~clear[i] & 0xff);
        Log.info(
            'unifying',
            `(${hex2(register)}: set ${set.map(hex2).join(' ')} clear ${clear.map(hex2).join(' ')}) -> ${value.map(hex2).join(' ')}`,
        );
        await this.send(HPP10Command.writeShortRegister(register, value[0], value[1], value[2]));
    }

    protected override onRead(data: Uint8Array): void {
        const index = data[1];
        const subId = data[2];
        const inRange = index >= 1 && index <= this.maxDevices;

        if (subId === DEVICE_CONNECTION && data[3] !== 2 && inRange && data.length >= 7) {
            const protocolType = data[3];
            const deviceType = data[4] & 0x0f;
            const connected = ((data[4] >> 6) & 1) === 0;
            const pid = data[5] | (data[6] << 8);
            Log.info('unifying', `connect(index = ${index - 1}, pid=0x${pid.toString(16)}, connected=${connected ? 1 : 0})`);
            this.performArrival(index - 1, pid, deviceType, protocolType, connected);
            return;
        }
        if (subId === DEVICE_DISCONNECTION && data[3] === 2 && inRange) {
            Log.info('unifying', `disconnect(index = ${index - 1})`);
            this.children.get(index - 1)?.processDisconnect();
            return;
        }
        if (index !== 0xff && subId !== DEVICE_CONNECTION && subId !== DEVICE_DISCONNECTION && inRange) {
            const child = this.children.get(index - 1);
            if (child) {
                if (!child.isConnected()) {
                    if (subId === 0x8f) {
                        return;
                    }
                    Log.info('unifying', `${child.path} was in disconnected state but is sending reports. Firing connected event.`);
                    child.onConnect();
                }
                child.deliver(data);
            }
            return;
        }
        if (index === 0xff && subId === SET_SHORT_REGISTER && data[3] === REGISTER_NOTIFICATIONS && !this.isPendingReply(data)) {
            Log.info('unifying', 'register 0 overwritten by other software, restoring software present and wireless notifications bits');
            this.enableReceiverNotifications().catch((e) => Log.error('unifying', `restore failed: ${errorText(e)}`));
            return;
        }
        super.onRead(data);
    }

    private performArrival(index: number, pid: number, deviceType: number, protocolType: number, connected: boolean): void {
        let child = this.children.get(index);
        if (child && child.pid !== pid) {
            Log.info('unifying', `pid changed from 0x${child.pid.toString(16)} to 0x${pid.toString(16)}`);
            this.removeChild(index, child);
            child = undefined;
        }
        if (!child) {
            child = new UnifyingDevice(this, index, pid, deviceType, protocolType);
            this.children.set(index, child);
            const added = child;
            this.plugUnplugPublisher.publish((s) => s.onPlug?.(added));
        }
        if (connected) {
            if (!child.isConnected()) {
                child.onConnect();
            }
        } else {
            child.processDisconnect();
        }
    }

    private removeChild(index: number, child: UnifyingDevice): void {
        child.processDisconnect();
        this.children.delete(index);
        this.plugUnplugPublisher.publish((s) => s.onUnplug?.(child));
    }

    override dispose(): void {
        for (const [index, child] of [...this.children]) {
            this.removeChild(index, child);
        }
        this.plugUnplugPublisher.clear();
        super.dispose();
    }
}

function padded(report: Uint8Array): Uint8Array {
    const out = new Uint8Array(Math.max(20, report.length));
    out.set(report);
    return out;
}

function hex2(n: number): string {
    return n.toString(16).padStart(2, '0');
}
