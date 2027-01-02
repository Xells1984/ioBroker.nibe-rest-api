/*
 * Created with @iobroker/create-adapter v3.1.2
 */

import * as utils from "@iobroker/adapter-core";
import { Buffer } from "node:buffer";
import * as https from "node:https";
import * as tls from "node:tls";

type AidMode = "off" | "on";
type SmartMode = "normal" | "away";

interface DeviceSummary {
    deviceIndex: number;
    aidMode: AidMode;
    smartMode: SmartMode;
    product: {
        serialNumber: string;
        name: string;
        manufacturer: string;
        firmwareId: string;
    };
}

interface DevicesResponse {
    devices: DeviceSummary[];
}

interface PointMetadata {
    type: "metadata";
    variableId: number;
    variableType: string;
    variableSize: string;
    unit: string;
    modbusRegisterType: string;
    shortUnit: string;
    isWritable: boolean;
    divisor: number;
    decimal: number;
    modbusRegisterID: number;
    minValue: number;
    maxValue: number;
    intDefaultValue: number;
    change: number;
    stringDefaultValue: string;
}

interface PointDataValue {
    type: "datavalue";
    isOk: boolean;
    variableId: number;
    integerValue?: number;
    stringValue?: string;
}

interface PointValue {
    title: string;
    description: string;
    metadata: PointMetadata;
    datavalue: PointDataValue;
}

type PointsResponse = Record<string, unknown>;

interface NotificationEntry {
    alarmId: number;
    description: string;
    header: string;
    severity: number;
    time: string;
    equipName: string;
}

interface NotificationsResponse {
    alarms: NotificationEntry[];
}

type RequestMethod = "GET" | "POST" | "PATCH";

interface RequestOptions {
    method?: RequestMethod;
    path: string;
    body?: unknown;
}

interface UpsertStateOptions {
    name?: string;
    type?: ioBroker.CommonType;
    role?: string;
    read?: boolean;
    write?: boolean;
    unit?: string;
    desc?: string;
    min?: number;
    max?: number;
    states?: ioBroker.StateCommon["states"];
    native?: Record<string, unknown>;
}

interface WritablePointDescriptor {
    deviceId: string;
    pointId: number;
    metadata: PointMetadata;
}

interface PointStateDescriptor {
    deviceId: string;
    pointId: number;
}

interface DeviceModeDescriptor {
    deviceId: string;
    kind: "aidMode" | "smartMode";
}

interface NormalizedPointEntry {
    pointId: number;
    point: PointValue;
}

interface ErrorResponsePayload {
    error?: unknown;
}

interface DiscoveredPointCatalogEntry {
    deviceId: string;
    deviceName: string;
    pointId: number;
    title: string;
    writable: boolean;
    unit: string;
    stateId: string;
    currentValue: ioBroker.StateValue;
}

interface KnownDeviceEntry {
    deviceId: string;
    deviceName: string;
}

interface CustomPointPollScheduleEntry {
    enabled: boolean;
    deviceId?: string;
    pointId: number;
    intervalMs: number;
}

interface ConfiguredCustomPointPollEntry {
    enabled: boolean;
    deviceId?: string;
    pointId: number;
    intervalProfileId?: string;
}

interface DiscoveryRequestConfig {
    baseUrl?: string;
    username?: string;
    password?: string;
    basicAuth?: string;
    ignoreTlsErrors?: boolean;
    certFingerprint?: string;
    deviceIds?: string;
}

interface MessagePayload {
    command?: string;
    message?: unknown;
    from?: string;
    callback?: ioBroker.MessageCallback | ioBroker.MessageCallbackInfo;
}

/** Error of an API request. Without status code or with a server error the heat pump is not available. */
class ApiRequestError extends Error {
    public readonly isConnectionError: boolean;

    public constructor(
        message: string,
        public readonly statusCode?: number,
    ) {
        super(message);
        this.isConnectionError = statusCode === undefined || statusCode >= 500;
    }
}

type PointWriteResultValue = string | number | boolean | Record<string, unknown> | null;
type CachedStateSnapshot = Pick<ioBroker.SettableState, "val" | "ack" | "q">;
const NO_ENABLED_DEVICES_MARKER = "__none__";

/** Raw values the heat pump reports for sensors that are not connected. */
const NOT_CONNECTED_VALUES: Record<string, number> = {
    s16: -32768,
    u16: 65535,
    s32: -2147483648,
    u32: 4294967295,
};

/**
 * Known errors in the metadata of the firmware. They are only corrected while the heat pump reports exactly the wrong
 * value, so a fix by the manufacturer is not affected.
 */
const METADATA_CORRECTIONS: Record<
    number,
    { wrong: Partial<PointMetadata>; correct: Partial<PointMetadata> } | undefined
> = {
    // PV power: one step is 10 W, not 1 kW
    29258: { wrong: { unit: "kW", divisor: 1 }, correct: { divisor: 100, decimal: 2 } },
    // Maximum compressor frequency: the raw value already is the frequency in Hz
    259: { wrong: { unit: "Hz", divisor: 100 }, correct: { divisor: 1 } },
    // Stop temperature of the periodic hot water increase (legionella protection): 55 °C, not 5.5 °C
    3702: { wrong: { divisor: 10, minValue: 55 }, correct: { minValue: 550 } },
};

const SECONDS_PER_DAY = 86_400;
/** Dates are reported as days since 2010-01-01. */
const DATE_OFFSET_MS = Date.UTC(2010, 0, 1);

const INVISIBLE_WORD_JOINERS =
    /\u00AD|\u034F|\u061C|\u115F|\u1160|\u17B4|\u17B5|\u180B|\u180C|\u180D|\u200B|\u200C|\u200D|\u200E|\u200F|\u202A|\u202B|\u202C|\u202D|\u202E|\u2060|\u2061|\u2062|\u2063|\u2064|\u2065|\u2066|\u2067|\u2068|\u2069|\u206A|\u206B|\u206C|\u206D|\u206E|\u206F|\uFE00|\uFE01|\uFE02|\uFE03|\uFE04|\uFE05|\uFE06|\uFE07|\uFE08|\uFE09|\uFE0A|\uFE0B|\uFE0C|\uFE0D|\uFE0E|\uFE0F|\uFEFF/gu;
const COMBINING_MARKS = /[\u0300-\u036f]/g;

/** ioBroker adapter for synchronizing NIBE heat pump data via the local REST API. */
export class NibeRestApi extends utils.Adapter {
    private static readonly API_REQUEST_TIMEOUT_MS = 15000;
    /** Limit for the complete request, so a very slow response cannot block polling forever. */
    private static readonly API_TOTAL_TIMEOUT_MS = 120_000;
    /** Waiting times after consecutive connection errors, so a blocked heat pump gets time to recover. */
    private static readonly CONNECTION_RETRY_SECONDS = [60, 60, 120, 300];
    /** Pause after the start, so several restarts in a row do not put load on the heat pump. */
    private static readonly START_DELAY_MS = 3000;
    /** A running request may finish before the adapter stops. Has to be shorter than "stopTimeout" in io-package.json. */
    private static readonly STOP_GRACE_MS = 8000;
    private static readonly MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
    /** ioBroker quality code "device not connected". */
    private static readonly QUALITY_NOT_CONNECTED = 0x42;
    /** ioBroker quality code "sensor not connected". */
    private static readonly QUALITY_SENSOR_NOT_CONNECTED = 0x82;
    private pollTimer: ioBroker.Timeout | undefined;
    private customPollTimer: ioBroker.Timeout | undefined;
    private pollInProgress = false;
    private customPollInProgress = false;
    private readonly writablePoints = new Map<string, WritablePointDescriptor>();
    private readonly deviceModes = new Map<string, DeviceModeDescriptor>();
    private readonly loggedUnknownPointShapes = new Set<string>();
    private readonly lastSuccessfulWrites = new Map<string, number>();
    private readonly objectDefinitionCache = new Map<string, string>();
    private readonly stateValueCache = new Map<string, CachedStateSnapshot>();
    private readonly pointStateIndex = new Map<string, string>();
    private readonly pointStateDescriptors = new Map<string, PointStateDescriptor>();
    private readonly customPollLastRun = new Map<string, number>();
    private readonly unresolvedCustomPolls = new Set<string>();
    private readonly missingPointKeys = new Set<string>();
    private readonly devicesWithLoadedPaths = new Set<string>();
    /** Time of the last write attempt per state, used to ignore older poll responses. */
    private readonly lastWriteAttempts = new Map<string, number>();
    /** End of the last queued request, the heat pump must not get several requests at the same time. */
    private requestQueue: Promise<unknown> = Promise.resolve();
    private readonly serialNumbers = new Set<string>();
    /** All messages use this logger, so that logs can be shared without the serial number of the heat pump. */
    private readonly logger = {
        debug: (message: string): void => this.log.debug(this.maskSerialNumbers(message)),
        info: (message: string): void => this.log.info(this.maskSerialNumbers(message)),
        warn: (message: string): void => this.log.warn(this.maskSerialNumbers(message)),
        error: (message: string): void => this.log.error(this.maskSerialNumbers(message)),
    };
    private abortActiveRequest: (() => void) | undefined;
    private stopping = false;
    private connectionErrorCount = 0;
    private tlsHintLogged = false;
    private lastPollError = "";

    /**
     * Creates the adapter instance with the standard ioBroker lifecycle handlers.
     *
     * @param options Adapter options supplied by ioBroker during startup or tests.
     */
    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({
            ...options,
            name: "nibe-rest-api",
        });

