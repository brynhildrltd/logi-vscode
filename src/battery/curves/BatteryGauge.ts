import { Log } from '../../devio/events';
import { ChargeState, PowerModel } from './PowerModel';

/**
 * The last percentage of a device, as G HUB saves it (`battery/<device>/percentage` in its
 * settings: `isCharging`, `millivolts`, `percentage`, `time`), written when it changes.
 */
export interface GaugeReading {
    percentage: number;
    state: ChargeState;
    millivolts: number;
    /** When the percentage or the state last changed, in ms since the epoch. */
    time: number;
}

/** Where readings are kept between sessions, by device. */
export interface ReadingStore {
    get(key: string): GaugeReading | undefined;
    set(key: string, reading: GaugeReading): void;
}

/**
 * A reading older than this is not continued from; after the charger is plugged in, the
 * percentage on battery stays on screen this long (G HUB, plugging a G Pro Wireless in:
 * 5 minutes; unplugged, it showed the discharge curve a minute later).
 */
const HOLD_MS = 300_000;
/**
 * The time slots run at two table minutes per minute: G HUB 2026.8 on a G Pro Wireless went
 * 70 → 80 % in 9 minutes where the table takes 17, and a clock at 1 or 1.5 times fits none of
 * its 7 readings.
 */
const SLOT_MINUTES_PER_MINUTE = 2;
/**
 * The constant-voltage phase begins once the voltage has risen less than the model's minimum
 * change over about this long. G HUB's rule is not known; this one is a guess that fits the
 * ~4 minutes it waited after the voltage reached 4.200 V.
 */
const STABLE_WINDOW_MS = 175_000;

/**
 * Turns one device's voltage samples into the percentage G HUB shows: the power model's
 * curves; the time slots at the end of a charge; a percentage that only rises while charging
 * and only falls while discharging, continued from the saved reading after a reconnect or a
 * restart; when the charger is plugged in, the percentage on battery for 5 minutes; and on screen,
 * after the charger is plugged in or unplugged, no less (charging) or no more (on battery) than
 * the percentage shown at that moment.
 */
export class BatteryGauge {
    private last?: GaugeReading;
    private lastSampleAt = 0;
    private holdUntil = 0;
    /** When the time slots' clock started (backdated when it continues from a percentage already shown). */
    private stableSince?: number;
    /**
     * The percentage on screen when the charger was last plugged in or unplugged: no less is shown
     * while charging, no more on battery. G HUB 2026.8 kept 71 % in its device list while its
     * saved estimate went 60, 62, 63 % on the cable, and unplugged, kept its last value where the
     * discharge curve gives 99 %; restarted, it showed its estimate (60 %). So the bound is on
     * screen only and is not saved.
     */
    private bound?: number;
    /** The percentage last shown, and the state it was shown for. */
    private shown?: { percentage: number; state: ChargeState };
    /** Recent charging samples; the first is the newest one at least STABLE_WINDOW_MS old. */
    private window: { time: number; millivolts: number }[] = [];

    constructor(
        private readonly model: PowerModel,
        private readonly label: string,
        saved: GaugeReading | undefined,
        private readonly save: (reading: GaugeReading) => void,
        now: number,
    ) {
        if (isReading(saved)) {
            this.last = saved;
            this.lastSampleAt = saved.time;
        }
        this.resume(now);
    }

    /** The device appeared (a reconnect, another interface, a restart): continue from a recent reading, or start over. */
    resume(now: number): void {
        const last = this.last;
        if (!last || now - this.lastSampleAt >= HOLD_MS) {
            this.reset();
            return;
        }
        // A reading from the time slots: their clock continues from it.
        const slots = this.model.timeSlots;
        if (
            this.stableSince === undefined &&
            slots &&
            last.state === 'charging' &&
            last.millivolts >= slots.detectionMillivolts &&
            last.percentage > (this.model.level(last.millivolts, 'charging') ?? 0)
        ) {
            this.stableSince = last.time - (this.model.chargeTimeOf(last.percentage) / SLOT_MINUTES_PER_MINUTE) * 60_000;
        }
        // After a restart the saved reading is what is on screen (as G HUB, which shows its estimate).
        this.shown ??= { percentage: last.percentage, state: last.state };
        Log.info('battery', `${this.label}: continuing from ${last.percentage}% (${last.state})`);
    }

