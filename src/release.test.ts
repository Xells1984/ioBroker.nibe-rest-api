import { expect } from "chai";
import { NibeRestApi } from "./main";

const SERIAL = "06600000000123";
const MASKED = "***123";

describe("write release and log", () => {
    let adapter: any;
    let requests: any[];
    let objects: Map<string, any>;
    const path = (title: string): string => `devices.${SERIAL}.points.writable.${title}`;

    const start = async (config: Record<string, unknown>): Promise<void> => {
        const point = (title: string): any => ({
            title,
            description: "",
            metadata: {
                variableType: "integer",
                variableSize: "u8",
                isWritable: true,
                divisor: 1,
                minValue: 0,
                maxValue: 9,
            },
            value: { type: "datavalue", isOk: true, integerValue: 1, stringValue: "" },
        });
        const points: Record<string, any> = { 1: point("One"), 2: point("Two") };
        const device: any = {
            deviceIndex: 0,
            aidMode: "off",
            smartMode: "normal",
            product: { serialNumber: SERIAL, name: "" },
        };
        requests = [];
        objects = new Map();
        adapter = new NibeRestApi();
        adapter.config = { baseUrl: "https://10.0.0.2:8443", username: "u", password: "secret", ...config };
        adapter.extendObjectAsync = (id: string, object: any): Promise<void> => {
            objects.set(id, object);
            return Promise.resolve();
        };
        adapter.apiRequest = (options: any): Promise<unknown> => {
            requests.push(options);
            if (options.method === "PATCH") {
                const { variableId, integerValue } = options.body[0];
                points[variableId].value.integerValue = integerValue;
                return Promise.resolve({ [variableId]: "modified" });
            }
            if (options.method === "POST") {
                Object.assign(device, options.body);
                return Promise.resolve(undefined);
            }
            if (options.path === "/api/v1/devices") {
                return Promise.resolve({ devices: [device] });
            }
            const pointId = /points\/(\d+)$/.exec(options.path)?.[1];
            return Promise.resolve(pointId ? points[pointId] : options.path.endsWith("/points") ? points : device);
        };
        await adapter.pollApi();
        requests = [];
    };
    const write = async (id: string, val: unknown): Promise<void> => {
        adapter.states.set(id, { val, ack: false });
        await adapter.onStateChange(`${adapter.namespace}.${id}`, { val, ack: false });
    };

    afterEach(() => adapter.removeAllListeners());

    it("allows all writable points by default", async () => {
        await start({});
        await write(path("Two"), 5);
        await write(`devices.${SERIAL}.smartMode`, "away");
        expect(requests.filter(request => request.method)).to.have.length(2);
        expect(objects.get(path("Two")).common.write).to.equal(true);
    });

    it("only writes released points", async () => {
        await start({
            restrictWrites: true,
            discoveredPointCatalog: [
                { deviceId: SERIAL, pointId: 1, writeAllowed: true },
                { deviceId: SERIAL, pointId: 2 },
            ],
        });
        expect(objects.get(path("One")).common).to.include({ write: true, role: "level" });
        expect(objects.get(path("Two")).common).to.include({ write: false, role: "value" });
        expect(objects.get(path("Two")).native.isWritable).to.equal(true);

        await write(path("Two"), 5);
        await write(`devices.${SERIAL}.aidMode`, "on");
        expect(requests).to.have.length(0);
        expect(adapter.states.get(path("Two"))).to.include({ val: 1, ack: true });
        expect(adapter.states.get(`devices.${SERIAL}.aidMode`)).to.include({ val: "off", ack: true });

        await write(path("One"), 5);
        expect(adapter.states.get(path("One"))).to.include({ val: 5, ack: true });
    });

    it("blocks everything if nothing is released and has a separate release for the modes", async () => {
        await start({ restrictWrites: true, allowModeWrites: true });
        await write(path("One"), 5);
        expect(requests).to.have.length(0);
        await write(`devices.${SERIAL}.smartMode`, "away");
        expect(adapter.states.get(`devices.${SERIAL}.smartMode`)).to.include({ val: "away", ack: true });
    });

    it("does not send a request for values rejected by the adapter", async () => {
        await start({});
        await write(path("One"), 99);
        expect(requests).to.have.length(0);
        expect(adapter.states.get(path("One"))).to.include({ val: 1, ack: true });

        await write(path("One"), 5);
        requests = [];
        await write(path("One"), 6);
        expect(requests).to.have.length(0);
        expect(adapter.states.get(path("One"))).to.include({ val: 5, ack: true });
    });

    it("never logs the complete serial number", async () => {
        await start({});
        await write(path("One"), 99);
        adapter.apiRequest = () => Promise.reject(new Error(`GET /devices/${SERIAL}/points failed`));
        await adapter.pollApi();
        const log = adapter.logs.join("\n");
        expect(log).to.contain(MASKED).and.not.to.contain(SERIAL);
        expect(adapter.states.get("info.lastError").val).to.equal(`GET /devices/${MASKED}/points failed`);
    });

    it("shows how the certificate is checked", async () => {
        await start({});
        const message = (config: Record<string, unknown>): string => {
            Object.assign(adapter.config, config);
            return adapter.formatApiErrorMessage({ path: "/x" }, new URL("https://10.0.0.2:8443/x"), 500, "error");
        };
        expect(message({ ignoreTlsErrors: true })).to.contain("certificate=not verified");
        expect(message({ certFingerprint: "AB".repeat(32) })).to.contain("certificate=fingerprint checked");
        expect(message({ ignoreTlsErrors: false, certFingerprint: "" })).to.contain("certificate=strict");
    });
});
