/** devio error codes. */
export enum DevioErrorCode {
    Success = 0,
    Failure = 1,
    CommandResponseTooShort = 2,
    CouldNotOpenDevice = 3,
    NoResponse = 4,
    NotConnected = 5,
    CannotOpenHandleToDevice = 6,
    InvalidDeviceHandle = 7,
    Hpp10Success = 8,
    Hpp10InvalidSubid = 9,
    Hpp10InvalidAddress = 10,
    Hpp10InvalidValue = 11,
    Hpp10ConnectFail = 12,
    Hpp10TooManyDevices = 13,
    Hpp10AlreadyExists = 14,
    Hpp10Busy = 15,
    Hpp10UnknownDevice = 16,
    Hpp10ResourceError = 17,
    Hpp10RequestUnavailable = 18,
    Hpp10InvalidParamValue = 19,
    Hpp10WrongPinCode = 20,
    Hpp10UnknownError = 21,
    NotHpp20 = 22,
    PingDidNotMatch = 23,
    NoFeatureSetFeature = 24,
    WriteExceedsCollectionSize = 25,
    CannotPerformBlockingWriteOnReadThread = 26,
    CannotPerformWriteWithoutReadThreadRunning = 27,
    DeviceRemoved = 28,
    NameTruncated = 29,
    FeatureNotPresent = 30,
    DynamicLinkError = 31,
    DevicePathEmpty = 32,
    FailedToOpenDevice = 33,
    CannotGetHidAttributes = 34,
    CannotGetPreparsedData = 35,
    CannotGetHidCaps = 36,
    NonVendorUsagePage = 37,
    NotHidppUsageCode = 38,
    WriteTimeout = 39,
    /** Internal: another program is using our software id. */
    SwidConflict = 0x45,
}

/** HID++ 2.0 error codes carried in an `0xFF` error reply. */
export enum Hpp20Error {
    NoError = 0,
    Unknown = 1,
    InvalidArgument = 2,
    OutOfRange = 3,
    HwError = 4,
    NotAllowed = 5,
    InvalidFeatureIndex = 6,
    InvalidFunctionId = 7,
    Busy = 8,
    Unsupported = 9,
}

export class DevioError extends Error {
    constructor(
        readonly code: DevioErrorCode,
        detail?: string,
        /** For HID++ 2.0 error replies: the device's error code. */
        readonly hpp20Error?: Hpp20Error | number,
    ) {
        super(detail ? `${DevioErrorCode[code] ?? code}: ${detail}` : `${DevioErrorCode[code] ?? code}`);
    }
}

/** Map an HID++ 1.0 (`0x8F`) error code to the devio error enum. */
export function hpp10ErrorCode(code: number): DevioErrorCode {
    return code <= 12 ? DevioErrorCode.Hpp10Success + code : DevioErrorCode.Hpp10UnknownError;
}

export function hpp20ErrorName(code: number): string {
    return Hpp20Error[code] ?? 'UnknownError';
}
