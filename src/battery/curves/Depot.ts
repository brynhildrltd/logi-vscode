import * as https from 'https';

/** Logitech G HUB's public update pipeline (an S3 bucket behind CloudFront). */
export const PIPELINE = 'https://updates.ghub.logitechg.com';

/** A depot container: `u32le magic`, `u32le index length`, JSON `{files: [{name}]}`, then each file as `u32le length` + bytes. */
const DEPOT_MAGIC = 0x20170110;
/** An access-controlled (AES-GCM encrypted) file; the extension does not decrypt these. */
const ENCRYPTED_MAGIC = 0x20210521;
/** Enough for the index of every device depot; the core depot's index is read separately. */
const HEAD_BYTES = 4096;
const ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;

const agent = new https.Agent({ keepAlive: true, maxSockets: 8 });

/** Close idle connections to the pipeline. */
export function closeConnections(): void {
    agent.destroy();
}

/** GET `url` (whole, or the inclusive byte `range`), retried a few times. */
export async function get(url: string, range?: readonly [number, number]): Promise<Buffer> {
    let error: unknown;
    for (let i = 0; i < ATTEMPTS; i++) {
        try {
            return await getOnce(url, range);
        } catch (e) {
            error = e;
        }
    }
    throw error;
}

function getOnce(url: string, range?: readonly [number, number]): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const headers: Record<string, string> = range ? { Range: `bytes=${range[0]}-${range[1]}` } : {};
        const req = https.get(url, { agent, headers, timeout: TIMEOUT_MS }, (res) => {
            if (res.statusCode !== (range ? 206 : 200)) {
                res.resume();
                reject(new Error(`GET ${url}: HTTP ${res.statusCode}`));
                return;
            }
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(new Error(`GET ${url}: timed out`)));
        req.on('error', reject);
    });
}

export function isEncrypted(data: Buffer): boolean {
    return data.length >= 4 && data.readUInt32LE(0) === ENCRYPTED_MAGIC;
}

/** UTF-8 text without a byte-order mark. */
export function text(data: Buffer): string {
    return data.toString('utf8').replace(/^﻿/, '');
}

/** A depot on the pipeline, read with byte ranges so that only the wanted files are fetched. */
export class Depot {
    private constructor(
        readonly url: string,
        readonly files: readonly string[],
        private readonly dataStart: number,
    ) {}

    static async open(url: string): Promise<Depot> {
        const head = await get(url, [0, HEAD_BYTES - 1]);
        if (head.length < 8 || head.readUInt32LE(0) !== DEPOT_MAGIC) {
            throw new Error(`${url}: not a depot`);
        }
        const length = head.readUInt32LE(4);
        const index = 8 + length <= head.length ? head.subarray(8, 8 + length) : await get(url, [8, 8 + length - 1]);
        const parsed = JSON.parse(text(index)) as { files?: { name?: unknown }[] };
        const files = (parsed.files ?? []).map((f) => String(f.name));
        return new Depot(url, files, 8 + length);
    }

    /**
     * The files whose names `want` accepts. Files are stored back to back, so each one before
     * the last wanted file costs one 4-byte read of its length.
     */
    async read(want: (name: string) => boolean): Promise<Map<string, Buffer>> {
        const out = new Map<string, Buffer>();
        let last = -1;
        this.files.forEach((name, i) => {
            if (want(name)) {
                last = i;
            }
        });
        let offset = this.dataStart;
        for (let i = 0; i <= last; i++) {
            const length = (await get(this.url, [offset, offset + 3])).readUInt32LE(0);
            if (want(this.files[i])) {
                out.set(this.files[i], length > 0 ? await get(this.url, [offset + 4, offset + 4 + length - 1]) : Buffer.alloc(0));
            }
            offset += 4 + length;
        }
        return out;
    }
}
