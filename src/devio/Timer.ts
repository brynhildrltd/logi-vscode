import { Publisher } from './events';

/** A one-shot or repeating timer that publishes `Timer.TimerEvent`. */
export class Timer {
    readonly timerEventPublisher = new Publisher<Timer.TimerEvent>();
    private handle: NodeJS.Timeout | undefined;

    start(intervalMs: number, repeat = false): void {
        this.stop();
        const fire = () => this.timerEventPublisher.publish((s) => s.onTimer?.(this));
        this.handle = repeat
            ? setInterval(fire, intervalMs)
            : setTimeout(() => {
                  this.handle = undefined;
                  fire();
              }, intervalMs);
    }

    stop(): void {
        if (this.handle) {
            clearTimeout(this.handle);
            clearInterval(this.handle);
            this.handle = undefined;
        }
    }

    isRunning(): boolean {
        return this.handle !== undefined;
    }
}

export namespace Timer {
    export interface TimerEvent {
        onTimer(timer: Timer): void;
    }
}

export function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Uniform integer in [0, 32767], the range of the C runtime's `rand()`. */
export function rand(): number {
    return Math.floor(Math.random() * 0x8000);
}
