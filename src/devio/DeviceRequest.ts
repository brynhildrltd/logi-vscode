import { DevioError, DevioErrorCode, hpp10ErrorCode, hpp20ErrorName } from './DevioError';

export const HPP10_ERROR = 0x8f;
export const HPP20_ERROR = 0xff;

/** One in-flight HID++ request and the matching of its reply. */
export class DeviceRequest {
    readonly response: Promise<Uint8Array>;
    private resolve!: (report: Uint8Array) => void;
    private reject!: (error: Error) => void;
    private settled = false;

    /**
     * @param packet the request as written (report id, device index, feature index / sub-id, fn|swid, params…)
     * @param echo   extra positions `i` whose byte must come back unchanged, compared as `resp[i + 4] == req[i + 4]`
     * @param usesSwid true for HID++ 2.0 requests, whose byte 3 low nibble is the software id
     */
    constructor(
        readonly packet: Uint8Array,
        readonly echo: readonly number[] = [],
        readonly usesSwid = true,
    ) {
        this.response = new Promise<Uint8Array>((resolve, reject) => {
            this.resolve = resolve;
            this.reject = reject;
        });
    }

    /** Classify an incoming report against this request. */
    matches(resp: Uint8Array): 'response' | 'error' | undefined {
        const req = this.packet;
        if (resp.length <= 4) {
            return undefined;
        }
        if (resp[2] === HPP10_ERROR) {
            const indexOk = resp[1] === req[1] || (req[1] === 0xff && resp[1] === 0x00);
            return indexOk && resp[3] === req[2] && resp[4] === req[3] ? 'error' : undefined;
        }
        if (resp[2] === HPP20_ERROR) {
            return resp[1] === req[1] && resp[3] === req[2] && resp[4] === req[3] ? 'error' : undefined;
        }
        if (resp[1] !== req[1] || resp[2] !== req[2] || resp[3] !== req[3]) {
            return undefined;
        }
        for (const i of this.echo) {
            if (resp[i + 4] !== req[i + 4]) {
                return undefined;
            }
        }
        return 'response';
    }

    setResponse(resp: Uint8Array): void {
        const stored = Uint8Array.from(resp);
        if (this.usesSwid) {
            stored[3] &= 0xf0;
        }
        this.settle(() => this.resolve(stored));
    }

    setError(resp: Uint8Array): void {
        this.fail(DeviceRequest.decodeError(resp));
    }

    fail(error: Error): void {
        this.settle(() => this.reject(error));
    }

    /** Wait for the reply; rejects with `NoResponse` after `timeoutMs`. */
    wait(timeoutMs: number): Promise<Uint8Array> {
        const timer = setTimeout(() => this.fail(new DevioError(DevioErrorCode.NoResponse)), timeoutMs);
        return this.response.finally(() => clearTimeout(timer));
    }

    private settle(action: () => void): void {
        if (!this.settled) {
            this.settled = true;
            action();
        }
    }

    static decodeError(resp: Uint8Array): DevioError {
        if (resp.length < 6) {
            return new DevioError(DevioErrorCode.CommandResponseTooShort);
        }
        const code = resp[5];
        if (resp[2] === HPP10_ERROR) {
            return new DevioError(hpp10ErrorCode(code));
        }
        return new DevioError(DevioErrorCode.Failure, `HID++ 2.0 error ${hpp20ErrorName(code)}`, code);
    }
}
