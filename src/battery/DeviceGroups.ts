/**
 * Groups HID++ interfaces that are one physical device, the way the device layer
 * attaches a new interface to an existing device (`device_base::add_interface`).
 *
 * An interface joins a device when:
 *  1. its key is one of the device's supported interfaces, i.e. both belong to the same model;
 *  2. the device's udid and the interface's udid are equal, unless either is empty;
 *  3. no interface already in the device has a different, non-empty serial number.
 * Otherwise it starts a new device. Interfaces are offered in arrival order.
 *
 * The supported interfaces of a model come from the model's own report
 * (feature 0x0003: the product id of each of its transports) instead of a
 * vendor device database.
 */

/** What identifies one HID++ interface. */
export interface InterfaceIdentity {
    /** Product id of this interface: the USB pid, or the wireless pid of a receiver slot. */
    pid: number;
    /** Product ids of the model on each transport, when read from the device. */
    modelPids?: readonly number[];
    /** Unit id, when read from the device. */
    unitId?: number;
    /** Serial number when the device reports one, else the decimal unit id, else empty. */
    udid?: string;
}

/** The product ids of the model this interface belongs to, as far as known. */
function modelOf(i: InterfaceIdentity): ReadonlySet<number> {
    return new Set([i.pid, ...(i.modelPids ?? [])]);
}

/** Per-interface serial number: the decimal unit id, empty until it has been read. */
function serialNumber(i: InterfaceIdentity): string {
    return i.unitId === undefined ? '' : String(i.unitId);
}

function accepts<T>(members: readonly T[], idOf: (t: T) => InterfaceIdentity, incoming: InterfaceIdentity): boolean {
    const ids = members.map(idOf);
    const sameModel = ids.some((m) => modelOf(m).has(incoming.pid) || modelOf(incoming).has(m.pid));
    if (!sameModel) {
        return false;
    }
    const deviceUdid = ids.find((m) => m.udid)?.udid ?? '';
    if (deviceUdid && incoming.udid && deviceUdid !== incoming.udid) {
        return false;
    }
    const serial = serialNumber(incoming);
    return !ids.some((m) => {
        const other = serialNumber(m);
        return serial !== '' && other !== '' && serial !== other;
    });
}

/** Splits `items` (in arrival order) into devices. */
export function groupInterfaces<T>(items: readonly T[], idOf: (t: T) => InterfaceIdentity): T[][] {
    const devices: T[][] = [];
    for (const item of items) {
        const owner = devices.find((members) => accepts(members, idOf, idOf(item)));
        if (owner) {
            owner.push(item);
        } else {
            devices.push([item]);
        }
    }
    return devices;
}
