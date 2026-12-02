import { Device } from '../devio/Device';
import { UnifyingBus, ReceiverKind } from '../devio/UnifyingBus';
import { UnifyingDevice } from '../devio/hardware/UnifyingDevice';
import { Feature0005DeviceNameType } from '../devio/features/Feature0005DeviceNameType';
import { Log } from '../devio/events';

/** Device types as published to the UI. */
export enum DeviceType {
    INVALID_TYPE = 0,
    KEYBOARD = 1,
    MOUSE = 2,
    HEADSET = 3,
    STEERING_WHEEL = 4,
    HID_DEVICE = 5,
    CHARGE_PAD = 6,
    SPEAKER = 7,
    CAMERA = 8,
    MICROPHONE = 9,
    RECEIVER = 10,
    NUMPAD = 11,
    REMOTE = 12,
    TOUCHPAD = 13,
    TRACKBALL = 14,
    ILLUMINATION_LIGHT = 15,
    VIRTUAL_DEVICE = 16,
    CONTEXTUAL_KEYS = 17,
    DIAL = 18,
    PRESENTER = 19,
}

/** HID++ 0x0005 device type → DeviceType. */
const DEVIO_DEVICE_TYPES: ReadonlyMap<number, DeviceType> = new Map([
    [0, DeviceType.KEYBOARD],
    [3, DeviceType.MOUSE],
    [4, DeviceType.TOUCHPAD],
    [5, DeviceType.TRACKBALL],
    [6, DeviceType.PRESENTER],
    [7, DeviceType.RECEIVER],
    [8, DeviceType.HEADSET],
    [10, DeviceType.STEERING_WHEEL],
    [14, DeviceType.SPEAKER],
    [15, DeviceType.MICROPHONE],
    [16, DeviceType.ILLUMINATION_LIGHT],
]);

/** Receiver pairing record device kind → DeviceType. */
const PAIRING_DEVICE_KINDS: ReadonlyMap<number, DeviceType> = new Map([
    [1, DeviceType.KEYBOARD],
    [2, DeviceType.MOUSE],
    [3, DeviceType.NUMPAD],
    [4, DeviceType.PRESENTER],
    [7, DeviceType.REMOTE],
    [8, DeviceType.TRACKBALL],
    [9, DeviceType.TOUCHPAD],
    [10, DeviceType.TOUCHPAD],
    [13, DeviceType.DIAL],
]);

export function fromDevioDeviceType(type: number): DeviceType {
    const mapped = DEVIO_DEVICE_TYPES.get(type);
    if (mapped === undefined) {
        Log.info('devices', `Info::Type not implemented for devio type (0x${type.toString(16).padStart(2, '0')})!`);
    }
    return mapped ?? DeviceType.INVALID_TYPE;
}

export function fromPairingDeviceKind(kind: number): DeviceType {
    return PAIRING_DEVICE_KINDS.get(kind) ?? DeviceType.INVALID_TYPE;
}

/**
 * The device type, from the first source that applies: feature 0x0005, else the
 * pairing record of the receiver the device is paired to.
 */
/**
 * The type of a directly connected device before (or without) HID++: Logitech's USB product
 * ids 0x0800–0x09ff are its video devices (C920 0x082d, Brio 0x085e, MX Brio 0x0944), which
 * may not answer HID++ at all.
 */
export function usbProductType(pid: number): DeviceType {
    return pid >= 0x0800 && pid <= 0x09ff ? DeviceType.CAMERA : DeviceType.INVALID_TYPE;
}

export async function devType(device: Device, bus: UnifyingBus | undefined): Promise<DeviceType> {
    const nameType = await device.getFeature(Feature0005DeviceNameType);
    if (nameType) {
        return fromDevioDeviceType(await nameType.getDeviceType());
    }
    const hardware = device.hardware;
    if (bus && hardware instanceof UnifyingDevice) {
        const kind =
            bus.receiverKind() === ReceiverKind.Bolt
                ? await bus.blePairingDeviceKind(hardware.slot)
                : await bus.pairingDeviceKind(hardware.slot);
        return fromPairingDeviceKind(kind);
    }
    return DeviceType.INVALID_TYPE;
}
