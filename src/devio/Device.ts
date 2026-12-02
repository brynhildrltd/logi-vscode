import { Publisher, Log, errorText, hex, Subscription } from './events';
import { DevioError, DevioErrorCode } from './DevioError';
import { DeviceRequest, HPP10_ERROR, HPP20_ERROR } from './DeviceRequest';
import { IHardwareDevice } from './hardware/IHardwareDevice';
import { Timer, delay, rand } from './Timer';
import { Feature, FeatureCreator } from './features/Feature';
import { Feature0000Root } from './features/Feature0000Root';

export enum ProtocolType {
    Combined = 1,
    Hpp10 = 2,
    Hpp20 = 3,
    CenturionPP = 4,
    VLP = 5,
}

export const REPORT_LENGTH = 20;
const HPP10_NOTIFICATIONS = new Set([0x40, 0x41, 0x49, 0x4b]);
const SWID_MIN = 1;
const SWID_MAX = 15;

export interface SendOptions {
    /** HID++ 2.0 request: byte 3 low nibble carries the software id. */
    usesSwid?: boolean;
    /** Extra positions that the reply must echo (see `DeviceRequest`). */
    echo?: readonly number[];
}

export namespace Device {
    /** Reports that are not replies to our requests and not feature events. */
    export interface Report {
        onReport(report: Uint8Array): void;
    }
    export interface Connect {
        onConnect(): void;
        onDisconnect(): void;
        onUnresponsive(): void;
        onUnresponsiveTimeout(): void;
    }
}

/**
 * One HID++ endpoint on top of one hardware device: request/reply matching,
 * software id management, retries, quarantine of unresponsive devices, and
 * the feature table.
 */
export class Device {
    readonly reportPublisher = new Publisher<Device.Report>();
    readonly connectPublisher = new Publisher<Device.Connect>();

    protocol = ProtocolType.Hpp20;

    commandTimeout = 3000;
    retries = 9;
    unresponsiveRetries = 2;
    /** Current quarantine length in seconds; doubles each time, up to `quarantinePeriod`. */
    quarantine = 60;
    quarantinePeriod = 3600;

    private swid: number;
    private readonly lastSeen = new Array<number>(SWID_MAX + 1).fill(0);
    private lastSeenCounter = 0;
    private swidSwitchPending = false;

    private pending: DeviceRequest | undefined;
    private lastFailed: DeviceRequest | undefined;
    private queue: Promise<unknown> = Promise.resolve();

    private silentTries = 0;
    private quarantinedUntil = 0;
    private readonly quarantineTimer = new Timer();
    private fastDisconnected = false;

    readonly root: Feature0000Root;
    private readonly featuresByIndex = new Map<number, Feature>();
    private readonly featuresById = new Map<number, Feature | null>();

    private readonly subscriptions: Subscription[] = [];

    constructor(
        readonly hardware: IHardwareDevice,
        swid: number,
    ) {
        this.swid = swid;
        this.root = new Feature0000Root(this, 0, 0);
        this.featuresByIndex.set(0, this.root);
        this.subscriptions.push(
            hardware.readPublisher.subscribe({ onRead: (data) => this.onRead(data) }),
            hardware.connectPublisher.subscribe({
                onConnect: () => this.onConnect(),
                onDisconnect: () => this.onDisconnect(),
            }),
            hardware.fastDisconnectPublisher.subscribe({ onFastDisconnect: () => this.onFastDisconnect() }),
        );
        this.quarantineTimer.timerEventPublisher.subscribe({
            onTimer: () => this.connectPublisher.publish((s) => s.onUnresponsiveTimeout?.()),
        });
    }

    get id(): string {
        return this.hardware.path;
    }

    isConnected(): boolean {
        return this.hardware.isConnected();
    }

    getSwid(): number {
        return this.swid;
    }

    // ---- sending -------------------------------------------------------------------------

