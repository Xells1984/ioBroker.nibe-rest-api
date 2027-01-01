import { expect } from "chai";
import * as https from "node:https";
import { NibeRestApi } from "./main";

function point(title: string, value: number, writable = false): any {
    return {
        title,
        description: "",
        metadata: { variableType: "integer", isWritable: writable, divisor: 10, minValue: 0, maxValue: 0 },
        value: { isOk: true, integerValue: value },
    };
}
const device = (serialNumber: string, name = "S1255"): any => ({
    deviceIndex: 0,
    aidMode: "off",
    smartMode: "normal",
    product: { serialNumber, name, manufacturer: "NIBE", firmwareId: "nibe-n" },
});
const SETPOINT = "devices.S1.points.writable.Setpoint";

describe("robustness", () => {
    let adapter: any;
    let points: Record<string, any>;
    let devices: any[];
    let calls: string[];
    let hook: (options: any) => unknown;

    beforeEach(async () => {
        calls = [];
        hook = () => undefined;
        devices = [device("S1")];
        points = { 1: point("Setpoint", 210, true), 3: point("Outdoor", 55) };
        adapter = new NibeRestApi();
        adapter.config = { baseUrl: "https://10.0.0.2:8443", username: "u", password: "secret", writeLockInterval: 0 };
        adapter.apiRequest = async (options: any) => {
            calls.push(`${options.method ?? "GET"} ${options.path}`);
            const result = await hook(options);
            if (result !== undefined) {
                return result === "empty" ? undefined : result;
            }
            if (options.method === "PATCH") {
                const value = options.body[0];
                points[value.variableId].value.integerValue = value.integerValue;
                return { [value.variableId]: "modified" };
            }
            if (options.path === "/api/v1/devices") {
                return { devices };
            }
            if (options.path.endsWith("/notifications")) {
                return { alarms: [] };
            }
            const pointId = /points\/(\d+)$/.exec(options.path)?.[1];
            return structuredClone(pointId ? points[pointId] : options.path.endsWith("/points") ? points : devices[0]);
        };
        await adapter.pollApi();
        calls.length = 0;
    });
    afterEach(() => adapter.removeAllListeners());
    const write = async (id: string, val: unknown): Promise<void> => {
        adapter.states.set(id, { val, ack: false });
        await adapter.onStateChange(`${adapter.namespace}.${id}`, { val, ack: false });
    };

    it("does not retry failing custom polls every second and still polls the others", async () => {
        adapter.config.customPollIntervals = [{ id: "fast", intervalSeconds: 60 }];
        adapter.config.customPointPolls = [1, 3].map(pointId => ({
            deviceId: "S1",
            pointId,
            intervalProfileId: "fast",
        }));
        hook = options => {
            if (options.path.endsWith("/points/1")) {
                throw new Error("offline");
            }
        };
        await adapter.runCustomPointPolls();
        await adapter.runCustomPointPolls();
        expect(calls).to.deep.equal(["GET /api/v1/devices/S1/points/1", "GET /api/v1/devices/S1/points/3"]);
    });

    it("does not overwrite a new value with an older poll response", async () => {
        let release: () => void = () => undefined;
        hook = async options => {
            if (!options.method && options.path.endsWith("/points")) {
                const snapshot = structuredClone(points);
                await new Promise<void>(resolve => (release = resolve));
                return snapshot;
            }
            return undefined;
        };
        const poll = adapter.pollApi();
        await new Promise(resolve => setTimeout(resolve, 5));
        await write(SETPOINT, 25);
        release();
        await poll;
        expect(adapter.states.get(SETPOINT)).to.include({ val: 25, ack: true });
    });

    it("keeps the write lock if the result of a write is unknown", async () => {
        adapter.config.writeLockInterval = 120;
        hook = options => {
            if (options.method === "PATCH") {
                throw new Error("Request timeout");
            }
        };
        await write(SETPOINT, 22);
        await write(SETPOINT, 23);
        expect(calls.filter(call => call.startsWith("PATCH"))).to.have.length(1);
    });

    it("does not lock a point after an invalid or rejected value", async () => {
        adapter.config.writeLockInterval = 120;
        await write(SETPOINT, "abc");
        hook = options => (options.method === "PATCH" ? { 1: "error: read only value" } : undefined);
        await write(SETPOINT, 22);
        hook = () => undefined;
        await write(SETPOINT, 23);
        expect(adapter.states.get(SETPOINT)).to.include({ val: 23, ack: true });
    });

    it("accepts an empty response to a write", async () => {
        hook = options => {
            if (options.method === "PATCH") {
                points[1].value.integerValue = 220;
                return "empty";
            }
            return undefined;
        };
        await write(SETPOINT, 22);
        expect(adapter.logs.filter((entry: string) => entry.startsWith("error"))).to.deep.equal([]);
    });

    it("keeps points up to date if the notifications fail", async () => {
        adapter.config.fetchNotifications = true;
        hook = options => {
            if (options.path.endsWith("/notifications")) {
                throw new Error("HTTP 404");
            }
        };
        await adapter.pollApi();
        expect(adapter.states.get("info.connection")).to.include({ val: true });
    });

    it("separates devices with the same name", () => {
        devices = [device("S1", "S1255-6"), device("S2", "S1255-6")];
        adapter.config.discoveredPointCatalog = ["S1", "S2"].map(deviceId => ({
            deviceId,
            deviceName: "S1255-6",
            pointId: 1,
            enabled: true,
        }));
        expect(adapter.getDevicePath("S1")).not.to.equal(adapter.getDevicePath("S2"));
    });

    it("keeps the path if the heat pump changes a title, also after a restart", async () => {
        const restarted: any = new NibeRestApi();
        restarted.config = adapter.config;
        restarted.apiRequest = adapter.apiRequest;
        restarted.getAdapterObjectsAsync = () =>
            Promise.resolve({
                [`${restarted.namespace}.${SETPOINT}`]: {
                    type: "state",
                    common: {},
                    native: { deviceId: "S1", pointId: 1 },
                },
            });
        points[1].title = "Renamed";
        await restarted.onReady();
        await restarted.pollApi();
        expect(restarted.states.get(SETPOINT)).to.include({ val: 21, ack: true });
        expect(restarted.states.has("devices.S1.points.writable.Renamed")).to.equal(false);
        restarted.removeAllListeners();
    });

    it("warns if a value cannot be written because the heat pump is not known yet", async () => {
        const offline: any = new NibeRestApi();
        await offline.onStateChange(`${offline.namespace}.${SETPOINT}`, { val: 1, ack: false });
        expect(offline.logs.some((entry: string) => entry.startsWith("warn"))).to.equal(true);
        offline.removeAllListeners();
    });

    it("limits the length of error messages and handles error objects", () => {
        const url = new URL("https://10.0.0.2:8443/x");
        expect(adapter.formatApiErrorMessage({ path: "/x" }, url, 500, "x".repeat(100000)).length).to.be.lessThan(1000);
        expect(() => adapter.formatApiErrorMessage({ path: "/x" }, url, 500, '{"error":{"code":1}}')).not.to.throw();
    });

    it("explains a refused write, but not other errors", () => {
        const url = new URL("https://10.0.0.2:8443/x");
        const format = (method: string | undefined, status: number): string =>
            adapter.formatApiErrorMessage({ method, path: "/x" }, url, status, '{"error":"wrong deviceId"}');
        for (const method of ["PATCH", "POST"]) {
            expect(format(method, 403)).to.contain("wrong deviceId").and.to.contain("read-only");
        }
        expect(format(undefined, 403)).not.to.contain("read-only");
        expect(format("PATCH", 400)).not.to.contain("read-only");
    });

    it("uses the serial number if the heat pump reports no product name", async () => {
        devices = [device("S9", "")];
        await adapter.pollApi();
        expect(adapter.states.get("devices.S9.points.readOnly.Outdoor").val).to.equal(5.5);
    });

    it("reports an unexpected response as an error and retries soon", async () => {
        for (const response of ["<html>", {}, "empty"]) {
            const delays: number[] = [];
            adapter.connectionErrorCount = 0;
            adapter.setTimeout = (_callback: () => void, ms: number): undefined => void delays.push(ms);
            hook = options => (options.path === "/api/v1/devices" ? response : undefined);
            await adapter.pollApi();
            expect(adapter.states.get("info.connection").val).to.equal(false);
            expect(adapter.states.get("info.lastError").val).to.contain("no list of devices");
            expect(delays).to.include(60_000);
        }
    });

    it("keeps an accepted value if only reading back fails", async () => {
        hook = options => {
            if (!options.method && /points\/1$|devices\/S1$/.test(options.path)) {
                throw new Error("timeout");
            }
            return options.method === "POST" ? "empty" : undefined;
        };
        await write(SETPOINT, 25);
        expect(adapter.states.get(SETPOINT)).to.deep.include({ val: 25, ack: true, q: 0x42 });
        await write("devices.S1.smartMode", "away");
        expect(adapter.states.get("devices.S1.smartMode")).to.deep.include({ val: "away", ack: true, q: 0x42 });
        hook = () => undefined;
        await new Promise(resolve => setTimeout(resolve, 2));
        await adapter.pollApi();
        expect(adapter.states.get(SETPOINT)).to.deep.include({ val: 25, q: 0 });
    });

    it("flags old alarms and points that changed their write access", async () => {
        const count = "devices.S1.notifications.activeCount";
        adapter.config.fetchNotifications = true;
        hook = options => (options.path.endsWith("/notifications") ? { alarms: [{}] } : undefined);
        await adapter.pollApi();
        expect(adapter.states.get(count)).to.deep.equal({ val: 1, ack: true });
        adapter.config.fetchNotifications = false;
        points[1] = point("Setpoint", 220, false);
        await adapter.pollApi();
        expect(adapter.states.get(count)).to.deep.include({ val: 1, q: 0x42 });
        expect(adapter.states.get(SETPOINT)).to.deep.include({ val: 21, q: 0x42 });
        expect(adapter.states.get("devices.S1.points.readOnly.Setpoint")).to.deep.include({ val: 22, q: 0 });
    });

    it("waits longer after several connection errors", async () => {
        const delays: number[] = [];
        adapter.setTimeout = (_callback: () => void, ms: number): undefined => void (ms > 1000 && delays.push(ms));
        hook = () => "<html>";
        for (let attempt = 0; attempt < 5; attempt++) {
            await adapter.pollApi();
        }
        expect(delays).to.deep.equal([60_000, 60_000, 120_000, 300_000, 300_000]);
        hook = () => undefined;
        await adapter.pollApi();
        hook = () => "<html>";
        await adapter.pollApi();
        expect(delays.at(-1)).to.equal(60_000);
    });

    it("finishes a running request when stopping, but sends no further ones", async () => {
        const stopped = new NibeRestApi() as any;
        stopped.config = { ...adapter.config };
        const sent: string[] = [];
        let finishRequest = (): void => undefined;
        stopped.sendApiRequest = ({ path }: { path: string }): Promise<unknown> => {
            sent.push(path);
            stopped.abortActiveRequest = () => undefined;
            return new Promise(resolve => {
                finishRequest = () => resolve({ devices });
            });
        };
        const poll = stopped.pollApi();
        await new Promise(resolve => setTimeout(resolve, 5));
        let unloaded = false;
        stopped.onUnload(() => (unloaded = true));
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(unloaded).to.equal(false);

        finishRequest();
        await poll;
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(unloaded).to.equal(true);
        expect(sent).to.deep.equal(["/api/v1/devices"]);
        expect(stopped.states.size).to.equal(0);
        expect(stopped.logs.filter((line: string) => !line.startsWith("debug"))).to.have.length(0);
        expect(stopped.pollTimer).to.equal(undefined);
        stopped.removeAllListeners();
    });

    it("never creates folder names that ioBroker rejects", () => {
        const folder = (displayName: string): string =>
            adapter.getDevicePath("S1", { deviceDisplayNames: [{ deviceId: "S1", displayName }] });
        expect(folder("Haus.")).to.equal("devices.Haus_");
        expect(folder("..Haus...Keller")).to.equal("devices._Haus_Keller");
        expect(folder("NIBE S1255-6")).to.equal("devices.NIBE S1255-6");
    });

    it("rejects an invalid certificate fingerprint instead of ignoring it", () => {
        adapter.config.ignoreTlsErrors = true;
        adapter.config.certFingerprint = "xyz";
        expect(() => adapter.createHttpsAgent()).to.throw("fingerprint");
        adapter.config.certFingerprint = `sha256 Fingerprint=${"AB:".repeat(31)}AB`;
        expect(adapter.createHttpsAgent()).to.be.instanceOf(https.Agent);
    });

    it("never combines stored credentials with TLS settings of a message", () => {
        expect(adapter.getCredentials({ baseUrl: "https://10.0.0.2:8443", ignoreTlsErrors: true }).password).to.equal(
            undefined,
        );
    });

    it("adds the Modbus register to the description", () => {
        const described = adapter.normalizePointValue(
            {
                ...point("Outdoor", 55),
                description: "Outdoor sensor",
                metadata: { variableType: "integer", modbusRegisterID: 1, modbusRegisterType: "MODBUS_INPUT_REGISTER" },
            },
            4,
        );
        expect(adapter.buildPointDescription(described, 4)).to.equal(
            "Outdoor sensor\nPoint ID: 4\nModbus register: 1 (input)",
        );
        described.metadata.modbusRegisterType = "";
        expect(adapter.buildPointDescription(described, 4)).to.equal("Outdoor sensor\nPoint ID: 4");
    });

    it("does not overwrite a new value with an older single poll response", async () => {
        let release: () => void = () => undefined;
        let first = true;
        hook = async options => {
            if (first && !options.method && options.path.endsWith("/points/1")) {
                first = false;
                const snapshot = structuredClone(points[1]);
                await new Promise<void>(resolve => (release = resolve));
                return snapshot;
            }
            return undefined;
        };
        const refresh = adapter.refreshSingleState(SETPOINT);
        await new Promise(resolve => setTimeout(resolve, 5));
        await write(SETPOINT, 25);
        release();
        await refresh;
        expect(adapter.states.get(SETPOINT)).to.include({ val: 25, ack: true });
    });

    it("retries soon after a connection error, but not after a login error", async () => {
        const delays: number[] = [];
        adapter.setTimeout = (_callback: unknown, ms: number) => void delays.push(ms);
        const fail = async (message: string, statusCode?: number): Promise<number> => {
            hook = () => {
                throw Object.assign(new Error(message), { isConnectionError: statusCode === undefined, statusCode });
            };
            delays.length = 0;
            await adapter.pollApi();
            return Math.max(...delays);
        };
        expect(await fail("ECONNREFUSED")).to.equal(60_000);
        expect(await fail("unauthorized", 401)).to.equal(1_800_000);
    });

    it("logs a repeated connection error only once", async () => {
        hook = () => {
            throw Object.assign(new Error("offline"), { isConnectionError: true });
        };
        await adapter.pollApi();
        await adapter.pollApi();
        expect(adapter.logs.filter((entry: string) => entry.startsWith("error"))).to.have.length(1);
    });

    it("reports a lost connection if a custom poll fails", async () => {
        adapter.config.customPollIntervals = [{ id: "fast", intervalSeconds: 60 }];
        adapter.config.customPointPolls = [1, 3].map(pointId => ({
            deviceId: "S1",
            pointId,
            intervalProfileId: "fast",
        }));
        hook = () => {
            throw Object.assign(new Error("offline"), { isConnectionError: true });
        };
        await adapter.runCustomPointPolls();
        expect(calls).to.have.length(1);
        expect(adapter.states.get("info.connection")).to.include({ val: false });
    });

    it("does not report a lost connection if only a single point fails", async () => {
        adapter.config.customPollIntervals = [{ id: "fast", intervalSeconds: 60 }];
        adapter.config.customPointPolls = [1, 3].map(pointId => ({
            deviceId: "S1",
            pointId,
            intervalProfileId: "fast",
        }));
        hook = options => {
            if (options.path.endsWith("/points/1")) {
                throw Object.assign(new Error("HTTP 500"), { isConnectionError: true, statusCode: 500 });
            }
        };
        await adapter.runCustomPointPolls();
        expect(calls).to.have.length(2);
        expect(adapter.states.get("info.connection")).to.include({ val: true });
    });

    it("handles many points quickly", async () => {
        const count = 1000;
        points = Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, point(`P${i}`, i)]));
        adapter.config.discoveredPointCatalog = Array.from({ length: count }, (_, i) => ({
            deviceId: "S1",
            deviceName: "S1",
            pointId: i + 1,
            enabled: true,
        }));
        const startedAt = performance.now();
        await adapter.pollApi();
        expect(performance.now() - startedAt).to.be.lessThan(1000);
    });

    it("releases the write lock if the request was rejected with a client error", async () => {
        adapter.config.writeLockInterval = 120;
        hook = options => {
            if (options.method === "PATCH") {
                throw Object.assign(new Error("HTTP 403"), { statusCode: 403 });
            }
        };
        await write(SETPOINT, 22);
        hook = () => undefined;
        await write(SETPOINT, 23);
        expect(adapter.states.get(SETPOINT)).to.include({ val: 23, ack: true });
    });

    it("does not answer messages without a callback", async () => {
        const answers: unknown[] = [];
        adapter.sendTo = (...args: unknown[]) => answers.push(args);
        await adapter.onMessage({ command: "getKnownDevices", from: "nibe-rest-api.1" });
        expect(answers).to.have.length(0);
    });

    it("is not affected if the system clock is set back", async () => {
        adapter.config.writeLockInterval = 120;
        await write(SETPOINT, 22);
        const realNow = Date.now;
        try {
            Date.now = () => realNow() - 3_600_000;
            points[1].value.integerValue = 240;
            await new Promise(resolve => setTimeout(resolve, 5));
            await adapter.pollApi();
            expect(adapter.states.get(SETPOINT)).to.include({ val: 24 });
        } finally {
            Date.now = realNow;
        }
    });

    it("uses a level role for writable numbers", () => {
        const metadata = { variableType: "integer", unit: "°C", shortUnit: "°C" };
        expect(adapter.determinePointRole({ ...metadata, isWritable: true })).to.equal("level.temperature");
        expect(adapter.determinePointRole({ ...metadata, isWritable: false })).to.equal("value.temperature");
    });

    it("limits very long poll intervals", () => {
        const delays: number[] = [];
        adapter.setTimeout = (_callback: unknown, ms: number) => delays.push(ms);
        adapter.config.pollInterval = 1e9;
        adapter.scheduleNextPoll();
        expect(delays[0]).to.be.lessThan(2 ** 31);
    });
});