    /** A voltage sample; returns the percentage to show, undefined when the model has none. */
    sample(millivolts: number, state: ChargeState, now: number): number | undefined {
        if (now - this.lastSampleAt >= HOLD_MS) {
            this.reset();
        }
        this.lastSampleAt = now;
        let value = this.estimate(millivolts, state, now);
        const last = this.last;
        if (last && last.state === 'discharging' && state === 'charging') {
            if (this.holdUntil === 0) {
                this.holdUntil = now + HOLD_MS;
                Log.info('battery', `${this.label}: now charging; keeping ${last.percentage}% for 5 minutes`);
            }
            if (now < this.holdUntil) {
                return this.show(this.shown?.percentage ?? last.percentage, state);
            }
        }
        this.holdUntil = 0;
        if (value === undefined) {
            return undefined;
        }
        if (last && last.state === state) {
            value = state === 'charging' ? Math.max(value, last.percentage) : Math.min(value, last.percentage);
        }
        const shown = this.show(value, state);
        if (!last || last.percentage !== value || last.state !== state) {
            this.last = { percentage: value, state, millivolts, time: now };
            this.save(this.last);
            const bounded = shown !== value ? `, showing ${shown}% (as when the charger was plugged in or unplugged)` : '';
            Log.info('battery', `${this.label}: ${millivolts} mV ${state} → ${value}%${bounded}`);
        }
        return shown;
    }

    /** The percentage on screen: bounded by the one shown when the state last changed (not across full). */
    private show(value: number, state: ChargeState): number {
        const before = this.shown;
        if (state === 'full' || before?.state === 'full') {
            this.bound = undefined;
        } else if (before && before.state !== state) {
            this.bound = before.percentage;
        }
        const bound = this.bound;
        const percentage = bound === undefined ? value : state === 'charging' ? Math.max(value, bound) : Math.min(value, bound);
        this.shown = { percentage, state };
        return percentage;
    }

    private reset(): void {
        this.last = undefined;
        this.holdUntil = 0;
        this.bound = undefined;
        this.shown = undefined;
        this.stableSince = undefined;
        this.window = [];
    }

    private estimate(millivolts: number, state: ChargeState, now: number): number | undefined {
        if (state !== 'charging') {
            this.stableSince = undefined;
            this.window = [];
        }
        if (state === 'full') {
            return 100;
        }
        let value = this.model.level(millivolts, state);
        const slots = this.model.timeSlots;
        if (state === 'charging' && slots) {
            this.window.push({ time: now, millivolts });
            while (this.window.length > 1 && this.window[1].time <= now - STABLE_WINDOW_MS) {
                this.window.shift();
            }
            if (millivolts < slots.detectionMillivolts) {
                this.stableSince = undefined;
            } else if (this.stableSince === undefined) {
                const reference = this.window[0].time <= now - STABLE_WINDOW_MS ? this.window[0] : undefined;
                if (reference && millivolts - reference.millivolts < slots.minimumChangeMillivolts) {
                    // Continue from a percentage already shown above the curve's.
                    const shown = this.last?.state === 'charging' ? this.last.percentage : 0;
                    const start = shown > (value ?? 0) ? this.model.chargeTimeOf(shown) : 0;
                    this.stableSince = now - (start / SLOT_MINUTES_PER_MINUTE) * 60_000;
                    Log.info('battery', `${this.label}: constant-voltage phase at ${millivolts} mV, time slots from ${start} min`);
                } else {
                    Log.info('battery', `${this.label}: ${millivolts} mV charging, waiting for the voltage to settle`);
                }
            }
            if (this.stableSince !== undefined) {
                const timed = this.model.chargeTimeLevel(((now - this.stableSince) / 60_000) * SLOT_MINUTES_PER_MINUTE);
                if (timed !== undefined) {
                    value = Math.max(value ?? 0, timed);
                }
            }
        }
        // As in Options+, only a full battery is 100.
        return value === undefined ? undefined : Math.min(99, value);
    }
}

function isReading(r: GaugeReading | undefined): r is GaugeReading {
    return (
        typeof r === 'object' &&
        r !== null &&
        typeof r.percentage === 'number' &&
        typeof r.millivolts === 'number' &&
        typeof r.time === 'number' &&
        (r.state === 'charging' || r.state === 'discharging' || r.state === 'full')
    );
}
