import { expect } from "chai";
import { NibeRestApi } from "./main";

// Formats and peculiarities as reported by real heat pumps (firmware 4.13 to 4.15)
describe("values of real heat pumps", () => {
    let adapter: any;
    let points: Record<string, any>;
    let device: Record<string, any>;
    let sent: any[];
    let acceptedKey: string;
    let strictKeys: boolean;

    const point = (title: string, value: number, metadata: Record<string, unknown>): any => ({
        title,
        description: "",
        metadata: { variableType: "integer", variableSize: "u8", isWritable: true, divisor: 1, ...metadata },
        value: { type: "datavalue", isOk: true, integerValue: value, stringValue: "" },
    });
    const write = async (id: string, val: unknown): Promise<void> => {
        adapter.states.set(id, { val, ack: false });
        await adapter.onStateChange(`${adapter.namespace}.${id}`, { val, ack: false });
    };
    const readOnly = (title: string): any => adapter.states.get(`devices.S1.points.readOnly.${title}`);
    const writable = (title: string): any => adapter.states.get(`devices.S1.points.writable.${title}`);

    beforeEach(async () => {
        sent = [];
        acceptedKey = "smartMode";
        strictKeys = false;
        device = { deviceIndex: 0, aidMode: "off", smartMode: "normal", product: { serialNumber: "S1", name: "" } };
        points = {
            5: point("Sensor", -32768, { variableSize: "s16", isWritable: false, divisor: 10 }),
            7: point("Counter", 65535, { variableSize: "u16", minValue: 0, maxValue: 65535 }),
            2685: point("Date", 6179, { variableType: "date", variableSize: "unknown", isWritable: false }),
            3708: point("Time", 5400, {
                variableType: "time",
                variableSize: "unknown",
                minValue: 0,
                maxValue: 86400,
            }),
            3706: point("Switch", 0, { minValue: 0, maxValue: 1 }),
            3697: point("Level", 0, { minValue: 0, maxValue: 3 }),
            3702: point("Stop", 700, { variableSize: "s16", divisor: 10, minValue: 55, maxValue: 700 }),
            29258: point("PV", 17, { variableSize: "u16", unit: "kW", minValue: 0, maxValue: 65535 }),
        };
        adapter = new NibeRestApi();
        adapter.config = { baseUrl: "https://10.0.0.2:8443", username: "u", password: "secret", writeLockInterval: 0 };
        adapter.apiRequest = (options: any): Promise<unknown> => {
            if (options.method) {
                sent.push(options.body[0] ?? options.body);
            }
            if (options.method === "PATCH") {
                const { variableId, integerValue } = options.body[0];
                points[variableId].value.integerValue = integerValue;
                return Promise.resolve({ [variableId]: "modified" });
            }
            if (options.method === "POST") {
                if (acceptedKey in options.body) {
                    device.smartMode = options.body[acceptedKey];
                } else if (strictKeys) {
                    return Promise.reject(Object.assign(new Error("Bad request"), { statusCode: 400 }));
                }
                return Promise.resolve(undefined);
            }
            if (options.path === "/api/v1/devices") {
                return Promise.resolve({ devices: [device] });
            }
            const pointId = /points\/(\d+)$/.exec(options.path)?.[1];
            return Promise.resolve(pointId ? points[pointId] : options.path.endsWith("/points") ? points : device);
        };
        await adapter.pollApi();
    });

    afterEach(() => adapter.removeAllListeners());

    it("reports no value for a sensor that is not connected", () => {
        expect(readOnly("Sensor")).to.deep.include({ val: null, q: 0x82 });
        expect(writable("Counter")).to.deep.include({ val: 65535, q: 0 });
    });

    it("removes invisible hyphens from titles without changing the path", async () => {
        points[3706].title = "Ven\u00ADti\u00ADlation";
        adapter.pointStateIndex.clear();
        const objects = new Map<string, any>();
        adapter.extendObjectAsync = (id: string, object: any): Promise<void> => {
            objects.set(id, object);
            return Promise.resolve();
        };
        await adapter.pollApi();
        expect(objects.get("devices.S1.points.writable.Ventilation").common.name).to.equal("Ventilation");
        const catalog = await adapter.buildDiscoveredPointCatalog({ ...adapter.config, deviceIds: "" });
        expect(catalog.find((entry: any) => entry.pointId === 3706).title).to.equal("Ventilation");
    });

    it("converts times and dates", async () => {
        expect(writable("Time").val).to.equal("01:30");
        expect(readOnly("Date").val).to.equal("2026-12-02");
        await write("devices.S1.points.writable.Time", "23:05");
        expect(sent[0].integerValue).to.equal(83100);
        expect(writable("Time").val).to.equal("23:05");
    });

    for (const value of ["24:00", "25:99", "", null, 90, "1"]) {
        it(`never sends ${JSON.stringify(value)} as a time`, async () => {
            await write("devices.S1.points.writable.Time", value);
            expect(sent).to.have.length(0);
            expect(writable("Time").val).to.equal("01:30");
        });
    }

    it("only accepts real dates", () => {
        expect(adapter.parseTimeOrDate("2026-12-02", "date")).to.equal(6179);
        for (const value of ["2027-02-30", "2009-12-31", "02.12.2026", "", null]) {
            expect(() => adapter.parseTimeOrDate(value, "date")).to.throw("Invalid date");
        }
    });

    it("accepts true and false only for switches", async () => {
        await write("devices.S1.points.writable.Switch", true);
        expect(sent[0].integerValue).to.equal(1);
        await write("devices.S1.points.writable.Switch", false);
        expect(sent[1].integerValue).to.equal(0);
        await write("devices.S1.points.writable.Level", true);
        expect(sent).to.have.length(2);
    });

    it("corrects known errors of the firmware, but only as long as they exist", async () => {
        expect(writable("PV").val).to.equal(0.17);
        await write("devices.S1.points.writable.Stop", 20);
        expect(sent).to.have.length(0);
        await write("devices.S1.points.writable.Stop", 60);
        expect(sent[0].integerValue).to.equal(600);

        points[29258].metadata.divisor = 1000;
        await adapter.pollApi();
        expect(writable("PV").val).to.equal(0.017);
    });

    for (const strict of [false, true]) {
        it(`uses the other spelling of a mode if the first one is ${strict ? "rejected" : "ignored"}`, async () => {
            acceptedKey = "smartmode";
            strictKeys = strict;
            await write("devices.S1.smartMode", "away");
            expect(sent).to.deep.equal([{ smartMode: "away" }, { smartmode: "away" }]);
            expect(adapter.states.get("devices.S1.smartMode").val).to.equal("away");
        });
    }

    it("writes a mode only once if it was accepted", async () => {
        await write("devices.S1.smartMode", "away");
        expect(sent).to.deep.equal([{ smartMode: "away" }]);
    });

    it("sends only one request at a time, also after an error", async () => {
        const queued = new NibeRestApi() as any;
        let active = 0;
        let maximum = 0;
        queued.sendApiRequest = async ({ path }: { path: string }): Promise<string> => {
            maximum = Math.max(maximum, ++active);
            await new Promise(resolve => setTimeout(resolve, 2));
            active--;
            if (path === "2") {
                throw new Error("failed");
            }
            return path;
        };
        const results = await Promise.allSettled(["1", "2", "3"].map(path => queued.apiRequest({ path })));
        expect(maximum).to.equal(1);
        expect(results.map(result => result.status)).to.deep.equal(["fulfilled", "rejected", "fulfilled"]);
        queued.removeAllListeners();
    });
});
