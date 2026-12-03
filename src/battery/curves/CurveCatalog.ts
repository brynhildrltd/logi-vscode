import * as fs from 'fs';
import * as path from 'path';
import { Log, errorText } from '../../devio/events';
import { Depot, PIPELINE, get, isEncrypted, text } from './Depot';
import { PowerModel } from './PowerModel';

/** The G HUB build on the public Windows channel; its depots hold the device power models. */
const UPDATE_PATH = `${PIPELINE}/pipeline/v2/update/ghub14/win/public`;
/** How often the pipeline is asked whether G HUB has a new build. */
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Parallel depot reads during a scan. */
const SCAN_WORKERS = 6;
/** Depots that are not devices: application, driver, SDK, firmware and data depots. */
const NOT_A_DEVICE =
    /^(core|core_.*|applet_.*|audio_.*|lua_scripting|gl|gl_resources|driver_.*|di_ffb|trueforce_sdk|wheel_sdk|release_notes|profile_strings|logi_.*|wow_samples|.*_dfu|.*_strings|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** A depot file that holds a power model: `battery.xml`, `battery_0ab5.xml`, `battery/battery.xml`, … */
const POWER_MODEL_FILE = /(^|\/)[^/]*battery[^/]*\.xml$/i;
/**
 * The G Pro Wireless model, used for a device without its own. Its discharge curve is the one
 * behind the generic Li-ion tables of Linux (`hidpp20_map_battery_capacity`) and Solaar.
 */
const GENERAL_PID = 0x4079;

export interface CurveCatalogOptions {
    /** Whether models may be downloaded from the pipeline; read on every check. */
    download(): boolean;
    /** G HUB's installed depots (`%ProgramData%\LGHUB\depots`), read before anything is downloaded. */
    localDepots?: string;
}

/** `catalog.json` in the storage folder: the G HUB build last scanned and the models it had. */
interface CatalogFile {
    buildId: number;
    checked: number;
    /** Power model files relative to the storage folder, `/`-separated, mirroring their depot URL: `depots/<uuid>/<depot>/<file>`. */
    files: string[];
}

/**
 * Finds the G HUB power model for a device. Sources, in order: a local G HUB installation; the
 * models cached in the extension's storage; the G HUB update pipeline, scanned once per G HUB build
 * (every device depot, so the requests do not reveal which device is in use) and cached like G HUB
 * caches its depots.
 */
export class CurveCatalog {
    private readonly models = new Map<number, PowerModel>();
    private loading?: Promise<void>;
    private checking?: Promise<void>;
    private lastCheck = 0;

    constructor(
        private readonly storageDir: string,
        private readonly options: CurveCatalogOptions,
    ) {}

    /**
     * Read the models on disk (a local G HUB installation, then the cache), once. Started at
     * activation so that a device's lookup finds them ready (while VS Code starts, other
     * extensions' work can hold up file reads). Nothing is downloaded.
     */
    load(): Promise<void> {
        return (this.loading ??= (async () => {
            this.readLocal();
            await this.readCache();
        })());
    }

    /** The model for a device with these product ids, else the general model, else undefined. */
    async find(pids: readonly number[]): Promise<PowerModel | undefined> {
        await this.load();
        if (this.options.download() && Date.now() - this.lastCheck >= CHECK_INTERVAL_MS) {
            const check = (this.checking ??= this.check().finally(() => (this.checking = undefined)));
            if (!this.lookup(pids)) {
                await check; // a device without a model waits for it; otherwise the check runs behind
            }
        }
        return this.lookup(pids) ?? this.models.get(GENERAL_PID);
    }

    private lookup(pids: readonly number[]): PowerModel | undefined {
        for (const pid of pids) {
            const model = this.models.get(pid);
            if (model) {
                return model;
            }
        }
        return undefined;
    }

    /** Add the model in `xml`; a model already known for its pid is kept unless `replace`. */
    private add(xml: string, source: string, replace = false): void {
        const model = PowerModel.parse(xml);
        if (model && (replace || !this.models.has(model.pid))) {
            this.models.set(model.pid, model);
            Log.debug('curves', `power model 0x${model.pid.toString(16).padStart(4, '0')} from ${source}`);
        }
    }

    /** G HUB keeps installed depots unpacked: `<localDepots>/<build>/<depot>/[<folder>/]battery….xml`. */
    private readLocal(): void {
        const root = this.options.localDepots;
        if (!root || !fs.existsSync(root)) {
            return;
        }
        try {
            for (const build of subfolders(root)) {
                for (const depot of subfolders(path.join(root, build)).filter((d) => !NOT_A_DEVICE.test(d))) {
                    const dir = path.join(root, build, depot);
                    const candidates = [
                        ...files(dir).map((f) => [f, f]),
                        ...subfolders(dir).flatMap((s) => files(path.join(dir, s)).map((f) => [`${s}/${f}`, path.join(s, f)])),
                    ];
                    for (const [name, rel] of candidates) {
                        if (POWER_MODEL_FILE.test(name)) {
                            this.add(fs.readFileSync(path.join(dir, rel), 'utf8').replace(/^﻿/, ''), path.join(dir, rel));
                        }
                    }
                }
            }
        } catch (e) {
            Log.info('curves', `reading G HUB's depots failed: ${errorText(e)}`);
        }
    }

    private async readCache(): Promise<void> {
        const catalog = await this.readCatalog();
        if (!catalog) {
            return;
        }
        this.lastCheck = catalog.checked;
        // Read together, added in the catalog's order (the first model per pid is kept).
        const texts = await Promise.all(
            catalog.files.map((file) => fs.promises.readFile(path.join(this.storageDir, file), 'utf8').catch((e: unknown) => e)),
        );
        catalog.files.forEach((file, i) => {
            const t = texts[i];
            try {
                if (typeof t !== 'string') {
                    throw t;
                }
                this.add(t, 'cache');
            } catch (e) {
                Log.info('curves', `cached ${file} unreadable: ${errorText(e)}`);
            }
        });
    }

    /** Ask the pipeline for its current build; scan it if it is not the cached one. */
    private async check(): Promise<void> {
        try {
            const update = JSON.parse(text(await get(`${UPDATE_PATH}/update.json`))) as { buildId?: number; version?: string };
            const catalog = await this.readCatalog();
            if (catalog && catalog.buildId === update.buildId) {
                await this.writeCatalog({ ...catalog, checked: Date.now() });
            } else {
                Log.info('curves', `scanning G HUB ${update.version ?? '?'} (build ${update.buildId}) for battery power models`);
                const { files, failures } = await this.scan();
                if (failures === 0) {
                    await this.writeCatalog({ buildId: update.buildId ?? 0, checked: Date.now(), files });
                    await this.prune(files);
                } else {
                    // Keep the old files too, and leave the build unscanned so that the next check retries.
                    const all = [...new Set([...(catalog?.files ?? []), ...files])].sort();
                    await this.writeCatalog({ buildId: catalog?.buildId ?? 0, checked: Date.now(), files: all });
                }
                Log.info('curves', `found ${files.length} power models${failures ? `, ${failures} depots unreadable` : ''}`);
            }
            this.lastCheck = Date.now();
        } catch (e) {
            // Offline or the pipeline changed: keep what is cached, try again on the next check.
            this.lastCheck = Date.now();
            Log.info('curves', `G HUB update pipeline unavailable: ${errorText(e)}`);
        }
    }

    /** Read every device depot's power model files into the cache: their cache paths, and how many depots failed. */
    private async scan(): Promise<{ files: string[]; failures: number }> {
        const details = JSON.parse(text(await get(`${UPDATE_PATH}/details.json`))) as {
            depots?: { name?: string; url?: string }[];
        };
        const queue = (details.depots ?? []).filter((d) => d.name && d.url && !NOT_A_DEVICE.test(d.name));
        const files: string[] = [];
        let failures = 0;
        const worker = async (): Promise<void> => {
            for (let d = queue.shift(); d; d = queue.shift()) {
                try {
                    const depot = await Depot.open(PIPELINE + d.url);
                    for (const [name, data] of await depot.read((f) => POWER_MODEL_FILE.test(f))) {
                        if (isEncrypted(data)) {
                            continue;
                        }
                        const xml = text(data);
                        const rel = [...depotDir(d.url as string), ...name.split('/')].join('/');
                        await fs.promises.mkdir(path.dirname(path.join(this.storageDir, rel)), { recursive: true });
                        await fs.promises.writeFile(path.join(this.storageDir, rel), xml);
                        files.push(rel);
                        this.add(xml, d.url as string, true);
                    }
                } catch (e) {
                    failures++;
                    Log.debug('curves', `${d.name}: ${errorText(e)}`);
                }
            }
        };
        await Promise.all(Array.from({ length: SCAN_WORKERS }, worker));
        return { files: files.sort(), failures };
    }

    /** Remove cached depots that the current build no longer has. */
    private async prune(keep: string[]): Promise<void> {
        const keepUuids = new Set(keep.map((f) => f.split('/')[1]));
        const depots = path.join(this.storageDir, 'depots');
        for (const uuid of await fs.promises.readdir(depots).catch(() => [] as string[])) {
            if (!keepUuids.has(uuid)) {
                await fs.promises.rm(path.join(depots, uuid), { recursive: true, force: true });
            }
        }
    }

    private async readCatalog(): Promise<CatalogFile | undefined> {
        try {
            const c = JSON.parse(await fs.promises.readFile(path.join(this.storageDir, 'catalog.json'), 'utf8')) as CatalogFile;
            return typeof c.buildId === 'number' && Array.isArray(c.files) ? c : undefined;
        } catch {
            return undefined;
        }
    }

    private async writeCatalog(c: CatalogFile): Promise<void> {
        await fs.promises.mkdir(this.storageDir, { recursive: true });
        await fs.promises.writeFile(path.join(this.storageDir, 'catalog.json'), JSON.stringify(c, undefined, 1));
    }
}

/** `/depots/<uuid>/<name>.depot` → `['depots', '<uuid>', '<name>']`. */
function depotDir(url: string): string[] {
    const parts = url.split('/').filter((p) => p);
    return ['depots', parts[1] ?? 'unknown', (parts[2] ?? 'depot').replace(/\.depot$/, '')];
}

function subfolders(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
}