    /** Send a request and resolve with the full reply report. Requests on one device run one at a time. */
    send(packet: Uint8Array, options: SendOptions = {}): Promise<Uint8Array> {
        const run = () => this.processRequestWithRetry(packet, options);
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => undefined);
        return result;
    }

    private async processRequestWithRetry(packet: Uint8Array, options: SendOptions): Promise<Uint8Array> {
        for (let attempt = 0; ; attempt++) {
            if (Date.now() < this.quarantinedUntil) {
                throw new DevioError(DevioErrorCode.NoResponse, 'device is quarantined');
            }
            if (this.fastDisconnected) {
                throw new DevioError(DevioErrorCode.NotConnected);
            }
            if (options.usesSwid && this.swidSwitchPending) {
                await this.swidWithUpdate();
            }
            try {
                const reply = await this.processRequest(packet, options);
                this.silentTries = 0;
                return reply;
            } catch (e) {
                if (!(e instanceof DevioError) || e.code !== DevioErrorCode.NoResponse) {
                    throw e;
                }
                if (!this.hardware.verifyConnectionFollowingTimeout()) {
                    throw new DevioError(DevioErrorCode.NotConnected);
                }
                this.silentTries++;
                Log.info('devio', `device ${this.id} was silent for ${this.silentTries} tries`);
                if (this.silentTries > this.unresponsiveRetries && this.quarantinePeriod !== 0) {
                    this.enterQuarantine();
                    throw e;
                }
                if (attempt >= this.retries) {
                    throw e;
                }
                await delay((rand() % 500) + (10 << attempt));
            }
        }
    }

    private async processRequest(template: Uint8Array, options: SendOptions): Promise<Uint8Array> {
        const packet = Uint8Array.from(template);
        if (options.usesSwid) {
            packet[3] = (packet[3] & 0xf0) | this.swid;
        }
        const request = new DeviceRequest(packet, options.echo ?? [], options.usesSwid ?? false);
        this.pending = request;
        try {
            await this.hardware.write(packet);
            return await request.wait(this.commandTimeout);
        } catch (e) {
            if (e instanceof DevioError && e.code === DevioErrorCode.NoResponse) {
                this.lastFailed = request;
            }
            throw e;
        } finally {
            if (this.pending === request) {
                this.pending = undefined;
            }
        }
    }

    private enterQuarantine(): void {
        Log.info('devio', `device ${this.id} unresponsive, quarantined for ${this.quarantine} s`);
        this.connectPublisher.publish((s) => s.onUnresponsive?.());
        this.quarantinedUntil = Date.now() + this.quarantine * 1000;
        this.quarantineTimer.start(this.quarantine * 1000);
        this.quarantine = Math.min(this.quarantine * 2, this.quarantinePeriod);
        this.silentTries = 0;
    }

    /** Move to the software id seen least recently on the wire, then confirm with a ping. */
    private async swidWithUpdate(): Promise<void> {
        this.swidSwitchPending = false;
        let best = SWID_MIN;
        for (let swid = SWID_MIN; swid <= SWID_MAX; swid++) {
            if (this.lastSeen[swid] < this.lastSeen[best]) {
                best = swid;
            }
        }
        Log.info('devio', `changing swid from 0x${this.swid.toString(16)} to 0x${best.toString(16)}`);
        this.swid = best;
        if (this.protocol === ProtocolType.Hpp20) {
            try {
                await this.processRequest(...this.root.buildPing());
            } catch (e) {
                Log.info('devio', `ping after swid change failed: ${errorText(e)}`);
            }
        }
    }

    // ---- receiving -----------------------------------------------------------------------

    protected onRead(data: Uint8Array): void {
        const report = new Uint8Array(Math.max(REPORT_LENGTH, data.length));
        report.set(data);

        if (HPP10_NOTIFICATIONS.has(report[2])) {
            this.reportPublisher.publish((s) => s.onReport?.(report));
            return;
        }

        const pending = this.pending;
        if (report[2] === HPP10_ERROR || report[2] === HPP20_ERROR) {
            if (pending?.matches(report) === 'error') {
                pending.setError(report);
            }
            return;
        }

        const isHpp20 = report[2] < 0x80;
        const swid = report[3] & 0x0f;
        const feature = this.featuresByIndex.get(report[2]);
        if (isHpp20 && feature && swid === 0) {
            feature.onFeatureReport(report[3] >> 4, report.subarray(4));
            return;
        }
        if (isHpp20) {
            this.lastSeen[swid] = ++this.lastSeenCounter;
        }
        if (pending?.matches(report) === 'response') {
            pending.setResponse(report);
            return;
        }
        if (isHpp20 && swid !== this.swid) {
            Log.debug('devio', `report is a response from other SW using swid 0x${swid.toString(16)}, ignoring`);
            return;
        }
        if (isHpp20 && swid === this.swid) {
            if (this.lastFailed?.matches(report)) {
                return; // late reply to our own timed-out request
            }
            Log.info(
                'devio',
                `unexpected command response with our swid 0x${swid.toString(16)}, so we will switch our swid, will ping: ${hex(report)}`,
            );
            this.swidSwitchPending = true;
            return;
        }
        this.reportPublisher.publish((s) => s.onReport?.(report));
    }

    /** True when the report answers (or errors) our request in flight. */
    protected isPendingReply(report: Uint8Array): boolean {
        return this.pending?.matches(report) !== undefined;
    }

    // ---- connection ----------------------------------------------------------------------

    protected onConnect(): void {
        this.fastDisconnected = false;
        this.connectPublisher.publish((s) => s.onConnect?.());
    }

    protected onDisconnect(): void {
        this.connectPublisher.publish((s) => s.onDisconnect?.());
    }

    protected onFastDisconnect(): void {
        this.fastDisconnected = true;
        this.pending?.fail(new DevioError(DevioErrorCode.NotConnected));
    }

    /** Wireless status event: a device that needs configuration is treated as freshly connected. */
    onWirelessStatusEvent(reconnect: boolean, configNeeded: boolean, powerswitch: boolean): void {
        Log.info('devio', `${this.id} wireless status reconnect=${reconnect} config_needed=${configNeeded} powerswitch=${powerswitch}`);
        if (!this.isConnected() || !configNeeded) {
            return;
        }
        this.onDisconnect();
        this.onConnect();
    }

    // ---- features ------------------------------------------------------------------------

    /** Look a feature up with IRoot, caching both hits and confirmed misses. */
    async getFeature<T extends Feature>(creator: FeatureCreator<T>): Promise<T | undefined> {
        const cached = this.featuresById.get(creator.featureId);
        if (cached !== undefined) {
            return (cached ?? undefined) as T | undefined;
        }
        const info = await this.root.getFeature(creator.featureId);
        if (info.index === 0) {
            Log.debug('devio', `load_feature(0x${creator.featureId.toString(16)}) failing with FeatureNotPresent`);
            this.featuresById.set(creator.featureId, null);
            return undefined;
        }
        const feature = new creator(this, info.index, info.version);
        this.featuresById.set(creator.featureId, feature);
        this.featuresByIndex.set(info.index, feature);
        return feature;
    }

    dispose(): void {
        this.quarantineTimer.stop();
        this.pending?.fail(new DevioError(DevioErrorCode.DeviceRemoved));
        for (const s of this.subscriptions) {
            s.dispose();
        }
        this.reportPublisher.clear();
        this.connectPublisher.clear();
    }
}
