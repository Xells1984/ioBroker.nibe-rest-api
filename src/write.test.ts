import { expect } from "chai";
import { NibeRestApi } from "./main";

interface Internals {
    config: Record<string, unknown>;
    states: Map<string, { val: unknown; ack: boolean; q?: number }>;
    deletedObjects: string[];
    logs: string[];
    lastSuccessfulWrites: Map<string, number>;
    apiRequest: (options: { method?: string; path: string; body?: unknown }) => Promise<unknown>;
    pollApi: () => Promise<void>;
    onStateChange: (id: string, state: { val: unknown; ack: boolean }) => Promise<void>;
    getCredentials: (config?: Record<string, unknown>) => Record<string, unknown>;
    removeAllListeners: () => void;
}

interface SentValue {
    variableId: number;
    integerValue: number;
}

const SETPOINT = "devices.S1.points.writable.Setpoint";
const UNLIMITED = "devices.S1.points.writable.Unlimited";
const SWITCH = "devices.S1.points.writable.Switch";
const OUTDOOR = "devices.S1.points.readOnly.Outdoor";

function createPoint(title: string, type: string, value: number, writable: boolean, limits = [0, 0]): any {
    return {
        title,
        description: "",
        metadata: {
            variableType: type,
            isWritable: writable,
            divisor: type === "binary" ? 1 : 10,
            minValue: limits[0],
            maxValue: limits[1],
        },
        value: { type: "datavalue", isOk: true, variableId: 0, integerValue: value },
    };
}

describe("writing and polling", () => {
    let adapter: Internals;
    let sent: SentValue[];
    let points: Record<string, any>;
    let mode: "ok" | "reject" | "ignore" | "offline";

    async function write(id: string, val: unknown): Promise<void> {
        adapter.states.set(id, { val, ack: false });
        await adapter.onStateChange(`nibe-rest-api.0.${id}`, { val, ack: false });
    }

    beforeEach(async () => {
        sent = [];
        mode = "ok";
        points = {
            1: createPoint("Setpoint", "integer", 210, true, [50, 700]),
            2: createPoint("Switch", "binary", 0, true),
            3: createPoint("Outdoor", "integer", 55, false),
            4: createPoint("Unlimited", "integer", 10, true),
        };
        adapter = new NibeRestApi() as unknown as Internals;
        adapter.config = { baseUrl: "https://10.0.0.2:8443", username: "u", password: "secret", writeLockInterval: 0 };
        adapter.apiRequest = options => {
            if (mode === "offline") {
                return Promise.reject(new Error("offline"));
            }
            if (options.method === "PATCH") {
                const value = (options.body as SentValue[])[0];
                sent.push(value);
                if (mode === "reject") {
                    return Promise.resolve({ [value.variableId]: "error: read only value" });
                }
                if (mode === "ok") {
                    points[value.variableId].value.integerValue = value.integerValue;
                }
                return Promise.resolve({ [value.variableId]: "modified" });
            }
            if (options.path === "/api/v1/devices") {
                const product = { serialNumber: "S1", name: "S1255", manufacturer: "NIBE", firmwareId: "nibe-n" };
                return Promise.resolve({
                    devices: [{ deviceIndex: 0, aidMode: "off", smartMode: "normal", product }],
                });
            }
            const pointId = /points\/(\d+)$/.exec(options.path)?.[1];
            return Promise.resolve(pointId ? points[pointId] : points);
        };
        await adapter.pollApi();
    });

    afterEach(() => adapter.removeAllListeners());

    it("writes a valid value and acknowledges it", async () => {
        await write(SETPOINT, 22.5);
        expect(sent[0].integerValue).to.equal(225);
        expect(adapter.states.get(SETPOINT)).to.include({ val: 22.5, ack: true });
    });

    it("accepts the limits themselves and values of points without limits", async () => {
        await write(SETPOINT, 5);
        await write(SETPOINT, 70);
        await write(UNLIMITED, -3);
        expect(sent.map(value => value.integerValue)).to.deep.equal([50, 700, -30]);
    });

    for (const value of [500, 4.9, null, "", "  ", "abc", true, false, NaN]) {
        it(`never sends ${JSON.stringify(value)} (${typeof value}) to a numeric point`, async () => {
            await write(SETPOINT, value);
            expect(sent).to.have.length(0);
            expect(adapter.states.get(SETPOINT)).to.include({ val: 21, ack: true });
        });
    }

    it("parses switch values strictly", async () => {
        for (const value of [true, "false", 1, "0", "TRUE"]) {
            await write(SWITCH, value);
        }
        expect(sent.map(value => value.integerValue)).to.deep.equal([1, 0, 1, 0, 1]);

        for (const value of [null, "", "off", 2]) {
            await write(SWITCH, value);
        }
        expect(sent).to.have.length(5);
    });

    it("restores the real value if the heat pump rejects a write", async () => {
        mode = "reject";
        await write(SETPOINT, 30);
        expect(adapter.states.get(SETPOINT)).to.include({ val: 21, ack: true });
    });

    it("restores the real value and warns if a write is silently ignored", async () => {
        mode = "ignore";
        await write(SETPOINT, 30);
        expect(adapter.states.get(SETPOINT)).to.include({ val: 21, ack: true });
        expect(adapter.logs.some(entry => entry.startsWith("warn: Point 1 was written"))).to.equal(true);
    });

    it("does not throw and restores the last value if the heat pump is offline", async () => {
        mode = "offline";
        await write(SETPOINT, 30);
        expect(adapter.states.get(SETPOINT)).to.include({ val: 21, ack: true, q: 0x42 });
    });

    it("rejects invalid device modes", async () => {
        await write("devices.S1.aidMode", "foo");
        expect(adapter.logs.some(entry => entry.includes('Invalid value "foo"'))).to.equal(true);
    });

    it("applies the write lock to parallel writes", async () => {
        adapter.config.writeLockInterval = 120;
        await Promise.all([write(SETPOINT, 22), write(SETPOINT, 23)]);
        expect(sent).to.have.length(1);
    });

    it("keeps objects if points are missing in a response and recovers afterwards", async () => {
        const outdoor = points[3];
        delete points[3];
        await adapter.pollApi();
        expect(adapter.deletedObjects).to.deep.equal([]);
        expect(adapter.states.get(OUTDOOR)).to.include({ val: 5.5, q: 0x42 });

        points[3] = outdoor;
        await adapter.pollApi();
        expect(adapter.states.get(OUTDOOR)).to.include({ val: 5.5, q: 0 });
    });

    it("keeps the path of duplicate names stable if one of them is missing", async () => {
        points[5] = createPoint("Outdoor", "integer", 60, false);
        points[6] = createPoint("Outdoor", "integer", 70, false);
        delete points[3];
        await adapter.pollApi();
        delete points[5];
        points[6].value.integerValue = 80;
        await adapter.pollApi();
        expect(adapter.states.get(`${OUTDOOR}_6`)).to.include({ val: 8 });
    });

    it("does not combine stored credentials with a foreign address", () => {
        expect(adapter.getCredentials({ baseUrl: "https://evil.test" }).password).to.equal(undefined);
        expect(adapter.getCredentials({ baseUrl: "https://10.0.0.2:8443/" }).password).to.equal(undefined);
        expect(adapter.getCredentials().password).to.equal("secret");
    });
});
