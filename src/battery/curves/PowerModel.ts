/** What the device reports about charging, as far as the voltage model is concerned. */
export type ChargeState = 'discharging' | 'charging' | 'full';

/** [volts, percent] points by ascending voltage, percent never decreasing. */
type Curve = readonly (readonly [number, number])[];

/**
 * G HUB's estimate for the constant-voltage end of a charge, where the voltage no longer moves
 * (`<charging_time_slots>`): a percentage per time since that phase began.
 */
export interface ChargeTimeSlots {
    /** The phase can begin once the voltage is at least this… */
    readonly detectionMillivolts: number;
    /** …and has stopped rising by this much (`stable_state_minimum_voltage_change`). */
    readonly minimumChangeMillivolts: number;
    /** [minutes, percent] by ascending time. */
    readonly slots: readonly (readonly [number, number])[];
}

/**
 * A G HUB battery power model (`battery.xml` in a device depot): a discharge curve and, for
 * most devices, a charging curve, both turning a voltage into a state of charge.
 *
 * Discharge curve formats: `default` rows are `minutes, volts, mWh drawn`, read as the
 * remaining energy; `direct` rows are `volts, percent`. Charging curve formats: `default` rows
 * are `volts, percent`; `charging_topping` has an `<ascending>` section in that form (used here)
 * and a `<descending>` constant-voltage section that a voltage alone cannot place.
 */
export class PowerModel {
    private constructor(
        /** The product id the model names (`<powermodel pid>`). */
        readonly pid: number,
        private readonly discharge: Curve,
        private readonly charging: Curve | undefined,
        readonly timeSlots: ChargeTimeSlots | undefined,
    ) {}

    /** The model in `xml`, or undefined when it has no usable discharge curve. */
    static parse(xml: string): PowerModel | undefined {
        const text = xml.replace(/<!--[\s\S]*?-->/g, '');
        const pid = /<powermodel\b[^>]*\bpid="0x([0-9a-f]+)"/i.exec(text);
        const discharge = PowerModel.dischargeCurve(text);
        if (!pid || !discharge) {
            return undefined;
        }
        return new PowerModel(parseInt(pid[1], 16), discharge, PowerModel.chargingCurve(text), PowerModel.chargeTimeSlots(text));
    }

    /**
     * The state of charge for a voltage, in percent: while discharging, the discharge curve
     * interpolated and rounded; while charging, the charging curve's first point at or above the
     * voltage, as G HUB does (undefined without a charging curve).
     */
    level(millivolts: number, state: 'discharging' | 'charging'): number | undefined {
        const volts = millivolts / 1000;
        if (state === 'charging') {
            return this.charging ? stepUp(this.charging, volts) : undefined;
        }
        return Math.max(0, Math.round(interpolate(this.discharge, volts)));
    }

    /**
     * The time slots' percentage `minutes` into the constant-voltage phase: the last slot whose
     * time has passed (a slot is reached after its time, not at it, as G HUB does); undefined
     * before the first slot.
     */
    chargeTimeLevel(minutes: number): number | undefined {
        let level: number | undefined;
        for (const [m, p] of this.timeSlots?.slots ?? []) {
            if (m < minutes) {
                level = p;
            }
        }
        return level;
    }

    /** The time into the constant-voltage phase at which the time slots reach `percent`. */
    chargeTimeOf(percent: number): number {
        const slots = this.timeSlots?.slots ?? [];
        return (slots.find(([, p]) => p >= percent) ?? slots[slots.length - 1])?.[0] ?? 0;
    }

    private static dischargeCurve(text: string): Curve | undefined {
        const s = section(text, 'discharge');
        if (!s) {
            return undefined;
        }
        if (/\bformat="direct"/.test(s.attrs)) {
            return curve(rows(s.body, 2).map(([v, p]) => [v, p]), 'mean');
        }
        // default: minutes, volts, mWh drawn so far.
        const r = rows(s.body, 3);
        const total = Math.max(0, ...r.map((x) => x[2]));
        if (total <= 0) {
            return undefined;
        }
        return curve(r.map(([, v, e]) => [v, 100 * (1 - e / total)]), 'mean');
    }

    private static chargingCurve(text: string): Curve | undefined {
        const s = section(text, 'charging');
        if (!s) {
            return undefined;
        }
        const body = section(s.body, 'ascending')?.body ?? s.body;
        // While charging the voltage stops rising (constant voltage); the first, lowest
        // percentage at a voltage keeps the reading from running ahead of the charge.
        return curve(rows(body, 2).map(([v, p]) => [v, p]), 'first');
    }

    private static chargeTimeSlots(text: string): ChargeTimeSlots | undefined {
        const s = section(text, 'charging_time_slots');
        if (!s) {
            return undefined;
        }
        const attr = (name: string): number | undefined => {
            const m = new RegExp(`\\b${name}="([0-9.]+)"`).exec(s.attrs);
            return m ? parseFloat(m[1]) : undefined;
        };
        const detectionMillivolts = attr('stable_state_detection_voltage');
        const minimumChangeMillivolts = attr('stable_state_minimum_voltage_change');
        const slots = rows(s.body, 2)
            .map(([m, p]) => [m, p] as const)
            .sort((a, b) => a[0] - b[0]);
        if (detectionMillivolts === undefined || minimumChangeMillivolts === undefined || slots.length === 0) {
            return undefined;
        }
        return { detectionMillivolts, minimumChangeMillivolts, slots };
    }
}

/** The attributes and the content of the first `<tag …>…</tag>`. */
function section(text: string, tag: string): { attrs: string; body: string } | undefined {
    const m = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`).exec(text);
    return m ? { attrs: m[1], body: m[2] } : undefined;
}

/** Numeric CSV rows with at least `columns` values. */
function rows(body: string, columns: number): number[][] {
    return body
        .replace(/<!\[CDATA\[|\]\]>/g, '\n')
        .split(/\r?\n/)
        .map((line) => line.split(',').map((x) => parseFloat(x)))
        .filter((r) => r.length >= columns && r.slice(0, columns).every((x) => Number.isFinite(x)));
}

/**
 * Points sorted by voltage, one per voltage (`mean` of the percentages measured at it, or the
 * `first` one listed), and percentages made non-decreasing so that a lookup is monotonic.
 */
function curve(points: [number, number][], duplicates: 'mean' | 'first'): Curve | undefined {
    const byVolt = new Map<number, number[]>();
    for (const [v, p] of points) {
        const list = byVolt.get(v) ?? [];
        list.push(p);
        byVolt.set(v, list);
    }
    const out: [number, number][] = [...byVolt.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([v, ps]) => [v, duplicates === 'first' ? ps[0] : ps.reduce((s, x) => s + x, 0) / ps.length]);
    for (let i = 1; i < out.length; i++) {
        out[i][1] = Math.max(out[i][1], out[i - 1][1]);
    }
    return out.length >= 2 ? out : undefined;
}

/** Linear interpolation, clamped to the ends of the curve. */
function interpolate(c: Curve, volts: number): number {
    if (volts <= c[0][0]) {
        return c[0][1];
    }
    for (let i = 1; i < c.length; i++) {
        const [v1, p1] = c[i];
        if (volts <= v1) {
            const [v0, p0] = c[i - 1];
            return p0 + ((p1 - p0) * (volts - v0)) / (v1 - v0);
        }
    }
    return c[c.length - 1][1];
}

/** The percentage of the first point at or above `volts`; above the curve, its last point's. */
function stepUp(c: Curve, volts: number): number {
    return (c.find(([v]) => v >= volts - 1e-9) ?? c[c.length - 1])[1];
}
