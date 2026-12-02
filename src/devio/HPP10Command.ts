/**
 * HID++ 1.0 register commands sent to a receiver.
 * All are 7-byte short reports: `[0x10, 0xFF, subId, register, p0, p1, p2]`.
 */
export const SET_SHORT_REGISTER = 0x80;
export const GET_SHORT_REGISTER = 0x81;
export const GET_LONG_REGISTER = 0x83;

export const REGISTER_PAIRING_INFORMATION = 0xb5;

export const REGISTER_NOTIFICATIONS = 0x00;
export const REGISTER_CONNECTION_STATE = 0x02;

/** Register 0x00 byte 1 bits. */
export const WIRELESS_NOTIFICATIONS = 0x01;
export const SOFTWARE_PRESENT = 0x08;

export const HPP10Command = {
    readShortRegister(register: number): Uint8Array {
        return Uint8Array.of(0x10, 0xff, GET_SHORT_REGISTER, register, 0, 0, 0);
    },

    writeShortRegister(register: number, p0: number, p1: number, p2: number): Uint8Array {
        return Uint8Array.of(0x10, 0xff, SET_SHORT_REGISTER, register, p0, p1, p2);
    },

    readReceiverConnectionState(): Uint8Array {
        return HPP10Command.readShortRegister(REGISTER_CONNECTION_STATE);
    },

    /** Value 1 asks the receiver to report every paired device again with `0x41` notifications. */
    setReceiverConnectionState(value: number): Uint8Array {
        return HPP10Command.writeShortRegister(REGISTER_CONNECTION_STATE, (value << 1) & 0xff, 0, 0);
    },

    readLongRegister(register: number, p0: number): Uint8Array {
        return Uint8Array.of(0x10, 0xff, GET_LONG_REGISTER, register, p0, 0, 0);
    },

    /** Pairing record of the device in slot `index` (receivers other than Bolt). */
    readPairingInfo(index: number): Uint8Array {
        return HPP10Command.readLongRegister(REGISTER_PAIRING_INFORMATION, 0x20 + index);
    },

    /** Pairing record of the device in slot `index` on a Bolt receiver. */
    bleProReadPairingInfo(index: number): Uint8Array {
        return HPP10Command.readLongRegister(REGISTER_PAIRING_INFORMATION, 0x51 + index);
    },

    parseReceiverConnectionState(resp: Uint8Array): { connectedDevices: number; remainingSlots: number } {
        return { connectedDevices: resp[5], remainingSlots: resp[6] };
    },
};