        this.on("ready", this.onReady.bind(this));
        this.on("stateChange", this.onStateChange.bind(this));
        this.on("unload", this.onUnload.bind(this));
        this.on("message" as never, this.onMessage.bind(this) as never);
    }

    private async onReady(): Promise<void> {
        for (const entry of [
            ...(this.config.discoveredPointCatalog ?? []),
            ...(this.config.deviceDisplayNames ?? []),
        ]) {
            this.rememberSerialNumber(entry.deviceId);
        }
        await this.setCachedStateValue("info.connection", false, true);
        await this.setObjectNotExistsAsync("info.lastSync", {
            type: "state",
            common: {
                name: "Last successful synchronization",
                type: "string",
                role: "date",
                read: true,
                write: false,
            },
            native: {},
        });
        await this.setObjectNotExistsAsync("info.lastError", {
            type: "state",
            common: {
                name: "Last error message",
                type: "string",
                role: "text",
                read: true,
                write: false,
            },
            native: {},
        });

        if (!this.config.baseUrl?.trim()) {
            this.logger.error("Missing base URL. Please configure the adapter first.");
            await this.setCachedStateValue("info.lastError", "Missing base URL", true);
            return;
        }

        if (!this.getAuthorizationHeaderValue()) {
            this.logger.error("Missing authentication. Configure username/password or a Basic auth hash.");
            await this.setCachedStateValue("info.lastError", "Missing authentication", true);
            return;
        }

        this.subscribeStates("devices.*");
        // ioBroker restarts the instance after every configuration change, so cleaning up once at startup is sufficient.
        await this.cleanupStaleDeviceFolders();
        await this.cleanupDisabledConfiguredPoints();
        this.logLoadedCustomPollSchedules();
        this.pollTimer = this.setTimeout(() => {
            void this.pollApi();
        }, NibeRestApi.START_DELAY_MS);
    }

    /**
     * Lets a running request finish before the adapter stops. Cutting it off could block the interface of the heat pump.
     *
     * @param callback Has to be called when everything is cleaned up.
     */
    private onUnload(callback: () => void): void {
        this.stopping = true;
        try {
            this.clearTimeout(this.pollTimer);
            this.clearTimeout(this.customPollTimer);
            this.pollTimer = undefined;
            this.customPollTimer = undefined;
        } catch (error) {
            this.logger.error(`Error during unloading: ${(error as Error).message}`);
        }

        if (!this.abortActiveRequest) {
            callback();
            return;
        }

        // The timers of the adapter cannot be used any more while it is stopping.
        const timeout = new Promise<void>(resolve =>
            AbortSignal.timeout(NibeRestApi.STOP_GRACE_MS).addEventListener("abort", () => resolve()),
        );
        void Promise.race([this.requestQueue, timeout]).then(() => {
            this.abortActiveRequest?.();
            callback();
        });
    }

    private async onStateChange(id: string, state: ioBroker.State | null | undefined): Promise<void> {
        if (!state || state.ack) {
            return;
        }

        const stateId = id.replace(`${this.namespace}.`, "");

        const isMode = this.deviceModes.has(stateId);
        if (!isMode && !this.writablePoints.has(stateId)) {
            this.logger.warn(
                `Value for ${stateId} was not written: the state is read-only or the heat pump has not been reached yet`,
            );
            return;
        }

        if (!this.isWriteReleased(stateId)) {
            this.logger.warn(`Value for ${stateId} was not written: writing is not released in the adapter settings`);
            await this.restoreConfirmedValue(stateId);
            return;
        }

        // The state currently holds the unconfirmed value of the user. Forget the cached value,
        // so that the value reported by the heat pump is always written back and acknowledged.
        const confirmedState = this.stateValueCache.get(stateId);
        const previousAttempt = this.lastWriteAttempts.get(stateId);
        this.stateValueCache.delete(stateId);

        try {
            this.ensureWriteLockElapsed(stateId);

            if (isMode) {
                await this.handleModeWrite(stateId, state.val);
            } else {
                await this.handlePointWrite(stateId, state.val);
            }
        } catch (error) {
            // Nothing was sent, e.g. because of the write lock. Reading back would only put load on the heat pump.
            if (confirmedState && this.lastWriteAttempts.get(stateId) === previousAttempt) {
                this.logger.error(`Failed to process write for ${stateId}: ${(error as Error).message}`);
                await this.setCachedStateValue(
                    "info.lastError",
                    this.maskSerialNumbers((error as Error).message),
                    true,
                );
                await this.setCachedState(stateId, { ...confirmedState, ack: true });
                return;
            }
            await this.recoverFromFailedWrite(stateId, error as Error, confirmedState);
        }
    }

    private async restoreConfirmedValue(stateId: string): Promise<void> {
        const confirmedState = this.stateValueCache.get(stateId);
        if (confirmedState) {
            // Without the cached value the state is always written, it currently holds the value of the user.
            this.stateValueCache.delete(stateId);
            await this.setCachedState(stateId, { ...confirmedState, ack: true });
        }
    }

    private isWriteReleased(stateId: string): boolean {
        if (this.deviceModes.has(stateId)) {
            return this.areModesReleased();
        }
        const descriptor = this.writablePoints.get(stateId);
        return !!descriptor && this.isPointReleased(descriptor.deviceId, descriptor.pointId);
    }

    private areModesReleased(): boolean {
        return !this.config.restrictWrites || this.config.allowModeWrites === true;
    }

    private isPointReleased(deviceId: string, pointId: number): boolean {
        if (!this.config.restrictWrites) {
            return true;
        }
        return (this.config.discoveredPointCatalog ?? []).some(
            entry =>
                entry.writeAllowed === true && entry.deviceId?.trim() === deviceId && Number(entry.pointId) === pointId,
        );
    }

    /**
     * Reserves the write lock directly before a request is sent, so that parallel writes cannot bypass it.
     * It stays active if the result is unknown (e.g. timeout), because the value may have been written.
     *
     * @param stateId State that is written.
     * @returns Function that releases the lock if the heat pump explicitly rejected the value.
     */
    private reserveWriteLock(stateId: string): () => void {
        const previousWrite = this.lastSuccessfulWrites.get(stateId);
        this.lastSuccessfulWrites.set(stateId, this.now());
        this.lastWriteAttempts.set(stateId, this.now());

        return () => {
            if (previousWrite === undefined) {
                this.lastSuccessfulWrites.delete(stateId);
            } else {
                this.lastSuccessfulWrites.set(stateId, previousWrite);
            }
        };
    }

    /**
     * Sends a write request. The lock is released if the heat pump refused the request with a client error (4xx),
     * because then nothing was written.
     *
     * @param stateId State that is written.
     * @param options Request to send.
     * @returns Response and function to release the write lock.
     */
    private async sendWriteRequest<T>(
        stateId: string,
        options: RequestOptions,
    ): Promise<{ response: T; releaseWriteLock: () => void }> {
        const releaseWriteLock = this.reserveWriteLock(stateId);
        try {
            const response = await this.apiRequest<T>(options);
            return { response, releaseWriteLock };
        } catch (error) {
            const statusCode = (error as Partial<ApiRequestError>).statusCode ?? 0;
            if (statusCode >= 400 && statusCode < 500) {
                releaseWriteLock();
            }
            throw error;
        } finally {
            this.lastWriteAttempts.set(stateId, this.now());
        }
    }

    private async recoverFromFailedWrite(
        stateId: string,
        error: Error,
        confirmedState: CachedStateSnapshot | undefined,
    ): Promise<void> {
        this.logger.error(`Failed to process write for ${stateId}: ${error.message}`);

        try {
            await this.setCachedStateValue("info.lastError", this.maskSerialNumbers(error.message), true);
            await this.refreshSingleState(stateId);
        } catch (refreshError) {
            this.logger.warn(`Could not read back ${stateId} after failed write: ${(refreshError as Error).message}`);
            if (!confirmedState) {
                return;
            }
            try {
                // Show the last confirmed value instead of the one that never reached the heat pump.
                await this.setCachedState(stateId, {
                    val: confirmedState.val,
                    ack: true,
                    q: NibeRestApi.QUALITY_NOT_CONNECTED,
                });
            } catch (restoreError) {
                this.logger.warn(`Could not restore ${stateId}: ${(restoreError as Error).message}`);
            }
        }
    }

    private rememberSerialNumber(serialNumber: unknown): void {
        const text = typeof serialNumber === "string" ? serialNumber.trim() : "";
        // Shorter texts are no serial numbers and would make messages unreadable
        if (text.length >= 6) {
            this.serialNumbers.add(text);
        }
    }

    private maskSerialNumbers(message: string): string {
        let masked = message;
        for (const serialNumber of this.serialNumbers) {
            // The last digits are kept to distinguish several heat pumps
            masked = masked.replaceAll(serialNumber, `***${serialNumber.slice(-3)}`);
        }
        return masked;
    }

    private async onMessage(obj: MessagePayload): Promise<void> {
        if (!obj.command) {
            return;
        }

        try {
            if (obj.command === "discoverPoints") {
                this.logger.debug(
                    `Received admin message discoverPoints from ${obj.from ?? "unknown"} with callback ${obj.callback ? "yes" : "no"}`,
                );
                const payload = this.isRecord(obj.message) ? obj.message : {};
                const discoveryConfig: DiscoveryRequestConfig = {
                    baseUrl: this.readString(payload.baseUrl)?.trim(),
                    username: this.readString(payload.username),
                    password: this.readString(payload.password),
                    basicAuth: this.readString(payload.basicAuth)?.trim(),
                    ignoreTlsErrors: typeof payload.ignoreTlsErrors === "boolean" ? payload.ignoreTlsErrors : undefined,
                    certFingerprint: this.readString(payload.certFingerprint)?.trim(),
                    deviceIds: this.readString(payload.deviceIds)?.trim(),
                };
                const catalog = await this.buildDiscoveredPointCatalog(
                    discoveryConfig.baseUrl ? discoveryConfig : undefined,
                );
                this.logger.debug(`Discovery finished with ${catalog.length} point(s)`);
                this.sendMessageResponse(obj, catalog);
                return;
            }

            if (obj.command === "getKnownDevices") {
                const devices = await this.getKnownDevicesFromObjects();
                this.sendMessageResponse(obj, devices);
            }
        } catch (error) {
            this.logger.debug(
                `Admin message ${obj.command} failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            this.sendMessageResponse(obj, { error: (error as Error).message });
        }
    }

    /** Monotonic time in milliseconds, which is not affected if the system clock is changed. */
    private now(): number {
        return performance.timeOrigin + performance.now();
    }

    private isConnectionError(error: unknown): boolean {
        return (error as Partial<ApiRequestError>)?.isConnectionError === true;
    }

    private scheduleNextPoll(connectionLost = false): void {
        if (this.stopping) {
            return;
        }
        if (this.pollTimer) {
            this.clearTimeout(this.pollTimer);
        }
        const configuredSeconds = Math.min(Math.max(Number(this.config.pollInterval) || 1800, 10), 86_400);
        const retrySeconds = NibeRestApi.CONNECTION_RETRY_SECONDS;
        const retryIndex = Math.min(Math.max(this.connectionErrorCount, 1), retrySeconds.length) - 1;
        const intervalSeconds = connectionLost
            ? Math.min(configuredSeconds, retrySeconds[retryIndex])
            : configuredSeconds;
        this.pollTimer = this.setTimeout(() => {
            void this.pollApi();
        }, intervalSeconds * 1000);
    }

    private scheduleNextCustomPoll(): void {
        if (this.stopping) {
            return;
        }
        if (this.customPollTimer) {
            this.clearTimeout(this.customPollTimer);
        }
        this.customPollTimer = this.setTimeout(() => {
            void this.runCustomPointPolls();
        }, 1000);
    }

    private async pollApi(): Promise<void> {
        this.logger.debug("pollApi started");
        if (this.pollInProgress) {
            this.logger.debug("Polling still running, skipping this cycle");
            this.scheduleNextPoll();
            return;
        }

        this.pollInProgress = true;
        let connectionLost = false;
        const pollStartedAt = Date.now();

        try {
            const devicesRequestStartedAt = this.now();
            this.logger.debug("pollApi requesting /api/v1/devices");
            const devicesResponse = await this.apiRequest<DevicesResponse>({ path: "/api/v1/devices" });
            this.logger.debug("pollApi received /api/v1/devices response");
            const devicesResponseDurationMs = Math.round(this.now() - devicesRequestStartedAt);
            const devices = this.filterConfiguredDevices(this.getDeviceList(devicesResponse));
            this.logger.debug(
                `Poll devices response in ${devicesResponseDurationMs}ms, ${devices.length} device(s) selected from ${devicesResponse.devices.length}`,
            );

            for (const device of devices) {
                await this.syncDevice(device, devicesRequestStartedAt);
            }

            this.connectionErrorCount = 0;
            await this.setCachedStateValue("info.connection", true, true);
            await this.setCachedStateValue("info.lastSync", new Date().toISOString(), true);
            await this.setCachedStateValue("info.lastError", "", true);
            if (this.lastPollError) {
                this.logger.info("Connection to the heat pump restored");
                this.lastPollError = "";
            }
        } catch (error) {
            connectionLost = this.isConnectionError(error);
            this.connectionErrorCount = connectionLost ? this.connectionErrorCount + 1 : 0;
            await this.reportPollError(error as Error);
        } finally {
            this.logger.debug(`Poll cycle finished in ${Date.now() - pollStartedAt}ms`);
            this.pollInProgress = false;
            this.scheduleNextPoll(connectionLost);
            this.scheduleNextCustomPoll();
        }
    }

    private async reportPollError(error: Error): Promise<void> {
        if (this.stopping) {
            return;
        }
        // Retries happen every few minutes, so the same error is only logged once.
        this.logger[this.lastPollError === error.message ? "debug" : "error"](`Polling failed: ${error.message}`);
        this.lastPollError = error.message;
        await this.setCachedStateValue("info.connection", false, true);
        await this.setCachedStateValue("info.lastError", this.maskSerialNumbers(error.message), true);
    }

    private async runCustomPointPolls(): Promise<void> {
        // While the connection is lost, only the complete poll checks if the heat pump is available again.
        if (this.customPollInProgress || this.pollInProgress || this.lastPollError) {
            this.scheduleNextCustomPoll();
            return;
        }

        const schedules = this.getCustomPointPollSchedules();
        if (!schedules.length) {
            this.scheduleNextCustomPoll();
            return;
        }

        this.customPollInProgress = true;

        try {
            const now = this.now();

            for (const schedule of schedules) {
                const resolvedStateIds = this.resolveCustomPollStateIds(schedule);
                if (!resolvedStateIds.length) {
                    const unresolvedKey = `${schedule.deviceId ?? "*"}:${schedule.pointId}`;
                    if (!this.unresolvedCustomPolls.has(unresolvedKey)) {
                        this.unresolvedCustomPolls.add(unresolvedKey);
                        this.logger.debug(
                            `Custom point poll could not yet resolve point ${schedule.pointId} on ${schedule.deviceId ?? "all devices"}. A full poll must discover the point first.`,
                        );
                    }
                    continue;
                }

                this.unresolvedCustomPolls.delete(`${schedule.deviceId ?? "*"}:${schedule.pointId}`);

                for (const stateId of resolvedStateIds) {
                    const scheduleKey = `${stateId}:${schedule.intervalMs}`;
                    const lastRun = this.customPollLastRun.get(scheduleKey) ?? 0;
                    if (now - lastRun < schedule.intervalMs) {
                        continue;
                    }

                    this.logger.debug(
                        `Custom point poll triggered for ${stateId} (point ${schedule.pointId}, device ${schedule.deviceId ?? "auto"}, interval ${Math.round(schedule.intervalMs / 1000)}s)`,
                    );
                    // Also set after errors, otherwise an unreachable heat pump would be queried every second.
                    this.customPollLastRun.set(scheduleKey, this.now());
                    try {
                        await this.refreshSingleState(stateId);
                    } catch (error) {
                        this.logger.debug(`Custom point poll of ${stateId} failed: ${(error as Error).message}`);
                        // A status code proves that the heat pump is reachable, even if this point fails.
                        if (
                            this.isConnectionError(error) &&
                            (error as Partial<ApiRequestError>).statusCode === undefined
                        ) {
                            await this.reportPollError(error as Error);
                            this.scheduleNextPoll(true);
                            return;
                        }
                    }
                }
            }
        } catch (error) {
            this.logger.debug(`Custom point polling failed: ${(error as Error).message}`);
        } finally {
            this.customPollInProgress = false;
            this.scheduleNextCustomPoll();
        }
    }

    private async buildDiscoveredPointCatalog(
        discoveryConfig?: DiscoveryRequestConfig,
    ): Promise<DiscoveredPointCatalogEntry[]> {
        const cachedCatalog = await this.buildDiscoveredPointCatalogFromObjects();
        if (cachedCatalog.length && !discoveryConfig?.baseUrl) {
            return cachedCatalog;
        }

        const devicesResponse = await this.apiRequest<DevicesResponse>({ path: "/api/v1/devices" }, discoveryConfig);
        const devices = this.filterConfiguredDevices(this.getDeviceList(devicesResponse), discoveryConfig?.deviceIds);
        const catalog: DiscoveredPointCatalogEntry[] = [];

        for (const device of devices) {
            const deviceId = device.product.serialNumber || String(device.deviceIndex);
            const deviceName = device.product.name || deviceId;
            const points = await this.apiRequest<PointsResponse>(
                {
                    path: `/api/v1/devices/${encodeURIComponent(deviceId)}/points`,
                },
                discoveryConfig,
            );

            for (const [pointKey, rawPoint] of Object.entries(points)) {
                const pointId = Number(pointKey);
                if (!Number.isFinite(pointId)) {
                    continue;
                }

                const point = this.normalizePointValue(rawPoint, pointId);
                if (!this.isValidPointValue(point)) {
                    continue;
                }

                catalog.push({
                    deviceId,
                    deviceName,
                    pointId,
                    title: point.title || `Point ${pointId}`,
                    writable: point.metadata.isWritable,
                    unit: this.normalizePointUnit(point.metadata.shortUnit || point.metadata.unit),
                    stateId: this.getPointStateBaseName(point.title),
                    currentValue: this.convertPointToStateValue(point),
                });
            }
        }

        return catalog.sort(
            (left, right) =>
                left.deviceId.localeCompare(right.deviceId) ||
                left.pointId - right.pointId ||
                left.title.localeCompare(right.title),
        );
    }

    private async buildDiscoveredPointCatalogFromObjects(): Promise<DiscoveredPointCatalogEntry[]> {
        const objects = await this.getAdapterObjectsAsync();
        const catalog: DiscoveredPointCatalogEntry[] = [];
        const productNamesByDeviceId = new Map<string, string>();

        for (const [objectId, object] of Object.entries(objects)) {
            if (object.type !== "state" || !objectId.endsWith(".product.name") || !this.isRecord(object.native)) {
                continue;
            }

            const deviceId = this.readString(object.native.deviceId)?.trim();
            if (!deviceId) {
                continue;
            }

            const stateId = objectId.startsWith(`${this.namespace}.`)
                ? objectId.slice(this.namespace.length + 1)
                : objectId;
            const state = await this.getStateAsync(stateId).catch(() => null);
            const productName = this.readString(state?.val)?.trim();
            if (productName) {
                productNamesByDeviceId.set(deviceId, productName);
            }
        }

        for (const [, object] of Object.entries(objects)) {
            if (object.type !== "state" || !this.isRecord(object.native)) {
                continue;
            }

            const pointId = Number(object.native.pointId);
            const deviceId = this.readString(object.native.deviceId)?.trim();
            if (!Number.isFinite(pointId) || !deviceId) {
                continue;
            }

            const commonName =
                typeof object.common.name === "string"
                    ? object.common.name
                    : this.isRecord(object.common.name)
                      ? this.readString(object.common.name.en) || this.readString(object.common.name.de)
                      : undefined;
            const title = this.readString(object.native.title)?.trim() || commonName || `Point ${pointId}`;
            // "write" is also false if the point is not released in the settings
            const isWritable = this.readBoolean(object.native.isWritable) ?? object.common.write === true;
            const unit = typeof object.common.unit === "string" ? this.normalizePointUnit(object.common.unit) : "";
            const stateId = object._id.startsWith(`${this.namespace}.`)
                ? object._id.slice(this.namespace.length + 1)
                : object._id;

            catalog.push({
                deviceId,
                deviceName:
                    this.readString(object.native.deviceName)?.trim() ||
                    productNamesByDeviceId.get(deviceId) ||
                    deviceId,
                pointId,
                title,
                writable: isWritable,
                unit,
                stateId,
                currentValue: null,
            });
        }

        return catalog.sort(
            (left, right) =>
                left.deviceId.localeCompare(right.deviceId) ||
                left.pointId - right.pointId ||
                left.title.localeCompare(right.title),
        );
    }

    private async getKnownDevicesFromObjects(): Promise<KnownDeviceEntry[]> {
        const objects = await this.getAdapterObjectsAsync();
        const devices = new Map<string, string>();

        for (const [objectId, object] of Object.entries(objects)) {
            if (object.type !== "state" || !objectId.endsWith(".product.name") || !this.isRecord(object.native)) {
                continue;
            }

            const deviceId = this.readString(object.native.deviceId)?.trim();
            if (!deviceId) {
                continue;
            }

            const stateId = objectId.startsWith(`${this.namespace}.`)
                ? objectId.slice(this.namespace.length + 1)
                : objectId;
            const state = await this.getStateAsync(stateId).catch(() => null);
            devices.set(deviceId, this.readString(state?.val)?.trim() || deviceId);
        }

        return Array.from(devices.entries())
            .map(([deviceId, deviceName]) => ({ deviceId, deviceName }))
            .sort(
                (left, right) =>
                    left.deviceName.localeCompare(right.deviceName) || left.deviceId.localeCompare(right.deviceId),
            );
    }

    /**
     * Another service at the address or a starting heat pump may answer without a device list. This must not count as
     * a successful connection.
     *
     * @param response Response of /api/v1/devices.
     */
    private getDeviceList(response: DevicesResponse | undefined): DeviceSummary[] {
        if (!Array.isArray(response?.devices)) {
            throw new ApiRequestError("Unexpected response of the API: no list of devices");
        }
        for (const device of response.devices) {
            this.rememberSerialNumber(device?.product?.serialNumber);
        }
        return response.devices;
    }

    private filterConfiguredDevices(devices: DeviceSummary[], deviceIdsOverride?: string): DeviceSummary[] {
        const configuredIds = (deviceIdsOverride ?? this.config.deviceIds)
            ?.split(",")
            .map(id => id.trim())
            .filter(Boolean);

        if (configuredIds?.includes(NO_ENABLED_DEVICES_MARKER)) {
            return [];
        }

        if (!configuredIds?.length) {
            return devices;
        }

        const configuredSet = new Set(configuredIds);
        return devices.filter(
            device => configuredSet.has(String(device.deviceIndex)) || configuredSet.has(device.product.serialNumber),
        );
    }

    private async syncDevice(device: DeviceSummary, requestedAt: number): Promise<void> {
        const deviceId = device.product.serialNumber || String(device.deviceIndex);
        const deviceDisplayName = this.getDeviceDisplayName(deviceId, this.config, device.product.name || deviceId);
        const devicePath = this.getDevicePath(deviceId, this.config);
        const syncStartedAt = Date.now();

        await this.ensureDeviceObjects(devicePath, deviceId, deviceDisplayName);
        await this.syncDeviceSummary(devicePath, deviceId, device, requestedAt);
        await this.syncPoints(devicePath, deviceId);

        let notificationsUpdated = false;
        if (this.config.fetchNotifications) {
            try {
                await this.syncNotifications(devicePath, deviceId);
                notificationsUpdated = true;
            } catch (error) {
                this.logger.warn(`Could not read notifications of device ${deviceId}: ${(error as Error).message}`);
            }
        }

        if (!notificationsUpdated) {
            // Otherwise an old alarm would look like a current one.
            await this.flagOutdatedState(`${devicePath}.notifications.activeCount`);
            await this.flagOutdatedState(`${devicePath}.notifications.json`);
        }

        this.logger.debug(`Poll device ${deviceId} synchronized in ${Date.now() - syncStartedAt}ms`);
    }

    private async ensureDeviceObjects(devicePath: string, deviceId: string, deviceDisplayName: string): Promise<void> {
        await this.upsertChannel(devicePath, deviceDisplayName || "Device", {
            deviceId,
            isDeviceRoot: true,
        });
        await this.upsertChannel(`${devicePath}.product`, "Product", { deviceId });
        await this.upsertChannel(`${devicePath}.points`, "Points", { deviceId });
        await this.upsertChannel(`${devicePath}.points.readOnly`, "Read-only points", { deviceId });
        await this.upsertChannel(`${devicePath}.points.writable`, "Writable points", { deviceId });
        await this.upsertChannel(`${devicePath}.notifications`, "Notifications", { deviceId });
    }

    private async upsertChannel(id: string, name: string, native: Record<string, unknown> = {}): Promise<void> {
        const channelDefinition: ioBroker.SettableObject = {
            type: "channel",
            common: { name },
            native,
        };
        await this.upsertObjectIfNeeded(id, channelDefinition);
    }

    private async syncDeviceSummary(
        devicePath: string,
        deviceId: string,
        device: DeviceSummary,
        requestedAt: number,
    ): Promise<void> {
        await this.upsertState(`${devicePath}.deviceIndex`, {
            name: "Device index",
            role: "value",
            type: "number",
            read: true,
            write: false,
            native: { deviceId },
        });
        await this.upsertState(`${devicePath}.aidMode`, {
            name: "Aid mode",
            role: "text",
            type: "string",
            read: true,
            write: this.areModesReleased(),
            states: {
                off: "off",
                on: "on",
            },
            native: { deviceId },
        });
        await this.upsertState(`${devicePath}.smartMode`, {
            name: "Smart mode",
            role: "text",
            type: "string",
            read: true,
            write: this.areModesReleased(),
            states: {
                normal: "normal",
                away: "away",
            },
            native: { deviceId },
        });
        await this.upsertState(`${devicePath}.product.serialNumber`, {
            name: "Serial number",
            role: "text",
            type: "string",
            read: true,
            write: false,
            native: { deviceId },
        });
        await this.upsertState(`${devicePath}.product.name`, {
            name: "Name",
            role: "text",
            type: "string",
            read: true,
            write: false,
            native: { deviceId },
        });
        await this.upsertState(`${devicePath}.product.manufacturer`, {
            name: "Manufacturer",
            role: "text",
            type: "string",
            read: true,
            write: false,
            native: { deviceId },
        });
        await this.upsertState(`${devicePath}.product.firmwareId`, {
            name: "Firmware ID",
            role: "text",
            type: "string",
            read: true,
            write: false,
            native: { deviceId },
        });

        this.deviceModes.set(`${devicePath}.aidMode`, { deviceId, kind: "aidMode" });
        this.deviceModes.set(`${devicePath}.smartMode`, { deviceId, kind: "smartMode" });

        await this.setCachedStateValue(`${devicePath}.deviceIndex`, device.deviceIndex, true);
        for (const kind of ["aidMode", "smartMode"] as const) {
            if ((this.lastWriteAttempts.get(`${devicePath}.${kind}`) ?? 0) < requestedAt) {
                await this.setCachedStateValue(`${devicePath}.${kind}`, device[kind], true);
            }
        }
        await this.setCachedStateValue(`${devicePath}.product.serialNumber`, device.product.serialNumber, true);
        await this.setCachedStateValue(`${devicePath}.product.name`, device.product.name, true);
        await this.setCachedStateValue(`${devicePath}.product.manufacturer`, device.product.manufacturer, true);
        await this.setCachedStateValue(`${devicePath}.product.firmwareId`, device.product.firmwareId, true);
    }

    private async syncPoints(devicePath: string, deviceId: string): Promise<void> {
        await this.loadKnownPointPaths(devicePath, deviceId);
        const pointsRequestStartedAt = this.now();
        const points = await this.apiRequest<PointsResponse>({
            path: `/api/v1/devices/${encodeURIComponent(deviceId)}/points`,
        });
        const pointsResponseDurationMs = Math.round(this.now() - pointsRequestStartedAt);
        if (!this.isRecord(points)) {
            throw new ApiRequestError("Unexpected response of the API: no list of points");
        }
        const pointsPreparationStartedAt = Date.now();

        let skippedPoints = 0;
        const normalizedPoints: NormalizedPointEntry[] = [];
        const discoveredPointKeys = new Set<string>();

        for (const [pointKey, rawPoint] of Object.entries(points)) {
            const pointId = Number(pointKey);
            if (!Number.isFinite(pointId)) {
                continue;
            }

            const point = this.normalizePointValue(rawPoint, pointId);
            if (!this.isValidPointValue(point)) {
                skippedPoints++;
                this.logUnknownPointShapeOnce(deviceId, pointId, rawPoint);
                continue;
            }

            normalizedPoints.push({ pointId, point });
        }

        const pointNameCounts = new Map<string, number>();
        for (const { point } of normalizedPoints) {
            const pointGroup = point.metadata.isWritable ? "writable" : "readOnly";
            const baseName = this.getPointStateBaseName(point.title);
            const countKey = `${pointGroup}:${baseName}`;
            pointNameCounts.set(countKey, (pointNameCounts.get(countKey) ?? 0) + 1);
        }

        const usedPaths = new Set(this.pointStateIndex.values());
        for (const { pointId, point } of normalizedPoints) {
            if (!this.isDiscoveredPointEnabled(deviceId, pointId)) {
                continue;
            }
            const pointGroupPath = point.metadata.isWritable
                ? `${devicePath}.points.writable`
                : `${devicePath}.points.readOnly`;
            const baseName = this.getPointStateBaseName(point.title);
            const countKey = `${point.metadata.isWritable ? "writable" : "readOnly"}:${baseName}`;
            const pointStateId = (pointNameCounts.get(countKey) ?? 0) > 1 ? `${baseName}_${pointId}` : baseName;
            const pointIndexKey = this.getPointIndexKey(deviceId, pointId);
            const previousPath = this.pointStateIndex.get(pointIndexKey);
            // Keep a known path, so that scripts and recordings survive changed titles and incomplete responses.
            let pointPath = previousPath?.startsWith(`${pointGroupPath}.`)
                ? previousPath
                : `${pointGroupPath}.${pointStateId}`;
            if (pointPath !== previousPath && usedPaths.has(pointPath)) {
                pointPath = `${pointGroupPath}.${baseName}_${pointId}`;
            }
            usedPaths.add(pointPath);
            if (previousPath && previousPath !== pointPath) {
                this.pointStateDescriptors.delete(previousPath);
                this.writablePoints.delete(previousPath);
                // Already flagged states were reported before, e.g. before a restart.
                if (await this.flagOutdatedState(previousPath)) {
                    this.logger.info(
                        `Point ${pointId} moved from ${previousPath} to ${pointPath}, because the heat pump changed its write access. The old data point is no longer updated.`,
                    );
                }
            }

            const isWritable = point.metadata.isWritable && this.isPointReleased(deviceId, pointId);
            await this.upsertState(pointPath, {
                name: point.title || `Point ${pointId}`,
                role: this.determinePointRole({ ...point.metadata, isWritable }),
                type: this.determineIoBrokerType(point.metadata),
                read: true,
                write: isWritable,
                unit: this.normalizePointUnit(point.metadata.shortUnit || point.metadata.unit) || undefined,
                desc: this.buildPointDescription(point, pointId),
                native: {
                    pointId,
                    deviceId,
                    title: point.title,
                    isWritable: point.metadata.isWritable,
                    variableId: point.metadata.variableId,
                },
            });

            if (point.metadata.isWritable) {
                this.writablePoints.set(pointPath, {
                    deviceId,
                    pointId,
                    metadata: point.metadata,
                });
            } else {
                this.writablePoints.delete(pointPath);
            }

            this.pointStateIndex.set(pointIndexKey, pointPath);
            this.pointStateDescriptors.set(pointPath, { deviceId, pointId });
            discoveredPointKeys.add(pointIndexKey);

            // The response is older than a value that was written in the meantime.
            if ((this.lastWriteAttempts.get(pointPath) ?? 0) >= pointsRequestStartedAt) {
                continue;
            }

            await this.setCachedState(pointPath, {
                val: this.convertPointToStateValue(point),
                ack: true,
                q: this.getPointQuality(point),
            });
        }

        if (skippedPoints > 0) {
            this.logger.debug(`Skipped ${skippedPoints} invalid points on device ${deviceId}`);
        }

        await this.markMissingPoints(deviceId, discoveredPointKeys);

        this.logger.debug(
            `Poll points for device ${deviceId}: response ${pointsResponseDurationMs}ms, preparation ${Date.now() - pointsPreparationStartedAt}ms, ${normalizedPoints.length} point(s)`,
        );
    }

    private async loadKnownPointPaths(devicePath: string, deviceId: string): Promise<void> {
        if (this.devicesWithLoadedPaths.has(deviceId)) {
            return;
        }

        const objects = await this.getAdapterObjectsAsync();
        for (const [objectId, object] of Object.entries(objects)) {
            const stateId = objectId.startsWith(`${this.namespace}.`)
                ? objectId.slice(this.namespace.length + 1)
                : objectId;
            if (
                object.type !== "state" ||
                !this.isRecord(object.native) ||
                object.native.deviceId !== deviceId ||
                typeof object.native.pointId !== "number" ||
                !stateId.startsWith(`${devicePath}.points.`)
            ) {
                continue;
            }

            const pointIndexKey = this.getPointIndexKey(deviceId, object.native.pointId);
            const knownPath = this.pointStateIndex.get(pointIndexKey);
            // If old versions left several objects for one point, the title stored last matches the current one.
            const isCurrent = stateId.endsWith(
                `.${this.getPointStateBaseName(this.readString(object.native.title) ?? "")}`,
            );
            if (!knownPath || isCurrent) {
                this.pointStateIndex.set(pointIndexKey, stateId);
            }
        }
        this.devicesWithLoadedPaths.add(deviceId);
    }

    /**
     * Flags points that are missing in the current response. The objects are kept on purpose, because deleting them
     * would also delete their custom settings (e.g. history/influxdb) after a single incomplete response.
     *
     * @param deviceId Device the response belongs to.
     * @param receivedPointKeys Index keys of all points contained in the response.
     */
    private async markMissingPoints(deviceId: string, receivedPointKeys: Set<string>): Promise<void> {
        let newlyMissing = 0;

        for (const [pointIndexKey, stateId] of this.pointStateIndex.entries()) {
            if (!pointIndexKey.startsWith(`${deviceId}:`)) {
                continue;
            }
            if (receivedPointKeys.has(pointIndexKey)) {
                this.missingPointKeys.delete(pointIndexKey);
                continue;
            }
            if (this.missingPointKeys.has(pointIndexKey)) {
                continue;
            }

            this.missingPointKeys.add(pointIndexKey);
            newlyMissing++;
            await this.flagOutdatedState(stateId);
        }

        if (newlyMissing > 0) {
            this.logger.warn(
                `${newlyMissing} known point(s) are missing in the response of device ${deviceId}. Their objects are kept.`,
            );
        }
    }

    private async syncNotifications(devicePath: string, deviceId: string): Promise<void> {
        const notificationsRequestStartedAt = Date.now();
        const notifications = await this.apiRequest<NotificationsResponse>({
            path: `/api/v1/devices/${encodeURIComponent(deviceId)}/notifications`,
        });
        const alarms = Array.isArray(notifications?.alarms) ? notifications.alarms : [];
        const notificationsResponseDurationMs = Date.now() - notificationsRequestStartedAt;
        const notificationsPreparationStartedAt = Date.now();

        await this.upsertState(`${devicePath}.notifications.activeCount`, {
            name: "Active notifications",
            role: "value",
            type: "number",
            read: true,
            write: false,
        });
        await this.upsertState(`${devicePath}.notifications.json`, {
            name: "Notifications JSON",
            role: "json",
            type: "string",
            read: true,
            write: false,
        });

        await this.setCachedStateValue(`${devicePath}.notifications.activeCount`, alarms.length, true);
        await this.setCachedStateValue(`${devicePath}.notifications.json`, JSON.stringify(alarms), true);
        this.logger.debug(
            `Poll notifications for device ${deviceId}: response ${notificationsResponseDurationMs}ms, preparation ${Date.now() - notificationsPreparationStartedAt}ms, ${alarms.length} alarm(s)`,
        );
    }

    private async handleModeWrite(stateId: string, value: ioBroker.StateValue): Promise<void> {
        const descriptor = this.deviceModes.get(stateId);
        if (!descriptor) {
            return;
        }

        const normalizedValue = String(value);
        const allowedValues = descriptor.kind === "aidMode" ? ["off", "on"] : ["normal", "away"];
        if (!allowedValues.includes(normalizedValue)) {
            throw new Error(
                `Invalid value "${normalizedValue}" for ${descriptor.kind}. Allowed: ${allowedValues.join(", ")}`,
            );
        }

        const path =
            descriptor.kind === "aidMode"
                ? `/api/v1/devices/${encodeURIComponent(descriptor.deviceId)}/aidmode`
                : `/api/v1/devices/${encodeURIComponent(descriptor.deviceId)}/smartmode`;
        // Some firmware versions ignore the documented spelling and expect it in lower case.
        for (const key of [descriptor.kind, descriptor.kind.toLowerCase()]) {
            const body = { [key]: normalizedValue };
            this.logger.debug(`Writing mode ${stateId} via ${path} with payload: ${this.formatUnknownForLog(body)}`);
            try {
                const { response } = await this.sendWriteRequest<unknown>(stateId, { method: "POST", path, body });
                this.logger.debug(`Write response for mode ${stateId}: ${this.formatUnknownForLog(response)}`);
            } catch (error) {
                if (key === descriptor.kind && (error as Partial<ApiRequestError>).statusCode === 400) {
                    continue;
                }
                throw error;
            }
            try {
                await this.refreshSingleState(stateId);
            } catch (error) {
                await this.keepUnverifiedValue(stateId, normalizedValue, error as Error);
                return;
            }
            if (this.stateValueCache.get(stateId)?.val === normalizedValue) {
                return;
            }
        }
        this.logger.warn(
            `${stateId} was written, but the heat pump still reports another value. Check if write access is enabled for the local REST API.`,
        );
    }

    private async handlePointWrite(stateId: string, value: ioBroker.StateValue): Promise<void> {
        const descriptor = this.writablePoints.get(stateId);
        if (!descriptor) {
            return;
        }

        const payload: PointDataValue = {
            type: "datavalue",
            isOk: true,
            variableId: descriptor.pointId,
        };

        if (descriptor.metadata.variableType === "binary") {
            payload.integerValue = this.parseBinaryWriteValue(value);
        } else if (descriptor.metadata.variableType === "time" || descriptor.metadata.variableType === "date") {
            payload.integerValue = this.parseTimeOrDate(value, descriptor.metadata.variableType);
        } else if (this.isStringLikeType(descriptor.metadata.variableType)) {
            if (value == null) {
                throw new Error("Empty value (null) is not allowed");
            }
            payload.stringValue = String(value);
        } else {
            payload.integerValue = this.scalePointWriteValue(value, descriptor.metadata);
        }

        this.logger.debug(
            `Writing point ${stateId} (${descriptor.pointId}) with payload: ${this.formatUnknownForLog(payload)}`,
        );
        const { response: result, releaseWriteLock } = await this.sendWriteRequest<
            Record<string, PointWriteResultValue> | undefined
        >(stateId, {
            method: "PATCH",
            path: `/api/v1/devices/${encodeURIComponent(descriptor.deviceId)}/points`,
            body: [payload],
        });
        this.logger.debug(
            `Write response for point ${stateId} (${descriptor.pointId}): ${this.formatUnknownForLog(result)}`,
        );

        const resultValue = result?.[String(descriptor.pointId)] ?? null;
        if (!this.isAcceptedPointWriteResult(resultValue, descriptor.pointId)) {
            releaseWriteLock();
            throw new Error(`API rejected point ${descriptor.pointId}: ${this.formatApiResultValue(resultValue)}`);
        }

        const updatedPoint = this.extractWritablePointFromWriteResult(resultValue, descriptor.pointId);
        if (updatedPoint) {
            await this.setCachedState(stateId, {
                val: this.convertPointToStateValue(updatedPoint),
                ack: true,
                q: this.getPointQuality(updatedPoint),
            });
            return;
        }

        // The API may confirm a write without applying it, e.g. if it is set to read-only. So compare the real value.
        let currentPoint: PointValue | undefined;
        try {
            currentPoint = await this.refreshSingleState(stateId);
        } catch (error) {
            const writtenValue = this.convertPointToStateValue({
                title: "",
                description: "",
                metadata: descriptor.metadata,
                datavalue: payload,
            });
            await this.keepUnverifiedValue(stateId, writtenValue, error as Error);
            return;
        }
        if (
            currentPoint &&
            (payload.integerValue !== undefined
                ? currentPoint.datavalue.integerValue !== payload.integerValue
                : currentPoint.datavalue.stringValue !== payload.stringValue)
        ) {
            this.logger.warn(
                `Point ${descriptor.pointId} was written, but the heat pump still reports another value. Check if write access is enabled for the local REST API.`,
            );
        }
    }

    /**
     * The heat pump accepted a value, but it could not be read back. Restoring the old value would be wrong, so the new
     * one is kept and flagged until the next poll.
     *
     * @param stateId State that was written.
     * @param value Value accepted by the heat pump.
     * @param error Reason why reading back failed.
     */
    private async keepUnverifiedValue(stateId: string, value: ioBroker.StateValue, error: Error): Promise<void> {
        this.logger.warn(`${stateId} was written, but could not be read back: ${error.message}`);
        await this.setCachedState(stateId, { val: value, ack: true, q: NibeRestApi.QUALITY_NOT_CONNECTED });
    }

    /**
     * Keeps the last value of a state, but flags it as no longer updated.
     *
     * @param stateId State to flag, ignored if it does not exist.
     * @returns Whether the state was flagged now.
     */
    private async flagOutdatedState(stateId: string): Promise<boolean> {
        const lastState = this.stateValueCache.get(stateId) ?? (await this.getStateAsync(stateId));
        if (!lastState || lastState.q === NibeRestApi.QUALITY_NOT_CONNECTED) {
            return false;
        }
        await this.setCachedState(stateId, { val: lastState.val, ack: true, q: NibeRestApi.QUALITY_NOT_CONNECTED });
        return true;
    }

    private async refreshSingleState(stateId: string): Promise<PointValue | undefined> {
        const pointDescriptor = this.writablePoints.get(stateId) ?? this.pointStateDescriptors.get(stateId);
        const requestedAt = this.now();
        // A value written while the request was running is newer than the response.
        const isOutdated = (): boolean => (this.lastWriteAttempts.get(stateId) ?? 0) > requestedAt;
        if (pointDescriptor) {
            const response = await this.apiRequest<unknown>({
                path: `/api/v1/devices/${encodeURIComponent(pointDescriptor.deviceId)}/points/${pointDescriptor.pointId}`,
            });
            const point = this.extractPointValue(response, pointDescriptor.pointId);
            if (!this.isValidPointValue(point)) {
                throw new Error(`Point ${pointDescriptor.pointId} has no metadata or datavalue`);
            }
            if (!isOutdated()) {
                await this.setCachedState(stateId, {
                    val: this.convertPointToStateValue(point),
                    ack: true,
                    q: this.getPointQuality(point),
                });
            }
            return point;
        }

        const deviceDescriptor = this.deviceModes.get(stateId);
        if (deviceDescriptor) {
            const device = await this.apiRequest<DeviceSummary>({
                path: `/api/v1/devices/${encodeURIComponent(deviceDescriptor.deviceId)}`,
            });
            const value = deviceDescriptor.kind === "aidMode" ? device.aidMode : device.smartMode;
            if (!isOutdated()) {
                await this.setCachedStateValue(stateId, value, true);
            }
        }
        return undefined;
    }

    private convertPointToStateValue(point: PointValue): ioBroker.StateValue {
        const { metadata, datavalue } = point;

        if (!datavalue || this.isSensorNotConnected(point)) {
            return null;
        }

        if (metadata.variableType === "binary") {
            return Boolean(datavalue.integerValue);
        }

        if (this.isStringLikeType(metadata.variableType)) {
            return datavalue.stringValue || this.formatTimeOrDate(datavalue.integerValue, metadata.variableType);
        }

        if (typeof datavalue.integerValue === "number") {
            return this.scalePointReadValue(datavalue.integerValue, metadata);
        }

        if (typeof datavalue.stringValue === "string") {
            return datavalue.stringValue;
        }

        return null;
    }

    private isSensorNotConnected({ metadata, datavalue }: PointValue): boolean {
        // The unsigned markers could be a valid setting, so they only count for values that cannot be written.
        return (
            metadata.variableType === "integer" &&
            datavalue.integerValue !== undefined &&
            datavalue.integerValue === NOT_CONNECTED_VALUES[metadata.variableSize] &&
            (datavalue.integerValue < 0 || !metadata.isWritable)
        );
    }

    private getPointQuality(point: PointValue): ioBroker.SettableState["q"] {
        if (this.isSensorNotConnected(point)) {
            return NibeRestApi.QUALITY_SENSOR_NOT_CONNECTED;
        }
        return point.datavalue.isOk ? 0 : 0x01;
    }

    /**
     * Times and dates are reported as numbers: seconds since midnight and days since 2010-01-01.
     *
     * @param value Raw value of the heat pump.
     * @param variableType Type reported by the heat pump.
     * @returns Text like "01:30" or "2026-12-02", empty for other types and invalid values.
     */
    private formatTimeOrDate(value: number | undefined, variableType: string): string {
        if (value === undefined || value < 0) {
            return "";
        }
        if (variableType === "time" && value <= SECONDS_PER_DAY) {
            const parts = [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60];
            return (parts[2] ? parts : parts.slice(0, 2)).map(part => String(part).padStart(2, "0")).join(":");
        }
        if (variableType === "date" && value <= 0xffff) {
            return new Date(DATE_OFFSET_MS + value * SECONDS_PER_DAY * 1000).toISOString().slice(0, 10);
        }
        return "";
    }

    private parseTimeOrDate(value: ioBroker.StateValue, variableType: string): number {
        const text = typeof value === "string" ? value.trim() : "";
        if (variableType === "time") {
            const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(text);
            if (!match) {
                throw new Error(`Invalid time: ${JSON.stringify(value)}. Expected e.g. "01:30"`);
            }
            return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
        }

        const days = (Date.parse(`${text}T00:00:00Z`) - DATE_OFFSET_MS) / (SECONDS_PER_DAY * 1000);
        // The comparison also rejects dates like 2027-02-30
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || this.formatTimeOrDate(days, "date") !== text) {
            throw new Error(`Invalid date: ${JSON.stringify(value)}. Expected e.g. "2027-01-31"`);
        }
        return days;
    }

    private determineIoBrokerType(metadata: PointMetadata): ioBroker.CommonType {
        if (metadata.variableType === "binary") {
            return "boolean";
        }

        if (this.isStringLikeType(metadata.variableType)) {
            return "string";
        }

        return "number";
    }

    private determinePointRole(metadata: PointMetadata): string {
        if (metadata.variableType === "binary") {
            return metadata.isWritable ? "switch" : "indicator";
        }

        if (
            metadata.variableType === "string" ||
            metadata.variableType === "date" ||
            metadata.variableType === "time"
        ) {
            return "text";
        }

        const role = metadata.isWritable ? "level" : "value";
        return metadata.shortUnit === "°C" || metadata.unit === "°C" ? `${role}.temperature` : role;
    }

    private scalePointReadValue(integerValue: number, metadata: PointMetadata): number {
        const divisor = metadata.divisor || 1;
        return integerValue / divisor;
    }

    private parseBinaryWriteValue(value: ioBroker.StateValue): number {
        const normalizedValue = typeof value === "string" ? value.trim().toLowerCase() : value;
        if (
            normalizedValue === true ||
            normalizedValue === 1 ||
            normalizedValue === "true" ||
            normalizedValue === "1"
        ) {
            return 1;
        }
        if (
            normalizedValue === false ||
            normalizedValue === 0 ||
            normalizedValue === "false" ||
            normalizedValue === "0"
        ) {
            return 0;
        }
        throw new Error(`Invalid switch value: ${JSON.stringify(value)}. Allowed: true, false, 1, 0`);
    }

    private scalePointWriteValue(value: ioBroker.StateValue, metadata: PointMetadata): number {
        // Most switches are reported as numbers from 0 to 1.
        if (typeof value === "boolean" && metadata.minValue === 0 && metadata.maxValue === 1) {
            return value ? 1 : 0;
        }

        // Number(null), Number("") and Number(false) are 0 and must never reach the heat pump as a setpoint.
        const numericValue =
            typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
        if (!Number.isFinite(numericValue)) {
            throw new Error(`Invalid numeric value: ${JSON.stringify(value)}`);
        }

        const divisor = metadata.divisor || 1;
        const rawValue = Math.round(numericValue * divisor);

        // Limits are reported unscaled. The firmware uses 0/0 for "no limits declared".
        const { minValue, maxValue } = metadata;
        const hasLimits = !(minValue === 0 && maxValue === 0) && minValue <= maxValue;
        if (hasLimits && (rawValue < minValue || rawValue > maxValue)) {
            throw new Error(
                `Value ${numericValue} is out of range (${minValue / divisor} to ${maxValue / divisor}). Nothing was written.`,
            );
        }

        return rawValue;
    }

    private isStringLikeType(variableType: string): boolean {
        return (
            variableType === "string" ||
            variableType === "time" ||
            variableType === "date" ||
            variableType === "unknown"
        );
    }

    private ensureWriteLockElapsed(stateId: string): void {
        const lockIntervalMs = this.getWriteLockIntervalMs();
        if (lockIntervalMs <= 0) {
            return;
        }

        const lastWrite = this.lastSuccessfulWrites.get(stateId);
        if (!lastWrite) {
            return;
        }

        const elapsedMs = this.now() - lastWrite;
        if (elapsedMs >= lockIntervalMs) {
            return;
        }

        const remainingSeconds = Math.ceil((lockIntervalMs - elapsedMs) / 1000);
        throw new Error(`Write lock active for ${stateId}. Try again in ${remainingSeconds}s`);
    }

    private getWriteLockIntervalMs(): number {
        const configuredSeconds = parseFloat(String(this.config.writeLockInterval));
        return (Number.isFinite(configuredSeconds) ? Math.max(configuredSeconds, 0) : 120) * 1000;
    }

    private getCredentials(
        discoveryConfig?: DiscoveryRequestConfig,
    ): Pick<DiscoveryRequestConfig, "basicAuth" | "username" | "password"> {
        // Stored credentials are only used together with the stored connection settings. A message with its own
        // address (the settings page) has to contain the credentials as well.
        if (discoveryConfig?.baseUrl) {
            return discoveryConfig;
        }

        const { basicAuth, username, password } = this.config;
        return { basicAuth, username, password };
    }

    private getAuthorizationHeaderValue(discoveryConfig?: DiscoveryRequestConfig): string | undefined {
        const { basicAuth, username, password } = this.getCredentials(discoveryConfig);

        if (basicAuth?.trim()) {
            return `Basic ${basicAuth.trim()}`;
        }

        if (!username?.trim() && !password?.trim()) {
            return undefined;
        }

        const token = Buffer.from(`${username ?? ""}:${password ?? ""}`).toString("base64");
        return `Basic ${token}`;
    }

    private getAuthorizationMode(discoveryConfig?: DiscoveryRequestConfig): "basicHash" | "usernamePassword" | "none" {
        const { basicAuth, username, password } = this.getCredentials(discoveryConfig);

        if (basicAuth?.trim()) {
            return "basicHash";
        }

        if (username?.trim() || password?.trim()) {
            return "usernamePassword";
        }

        return "none";
    }

    private formatApiErrorMessage(
        options: RequestOptions,
        requestPath: URL,
        statusCode: number | undefined,
        rawData: string,
        discoveryConfig?: DiscoveryRequestConfig,
    ): string {
        let details = statusCode != null ? `HTTP ${statusCode}` : "request failed";

        try {
            const parsed = rawData ? (JSON.parse(rawData) as ErrorResponsePayload) : undefined;
            if (parsed?.error) {
                details = this.formatUnknownForLog(parsed.error);
            }
        } catch {
            if (rawData) {
                details = rawData;
            }
        }

        const compactDetails = details.slice(0, 300).replace(/\s+/g, " ").trim();
        // The heat pump answers writes with 403 if the API is set to read-only, but does not name this reason.
        const isRefusedWrite = statusCode === 403 && (options.method ?? "GET") !== "GET";
        const hint = isRefusedWrite
            ? ". HTTP 403: The heat pump refused the write access. The local REST API is probably set to read-only, check menu 7.5.15."
            : "";
        const isPinned = !!this.normalizeFingerprint(discoveryConfig?.certFingerprint ?? this.config.certFingerprint);
        const isUnverified = !isPinned && (discoveryConfig?.ignoreTlsErrors ?? this.config.ignoreTlsErrors);
        const tlsMode = `certificate=${isPinned ? "fingerprint checked" : isUnverified ? "not verified" : "strict"}`;
        return `${options.method ?? "GET"} ${requestPath.pathname}${requestPath.search} at ${requestPath.origin} failed: ${compactDetails} (auth=${this.getAuthorizationMode(discoveryConfig)}, ${tlsMode})${hint}`;
    }

    private createHttpsAgent(discoveryConfig?: DiscoveryRequestConfig): https.Agent {
        const ignoreTlsErrors = discoveryConfig?.ignoreTlsErrors ?? this.config.ignoreTlsErrors;
        const expectedFingerprint = this.normalizeFingerprint(
            discoveryConfig?.certFingerprint ?? this.config.certFingerprint,
        );
        const agent = new https.Agent({ rejectUnauthorized: !ignoreTlsErrors });

        if (!ignoreTlsErrors && !expectedFingerprint) {
            return agent;
        }

        // Hand over the socket only after the certificate was checked, so no credentials are sent before.
        const createConnection = (
            connectionOptions: tls.ConnectionOptions,
            callback: (error: Error | null, socket?: tls.TLSSocket) => void,
        ): undefined => {
            const onError = (error: Error): void => callback(error);
            const socket = tls.connect({
                ...connectionOptions,
                // A matching pinned certificate is sufficient, it does not have to be signed by a known CA.
                rejectUnauthorized: !ignoreTlsErrors && !expectedFingerprint,
            });
            socket.setTimeout(NibeRestApi.API_REQUEST_TIMEOUT_MS, () =>
                socket.destroy(new Error(`Connection timeout after ${NibeRestApi.API_REQUEST_TIMEOUT_MS}ms`)),
            );
            socket.once("error", onError);
            socket.once("secureConnect", () => {
                const fingerprint = socket.getPeerCertificate().fingerprint256 ?? "";
                if (expectedFingerprint && this.normalizeFingerprint(fingerprint) !== expectedFingerprint) {
                    socket.destroy(
                        new Error(
                            `Certificate fingerprint does not match. Received SHA-256 fingerprint: ${fingerprint}`,
                        ),
                    );
                    return;
                }
                if (!expectedFingerprint && !this.tlsHintLogged) {
                    this.tlsHintLogged = true;
                    this.logger.info(
                        `The TLS certificate is not verified. To pin it, enter this SHA-256 fingerprint in the adapter settings: ${fingerprint}`,
                    );
                }
                socket.setTimeout(0);
                socket.removeListener("error", onError);
                callback(null, socket);
            });
            return undefined;
        };
        (agent as unknown as { createConnection: typeof createConnection }).createConnection = createConnection;
        return agent;
    }

    private normalizeFingerprint(fingerprint: string | undefined): string {
        const trimmedFingerprint = (fingerprint ?? "").trim();
        if (!trimmedFingerprint) {
            return "";
        }

        // Also accept the output of openssl: "sha256 Fingerprint=AB:CD:..."
        const normalizedFingerprint = trimmedFingerprint.replace(/^.*=/, "").replace(/[\s:]/g, "").toUpperCase();
        if (!/^[0-9A-F]{64}$/.test(normalizedFingerprint)) {
            throw new Error(
                "Invalid certificate fingerprint in the settings. Expected SHA-256 (64 hexadecimal digits).",
            );
        }
        return normalizedFingerprint;
    }

    private async apiRequest<T>(options: RequestOptions, discoveryConfig?: DiscoveryRequestConfig): Promise<T> {
        const request = this.requestQueue.then(() => {
            if (this.stopping) {
                throw new Error("The adapter is stopping");
            }
            return this.sendApiRequest<T>(options, discoveryConfig);
        });
        this.requestQueue = request.catch(() => undefined);
        const response = await request;
        if (this.stopping && !options.method) {
            // Do not process the values any more
            throw new Error("The adapter is stopping");
        }
        return response;
    }

    private async sendApiRequest<T>(options: RequestOptions, discoveryConfig?: DiscoveryRequestConfig): Promise<T> {
        const resolvedBaseUrl = discoveryConfig?.baseUrl?.trim() || this.config.baseUrl;
        const baseUrl = new URL(resolvedBaseUrl);
        if (baseUrl.protocol !== "https:") {
            throw new Error("Only https:// is supported, credentials must not be sent unencrypted");
        }
        const authorization = this.getAuthorizationHeaderValue(discoveryConfig);
        if (!authorization) {
            throw new Error("Missing authentication. Configure username/password or a Basic auth hash.");
        }
        const requestPath = new URL(options.path, `${baseUrl.origin}/`);
        const body = options.body == null ? undefined : JSON.stringify(options.body);
        const headers: Record<string, string> = {
            Accept: "application/json",
            Authorization: authorization,
        };

        if (body) {
            headers["Content-Type"] = "application/json";
            headers["Content-Length"] = Buffer.byteLength(body).toString();
        }

        const agent = this.createHttpsAgent(discoveryConfig);
        return await new Promise<T>((resolve, reject) => {
            const fail = (details: string, statusCode?: number): void =>
                reject(
                    new ApiRequestError(
                        this.formatApiErrorMessage(options, requestPath, statusCode, details, discoveryConfig),
                        statusCode,
                    ),
                );
            const request = https.request(
                {
                    protocol: requestPath.protocol,
                    hostname: requestPath.hostname,
                    port: requestPath.port,
                    path: `${requestPath.pathname}${requestPath.search}`,
                    method: options.method ?? "GET",
                    headers,
                    agent,
                },
                response => {
                    let rawData = "";

                    response.setEncoding("utf8");
                    // Without this handler a connection lost during the response would block all further polls.
                    response.on("error", error => fail(error.message));
                    response.on("data", (chunk: string) => {
                        rawData += chunk;
                        if (rawData.length > NibeRestApi.MAX_RESPONSE_BYTES) {
                            response.destroy(new Error("Response is too large"));
                        }
                    });
                    response.on("end", () => {
                        const statusCode = response.statusCode ?? 500;
                        if (statusCode < 200 || statusCode >= 300) {
                            fail(rawData, statusCode);
                            return;
                        }

                        if (!rawData) {
                            resolve(undefined as T);
                            return;
                        }

                        try {
                            resolve(JSON.parse(rawData) as T);
                        } catch {
                            resolve(rawData as T);
                        }
                    });
                },
            );

            request.on("error", error => fail(error instanceof Error ? error.message : String(error)));
            const totalTimeout = this.setTimeout(
                () => request.destroy(new Error("The response took too long")),
                NibeRestApi.API_TOTAL_TIMEOUT_MS,
            );
            const abort = (): void => void request.destroy(new Error("The adapter is stopping"));
            this.abortActiveRequest = abort;
            request.on("close", () => {
                // The next request may already be running
                if (this.abortActiveRequest === abort) {
                    this.abortActiveRequest = undefined;
                }
                this.clearTimeout(totalTimeout);
            });
            request.setTimeout(NibeRestApi.API_REQUEST_TIMEOUT_MS, () => {
                request.destroy(
                    new Error(
                        `Request timeout after ${NibeRestApi.API_REQUEST_TIMEOUT_MS}ms for ${requestPath.pathname}${requestPath.search}`,
                    ),
                );
            });

            if (body) {
                request.write(body);
            }

            request.end();
        });
    }

    private extractPointValue(response: unknown, pointId: number): PointValue {
        const directPoint = this.normalizePointValue(response, pointId);
        if (directPoint) {
            return directPoint;
        }

        if (this.isRecord(response)) {
            const nestedPoint = this.normalizePointValue(response[String(pointId)], pointId);
            if (nestedPoint) {
                return nestedPoint;
            }
        }

        throw new Error(`Point ${pointId} not found in API response`);
    }

    private isValidPointValue(point: PointValue | undefined | null): point is PointValue {
        return !!point?.metadata && !!point.datavalue;
    }

    private normalizePointValue(rawPoint: unknown, pointId: number): PointValue | undefined {
        const candidates = this.collectPointCandidates(rawPoint, pointId);

        for (const candidate of candidates) {
            const metadata = this.extractMetadata(candidate);
            const datavalue = this.extractDataValue(candidate);
            if (!metadata || !datavalue) {
                continue;
            }

            return {
                // NIBE uses soft hyphens in long words. They are invisible, but searching for the word would fail.
                title: this.readString(candidate.title)?.replace(INVISIBLE_WORD_JOINERS, "") ?? `Point ${pointId}`,
                description: this.readString(candidate.description)?.replace(INVISIBLE_WORD_JOINERS, "") ?? "",
                metadata: this.correctMetadata(pointId, metadata),
                datavalue,
            };
        }

        return undefined;
    }

    private correctMetadata(pointId: number, metadata: PointMetadata): PointMetadata {
        const correction = METADATA_CORRECTIONS[pointId];
        const isWrong =
            correction &&
            Object.entries(correction.wrong).every(([key, value]) => metadata[key as keyof PointMetadata] === value);
        return isWrong ? { ...metadata, ...correction.correct } : metadata;
    }

    private collectPointCandidates(rawPoint: unknown, pointId: number): Record<string, unknown>[] {
        if (!this.isRecord(rawPoint)) {
            return [];
        }

        const candidates: Record<string, unknown>[] = [rawPoint];
        const nestedByPointId = rawPoint[String(pointId)];
        if (this.isRecord(nestedByPointId)) {
            candidates.push(nestedByPointId);
        }

        for (const value of Object.values(rawPoint)) {
            if (this.isRecord(value)) {
                candidates.push(value);
            }
        }

        return candidates;
    }

    private extractMetadata(candidate: Record<string, unknown>): PointMetadata | undefined {
        const metadataCandidate = this.isRecord(candidate.metadata) ? candidate.metadata : candidate;
        if (!this.readString(metadataCandidate.variableType)) {
            return undefined;
        }

        return {
            type: "metadata",
            variableId: this.readNumber(metadataCandidate.variableId) ?? 0,
            variableType: this.readString(metadataCandidate.variableType) ?? "unknown",
            variableSize: this.readString(metadataCandidate.variableSize) ?? "",
            unit: this.readString(metadataCandidate.unit) ?? "",
            modbusRegisterType: this.readString(metadataCandidate.modbusRegisterType) ?? "",
            shortUnit: this.readString(metadataCandidate.shortUnit) ?? "",
            isWritable: this.readBoolean(metadataCandidate.isWritable) ?? false,
            divisor: this.readNumber(metadataCandidate.divisor) ?? 1,
            decimal: this.readNumber(metadataCandidate.decimal) ?? 0,
            modbusRegisterID: this.readNumber(metadataCandidate.modbusRegisterID) ?? 0,
            minValue: this.readNumber(metadataCandidate.minValue) ?? 0,
            maxValue: this.readNumber(metadataCandidate.maxValue) ?? 0,
            intDefaultValue: this.readNumber(metadataCandidate.intDefaultValue) ?? 0,
            change: this.readNumber(metadataCandidate.change) ?? 0,
            stringDefaultValue: this.readString(metadataCandidate.stringDefaultValue) ?? "",
        };
    }

    private extractDataValue(candidate: Record<string, unknown>): PointDataValue | undefined {
        const explicitDataValue = this.isRecord(candidate.datavalue)
            ? candidate.datavalue
            : this.isRecord(candidate.dataValue)
              ? candidate.dataValue
              : this.isRecord(candidate.value)
                ? candidate.value
                : undefined;

        const dataValueCandidate =
            explicitDataValue ||
            (typeof candidate.integerValue === "number" || typeof candidate.stringValue === "string"
                ? candidate
                : undefined);

        if (!dataValueCandidate) {
            return undefined;
        }

        const integerValue = this.readNumber(dataValueCandidate.integerValue);
        const stringValue = this.readString(dataValueCandidate.stringValue);
        if (integerValue === undefined && stringValue === undefined) {
            return undefined;
        }

        return {
            type: "datavalue",
            isOk: this.readBoolean(dataValueCandidate.isOk) ?? false,
            variableId: this.readNumber(dataValueCandidate.variableId) ?? 0,
            integerValue,
            stringValue,
        };
    }

    private logUnknownPointShapeOnce(deviceId: string, pointId: number, rawPoint: unknown): void {
        const logKey = `${deviceId}:${pointId}`;
        if (this.loggedUnknownPointShapes.has(logKey)) {
            return;
        }

        this.loggedUnknownPointShapes.add(logKey);

        let serialized = "";
        try {
            serialized = JSON.stringify(rawPoint);
        } catch {
            serialized = String(rawPoint);
        }

        this.logger.debug(
            `Skipping point ${pointId} on device ${deviceId} because metadata or datavalue is missing. Raw sample: ${serialized.slice(0, 300)}`,
        );
    }

    private isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === "object" && value !== null && !Array.isArray(value);
    }

    private readString(value: unknown): string | undefined {
        return typeof value === "string" ? value : undefined;
    }

    private readNumber(value: unknown): number | undefined {
        return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    }

    private readBoolean(value: unknown): boolean | undefined {
        return typeof value === "boolean" ? value : undefined;
    }

    private getPointStateBaseName(title: string): string {
        const sanitizedTitle = this.normalizeTitleForStateId(title)
            .replace(/\s+/g, "_")
            .replace(/[^a-zA-Z0-9_-]+/g, "_")
            .replace(/_+/g, "_")
            .replace(/^_+|_+$/g, "");

        return sanitizedTitle || "point";
    }

    private normalizeTitleForStateId(title: string): string {
        return title
            .normalize("NFKD")
            .replace(INVISIBLE_WORD_JOINERS, "")
            .replace(COMBINING_MARKS, "")
            .replace(/[^a-zA-Z0-9_-]+/g, "_")
            .replace(/_+/g, "_")
            .replace(/^_+|_+$/g, "");
    }

    private buildPointDescription(point: PointValue, pointId: number): string {
        const lines = [point.description.trim(), `Point ID: ${pointId}`];

        // The Modbus register allows looking up the point in the Modbus documentation of the manufacturer.
        const { modbusRegisterID, modbusRegisterType } = point.metadata;
        const registerType = /INPUT|HOLDING/.exec(modbusRegisterType)?.[0].toLowerCase();
        if (registerType && modbusRegisterID >= 0) {
            lines.push(`Modbus register: ${modbusRegisterID} (${registerType})`);
        }
        return lines.filter(Boolean).join("\n");
    }

    private getCustomPointPollSchedules(): CustomPointPollScheduleEntry[] {
        const intervalProfiles = new Map(
            (this.config.customPollIntervals ?? [])
                .filter(entry => entry.id?.trim() && Number(entry.intervalSeconds) >= 5)
                .map(entry => [entry.id?.trim() ?? "", Number(entry.intervalSeconds) * 1000]),
        );

        return this.getConfiguredCustomPointPollEntries()
            .map(entry => ({
                enabled: entry.enabled !== false,
                deviceId: entry.deviceId?.trim() || undefined,
                pointId: Number(entry.pointId),
                intervalMs: intervalProfiles.get(entry.intervalProfileId?.trim() || "") ?? 0,
            }))
            .filter(
                entry => entry.enabled && Number.isFinite(entry.pointId) && entry.pointId > 0 && entry.intervalMs > 0,
            );
    }

    private getConfiguredCustomPointPollEntries(): ConfiguredCustomPointPollEntry[] {
        const configuredEntries = new Map<string, ConfiguredCustomPointPollEntry>();

        for (const entry of this.config.discoveredPointCatalog ?? []) {
            const deviceId = entry.deviceId?.trim();
            const pointId = Number(entry.pointId);
            const intervalProfileId = entry.intervalProfileId?.trim();

            if (!deviceId || !Number.isFinite(pointId) || pointId <= 0 || !intervalProfileId) {
                continue;
            }

            configuredEntries.set(`${deviceId}:${pointId}`, {
                enabled: entry.enabled !== false,
                deviceId,
                pointId,
                intervalProfileId,
            });
        }

        for (const entry of this.config.customPointPolls ?? []) {
            const deviceId = entry.deviceId?.trim();
            const pointId = Number(entry.pointId);
            const intervalProfileId = entry.intervalProfileId?.trim();
            const key = `${deviceId ?? "*"}:${pointId}`;

            if (!Number.isFinite(pointId) || pointId <= 0 || !intervalProfileId) {
                continue;
            }

            configuredEntries.set(key, {
                enabled: entry.enabled !== false,
                deviceId,
                pointId,
                intervalProfileId,
            });
        }

        return [...configuredEntries.values()];
    }

    private isDiscoveredPointEnabled(
        deviceId: string,
        pointId: number,
        config: ioBroker.AdapterConfig = this.config,
    ): boolean {
        const configuredPoints = (config.discoveredPointCatalog ?? []).filter(
            entry => entry.deviceId?.trim() && Number.isFinite(entry.pointId),
        );
        if (!configuredPoints.length) {
            return true;
        }

        const configuredPoint = configuredPoints.find(
            entry => entry.deviceId?.trim() === deviceId && Number(entry.pointId) === pointId,
        );
        return configuredPoint?.enabled !== false && !!configuredPoint;
    }

    private async cleanupDisabledConfiguredPoints(config: ioBroker.AdapterConfig = this.config): Promise<void> {
        const configuredPoints = (config.discoveredPointCatalog ?? []).filter(
            entry => entry.deviceId?.trim() && Number.isFinite(entry.pointId),
        );
        if (!configuredPoints.length) {
            return;
        }

        const enabledPointKeys = new Set(
            configuredPoints
                .filter(entry => entry.enabled !== false)
                .map(entry => `${entry.deviceId?.trim()}:${Number(entry.pointId)}`),
        );

        const objects = await this.getAdapterObjectsAsync();
        let removedCount = 0;

        for (const [objectId, object] of Object.entries(objects)) {
            if (object.type !== "state" || !this.isRecord(object.native)) {
                continue;
            }

            const pointId = Number(object.native.pointId);
            const deviceId = this.readString(object.native.deviceId)?.trim();
            if (!deviceId || !Number.isFinite(pointId)) {
                continue;
            }

            const pointKey = `${deviceId}:${pointId}`;
            if (enabledPointKeys.has(pointKey)) {
                continue;
            }

            const stateId = objectId.startsWith(`${this.namespace}.`)
                ? objectId.slice(this.namespace.length + 1)
                : objectId;
            this.pointStateIndex.delete(pointKey);
            this.pointStateDescriptors.delete(stateId);
            this.writablePoints.delete(stateId);
            this.stateValueCache.delete(stateId);
            this.objectDefinitionCache.delete(stateId);

            await this.delStateAsync(stateId).catch(() => undefined);
            await this.delObjectAsync(stateId).catch(() => undefined);
            removedCount++;
        }

        if (removedCount > 0) {
            this.logger.debug(`Removed ${removedCount} non-selected point state(s) from objects/states`);
        }
    }

    private getConfiguredDeviceDisplayName(
        deviceId: string,
        config: ioBroker.AdapterConfig = this.config,
    ): string | undefined {
        return config.deviceDisplayNames?.find(entry => entry.deviceId?.trim() === deviceId)?.displayName?.trim();
    }

    private getCatalogDeviceDisplayName(
        deviceId: string,
        config: ioBroker.AdapterConfig = this.config,
    ): string | undefined {
        return config.discoveredPointCatalog?.find(entry => entry.deviceId?.trim() === deviceId)?.deviceName?.trim();
    }

    private getDeviceDisplayName(
        deviceId: string,
        config: ioBroker.AdapterConfig = this.config,
        fallback?: string,
    ): string {
        return (
            this.getConfiguredDeviceDisplayName(deviceId, config) ||
            this.getCatalogDeviceDisplayName(deviceId, config) ||
            fallback ||
            deviceId
        );
    }

    private getDevicePath(
        deviceId: string,
        config: ioBroker.AdapterConfig = this.config,
        fallbackDisplayName?: string,
    ): string {
        const folderBaseName = this.getDeviceDisplayName(deviceId, config, fallbackDisplayName);
        const folderSegment = this.sanitizeSegment(folderBaseName);
        const idSegment = this.sanitizeSegment(deviceId);
        const knownDeviceIds = [...(config.discoveredPointCatalog ?? []), ...(config.deviceDisplayNames ?? [])].map(
            entry => entry.deviceId?.trim(),
        );
        // Devices with the same name must not share a folder, otherwise writes could reach the wrong device.
        const isAmbiguous = [...new Set(knownDeviceIds)].some(
            otherId =>
                otherId &&
                otherId !== deviceId &&
                this.sanitizeSegment(this.getDeviceDisplayName(otherId, config)) === folderSegment,
        );
        if (!folderSegment) {
            return `devices.${idSegment}`;
        }
        return `devices.${folderSegment}${isAmbiguous ? `_${idSegment}` : ""}`;
    }

    private clearCachesForPrefix(prefix: string): void {
        for (const key of Array.from(this.stateValueCache.keys())) {
            if (key === prefix || key.startsWith(`${prefix}.`)) {
                this.stateValueCache.delete(key);
            }
        }
        for (const key of Array.from(this.objectDefinitionCache.keys())) {
            if (key === prefix || key.startsWith(`${prefix}.`)) {
                this.objectDefinitionCache.delete(key);
            }
        }
        for (const key of Array.from(this.pointStateDescriptors.keys())) {
            if (key === prefix || key.startsWith(`${prefix}.`)) {
                this.pointStateDescriptors.delete(key);
            }
        }
        for (const key of Array.from(this.writablePoints.keys())) {
            if (key === prefix || key.startsWith(`${prefix}.`)) {
                this.writablePoints.delete(key);
            }
        }
        for (const key of Array.from(this.deviceModes.keys())) {
            if (key === prefix || key.startsWith(`${prefix}.`)) {
                this.deviceModes.delete(key);
            }
        }
        for (const [key, value] of Array.from(this.pointStateIndex.entries())) {
            if (value === prefix || value.startsWith(`${prefix}.`)) {
                this.pointStateIndex.delete(key);
            }
        }
    }

    private async removeAdapterObjectsByPrefix(relativePrefix: string): Promise<number> {
        const fullPrefix = `${this.namespace}.${relativePrefix}`;
        const objects = await this.getAdapterObjectsAsync();
        const matchingObjectIds = Object.keys(objects)
            .filter(objectId => objectId === fullPrefix || objectId.startsWith(`${fullPrefix}.`))
            .sort((left, right) => right.length - left.length);

        if (!matchingObjectIds.length) {
            return 0;
        }

        let removedCount = 0;
        for (const objectId of matchingObjectIds) {
            const relativeId = objectId.startsWith(`${this.namespace}.`)
                ? objectId.slice(this.namespace.length + 1)
                : objectId;
            await this.delStateAsync(relativeId).catch(() => undefined);
            await this.delObjectAsync(relativeId).catch(() => undefined);
            removedCount++;
        }

        this.clearCachesForPrefix(relativePrefix);
        return removedCount;
    }

    private async cleanupStaleDeviceFolders(config: ioBroker.AdapterConfig = this.config): Promise<void> {
        const objects = await this.getAdapterObjectsAsync();
        let removedCount = 0;

        for (const [objectId, object] of Object.entries(objects)) {
            if (object.type !== "channel" || !this.isRecord(object.native) || object.native.isDeviceRoot !== true) {
                continue;
            }

            const deviceId = this.readString(object.native.deviceId)?.trim();
            if (!deviceId) {
                continue;
            }

            const expectedFullId = `${this.namespace}.${this.getDevicePath(deviceId, config)}`;
            if (objectId === expectedFullId) {
                continue;
            }

            const relativePrefix = objectId.startsWith(`${this.namespace}.`)
                ? objectId.slice(this.namespace.length + 1)
                : objectId;
            removedCount += await this.removeAdapterObjectsByPrefix(relativePrefix);
        }

        const configuredAliases = new Set(
            (config.deviceDisplayNames ?? [])
                .map(entry => entry.deviceId?.trim())
                .filter((entry): entry is string => !!entry),
        );

        for (const deviceId of configuredAliases) {
            const defaultPath = `devices.${this.sanitizeSegment(deviceId)}`;
            const expectedPath = this.getDevicePath(deviceId, config);
            if (defaultPath === expectedPath) {
                continue;
            }
            removedCount += await this.removeAdapterObjectsByPrefix(defaultPath);
        }

        if (removedCount > 0) {
            this.logger.debug(`Removed ${removedCount} stale device object(s) after device rename/update`);
        }
    }

    private logLoadedCustomPollSchedules(): void {
        const schedules = this.getCustomPointPollSchedules();
        if (!schedules.length) {
            this.logger.debug("Loaded 0 custom poll schedules");
            return;
        }

        const serializedSchedules = schedules
            .map(
                schedule =>
                    `${schedule.deviceId ?? "all devices"}:${schedule.pointId} -> ${Math.round(schedule.intervalMs / 1000)}s`,
            )
            .join(", ");
        this.logger.debug(`Loaded ${schedules.length} custom poll schedule(s): ${serializedSchedules}`);
    }

    private resolveCustomPollStateIds(schedule: CustomPointPollScheduleEntry): string[] {
        if (schedule.deviceId) {
            const stateId = this.pointStateIndex.get(this.getPointIndexKey(schedule.deviceId, schedule.pointId));
            return stateId ? [stateId] : [];
        }

        const matches: string[] = [];
        for (const [pointIndexKey, stateId] of this.pointStateIndex.entries()) {
            if (pointIndexKey.endsWith(`:${schedule.pointId}`)) {
                matches.push(stateId);
            }
        }
        return matches;
    }

    private getPointIndexKey(deviceId: string, pointId: number): string {
        return `${deviceId}:${pointId}`;
    }

    private sendMessageResponse(obj: MessagePayload, response: unknown): void {
        // Without callback nobody waits for the answer, and it could be misinterpreted as a new command.
        if (!obj.from || !obj.command || !obj.callback) {
            return;
        }

        this.sendTo(obj.from, obj.command, response, obj.callback);
    }

    private sanitizeSegment(value: string): string {
        // ioBroker rejects IDs with a dot at the end, and consecutive dots would create levels without a name.
        return value.replace(this.FORBIDDEN_CHARS, "_").replace(/^\.+|\.+$|\.{2,}/g, "_");
    }

    private normalizePointUnit(unit: string | undefined | null): string {
        const normalizedUnit = String(unit || "").trim();
        if (!normalizedUnit) {
            return "";
        }
        if (normalizedUnit === "°") {
            return "°C";
        }
        return normalizedUnit;
    }

    private formatApiResultValue(value: PointWriteResultValue): string {
        if (typeof value === "string") {
            return value;
        }

        if (value == null) {
            return "null";
        }

        if (typeof value === "number" || typeof value === "boolean") {
            return String(value);
        }

        try {
            return JSON.stringify(value);
        } catch {
            return Object.prototype.toString.call(value);
        }
    }

    private formatUnknownForLog(value: unknown): string {
        if (typeof value === "string") {
            return value;
        }

        if (value == null) {
            return "null";
        }

        if (typeof value === "number" || typeof value === "boolean") {
            return String(value);
        }

        try {
            return JSON.stringify(value);
        } catch {
            return Object.prototype.toString.call(value);
        }
    }

    private isAcceptedPointWriteResult(value: PointWriteResultValue, pointId: number): boolean {
        if (value == null) {
            return true;
        }

        if (value === "modified") {
            return true;
        }

        if (!this.isRecord(value)) {
            return false;
        }

        return this.isValidPointValue(this.normalizePointValue(value, pointId));
    }

    private extractWritablePointFromWriteResult(value: PointWriteResultValue, pointId: number): PointValue | undefined {
        if (!this.isRecord(value)) {
            return undefined;
        }

        const point = this.normalizePointValue(value, pointId);
        return this.isValidPointValue(point) ? point : undefined;
    }

    private async upsertState(id: string, common: UpsertStateOptions): Promise<void> {
        const stateDefinition: ioBroker.SettableObject = {
            type: "state",
            common: {
                name: common.name ?? id,
                type: common.type ?? "string",
                role: common.role ?? "state",
                read: common.read ?? true,
                write: common.write ?? false,
                unit: common.unit,
                desc: common.desc,
                min: common.min,
                max: common.max,
                states: common.states,
            },
            native: common.native ?? {},
        };
        await this.upsertObjectIfNeeded(id, stateDefinition);
    }

    private async upsertObjectIfNeeded(id: string, definition: ioBroker.SettableObject): Promise<void> {
        const definitionSignature = JSON.stringify(definition);
        if (this.objectDefinitionCache.get(id) === definitionSignature) {
            return;
        }

        await this.extendObjectAsync(id, definition, { preserve: { common: ["name"] } });
        this.objectDefinitionCache.set(id, definitionSignature);
    }

    private async setCachedStateValue(id: string, val: ioBroker.StateValue, ack: boolean): Promise<void> {
        await this.setCachedState(id, { val, ack });
    }

    private getStateUpdateMode(): "always" | "onValueChange" {
        return this.config.stateUpdateMode === "always" ? "always" : "onValueChange";
    }

    private async setCachedState(id: string, state: ioBroker.SettableState): Promise<void> {
        const normalizedState: CachedStateSnapshot = {
            val: state.val ?? null,
            ack: state.ack ?? false,
            q: state.q,
        };
        const cachedState = this.stateValueCache.get(id);
        if (
            this.getStateUpdateMode() === "onValueChange" &&
            cachedState &&
            this.areStateSnapshotsEqual(cachedState, normalizedState)
        ) {
            return;
        }

        await this.setState(id, state);
        this.stateValueCache.set(id, normalizedState);
    }

    private areStateSnapshotsEqual(left: CachedStateSnapshot, right: CachedStateSnapshot): boolean {
        return left.val === right.val && left.ack === right.ack && left.q === right.q;
    }
}

if (require.main !== module) {
    module.exports = Object.assign(
        (options: Partial<utils.AdapterOptions> | undefined): NibeRestApi => new NibeRestApi(options),
        { NibeRestApi },
    );
} else {
    (() => new NibeRestApi())();
}
