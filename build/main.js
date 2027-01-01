"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var main_exports = {};
__export(main_exports, {
  NibeRestApi: () => NibeRestApi
});
module.exports = __toCommonJS(main_exports);
var utils = __toESM(require("@iobroker/adapter-core"));
var import_node_buffer = require("node:buffer");
var https = __toESM(require("node:https"));
var tls = __toESM(require("node:tls"));
class ApiRequestError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.isConnectionError = statusCode === void 0 || statusCode >= 500;
  }
  isConnectionError;
}
const NO_ENABLED_DEVICES_MARKER = "__none__";
const NOT_CONNECTED_VALUES = {
  s16: -32768,
  u16: 65535,
  s32: -2147483648,
  u32: 4294967295
};
const METADATA_CORRECTIONS = {
  // PV power: one step is 10 W, not 1 kW
  29258: { wrong: { unit: "kW", divisor: 1 }, correct: { divisor: 100, decimal: 2 } },
  // Maximum compressor frequency: the raw value already is the frequency in Hz
  259: { wrong: { unit: "Hz", divisor: 100 }, correct: { divisor: 1 } },
  // Stop temperature of the periodic hot water increase (legionella protection): 55 °C, not 5.5 °C
  3702: { wrong: { divisor: 10, minValue: 55 }, correct: { minValue: 550 } }
};
const SECONDS_PER_DAY = 86400;
const DATE_OFFSET_MS = Date.UTC(2010, 0, 1);
const INVISIBLE_WORD_JOINERS = /\u00AD|\u034F|\u061C|\u115F|\u1160|\u17B4|\u17B5|\u180B|\u180C|\u180D|\u200B|\u200C|\u200D|\u200E|\u200F|\u202A|\u202B|\u202C|\u202D|\u202E|\u2060|\u2061|\u2062|\u2063|\u2064|\u2065|\u2066|\u2067|\u2068|\u2069|\u206A|\u206B|\u206C|\u206D|\u206E|\u206F|\uFE00|\uFE01|\uFE02|\uFE03|\uFE04|\uFE05|\uFE06|\uFE07|\uFE08|\uFE09|\uFE0A|\uFE0B|\uFE0C|\uFE0D|\uFE0E|\uFE0F|\uFEFF/gu;
const COMBINING_MARKS = /[\u0300-\u036f]/g;
class NibeRestApi extends utils.Adapter {
  static API_REQUEST_TIMEOUT_MS = 15e3;
  /** Limit for the complete request, so a very slow response cannot block polling forever. */
  static API_TOTAL_TIMEOUT_MS = 12e4;
  /** Waiting times after consecutive connection errors, so a blocked heat pump gets time to recover. */
  static CONNECTION_RETRY_SECONDS = [60, 60, 120, 300];
  /** Pause after the start, so several restarts in a row do not put load on the heat pump. */
  static START_DELAY_MS = 3e3;
  /** A running request may finish before the adapter stops. Has to be shorter than "stopTimeout" in io-package.json. */
  static STOP_GRACE_MS = 8e3;
  static MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
  /** ioBroker quality code "device not connected". */
  static QUALITY_NOT_CONNECTED = 66;
  /** ioBroker quality code "sensor not connected". */
  static QUALITY_SENSOR_NOT_CONNECTED = 130;
  pollTimer;
  customPollTimer;
  pollInProgress = false;
  customPollInProgress = false;
  writablePoints = /* @__PURE__ */ new Map();
  deviceModes = /* @__PURE__ */ new Map();
  loggedUnknownPointShapes = /* @__PURE__ */ new Set();
  lastSuccessfulWrites = /* @__PURE__ */ new Map();
  objectDefinitionCache = /* @__PURE__ */ new Map();
  stateValueCache = /* @__PURE__ */ new Map();
  pointStateIndex = /* @__PURE__ */ new Map();
  pointStateDescriptors = /* @__PURE__ */ new Map();
  customPollLastRun = /* @__PURE__ */ new Map();
  unresolvedCustomPolls = /* @__PURE__ */ new Set();
  missingPointKeys = /* @__PURE__ */ new Set();
  devicesWithLoadedPaths = /* @__PURE__ */ new Set();
  /** Time of the last write attempt per state, used to ignore older poll responses. */
  lastWriteAttempts = /* @__PURE__ */ new Map();
  /** End of the last queued request, the heat pump must not get several requests at the same time. */
  requestQueue = Promise.resolve();
  serialNumbers = /* @__PURE__ */ new Set();
  /** All messages use this logger, so that logs can be shared without the serial number of the heat pump. */
  logger = {
    debug: (message) => this.log.debug(this.maskSerialNumbers(message)),
    info: (message) => this.log.info(this.maskSerialNumbers(message)),
    warn: (message) => this.log.warn(this.maskSerialNumbers(message)),
    error: (message) => this.log.error(this.maskSerialNumbers(message))
  };
  abortActiveRequest;
  stopping = false;
  connectionErrorCount = 0;
  tlsHintLogged = false;
  lastPollError = "";
  /**
   * Creates the adapter instance with the standard ioBroker lifecycle handlers.
   *
   * @param options Adapter options supplied by ioBroker during startup or tests.
   */
  constructor(options = {}) {
    super({
      ...options,
      name: "nibe-rest-api"
    });
    this.on("ready", this.onReady.bind(this));
    this.on("stateChange", this.onStateChange.bind(this));
    this.on("unload", this.onUnload.bind(this));
    this.on("message", this.onMessage.bind(this));
  }
  async onReady() {
    var _a, _b, _c;
    for (const entry of [
      ...(_a = this.config.discoveredPointCatalog) != null ? _a : [],
      ...(_b = this.config.deviceDisplayNames) != null ? _b : []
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
        write: false
      },
      native: {}
    });
    await this.setObjectNotExistsAsync("info.lastError", {
      type: "state",
      common: {
        name: "Last error message",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    });
    if (!((_c = this.config.baseUrl) == null ? void 0 : _c.trim())) {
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
  onUnload(callback) {
    this.stopping = true;
    try {
      this.clearTimeout(this.pollTimer);
      this.clearTimeout(this.customPollTimer);
      this.pollTimer = void 0;
      this.customPollTimer = void 0;
    } catch (error) {
      this.logger.error(`Error during unloading: ${error.message}`);
    }
    if (!this.abortActiveRequest) {
      callback();
      return;
    }
    const timeout = new Promise(
      (resolve) => AbortSignal.timeout(NibeRestApi.STOP_GRACE_MS).addEventListener("abort", () => resolve())
    );
    void Promise.race([this.requestQueue, timeout]).then(() => {
      var _a;
      (_a = this.abortActiveRequest) == null ? void 0 : _a.call(this);
      callback();
    });
  }
  async onStateChange(id, state) {
    if (!state || state.ack) {
      return;
    }
    const stateId = id.replace(`${this.namespace}.`, "");
    const isMode = this.deviceModes.has(stateId);
    if (!isMode && !this.writablePoints.has(stateId)) {
      this.logger.warn(
        `Value for ${stateId} was not written: the state is read-only or the heat pump has not been reached yet`
      );
      return;
    }
    if (!this.isWriteReleased(stateId)) {
      this.logger.warn(`Value for ${stateId} was not written: writing is not released in the adapter settings`);
      await this.restoreConfirmedValue(stateId);
      return;
    }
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
      if (confirmedState && this.lastWriteAttempts.get(stateId) === previousAttempt) {
        this.logger.error(`Failed to process write for ${stateId}: ${error.message}`);
        await this.setCachedStateValue(
          "info.lastError",
          this.maskSerialNumbers(error.message),
          true
        );
        await this.setCachedState(stateId, { ...confirmedState, ack: true });
        return;
      }
      await this.recoverFromFailedWrite(stateId, error, confirmedState);
    }
  }
  async restoreConfirmedValue(stateId) {
    const confirmedState = this.stateValueCache.get(stateId);
    if (confirmedState) {
      this.stateValueCache.delete(stateId);
      await this.setCachedState(stateId, { ...confirmedState, ack: true });
    }
  }
  isWriteReleased(stateId) {
    if (this.deviceModes.has(stateId)) {
      return this.areModesReleased();
    }
    const descriptor = this.writablePoints.get(stateId);
    return !!descriptor && this.isPointReleased(descriptor.deviceId, descriptor.pointId);
  }
  areModesReleased() {
    return !this.config.restrictWrites || this.config.allowModeWrites === true;
  }
  isPointReleased(deviceId, pointId) {
    var _a;
    if (!this.config.restrictWrites) {
      return true;
    }
    return ((_a = this.config.discoveredPointCatalog) != null ? _a : []).some(
      (entry) => {
        var _a2;
        return entry.writeAllowed === true && ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) === deviceId && Number(entry.pointId) === pointId;
      }
    );
  }
  /**
   * Reserves the write lock directly before a request is sent, so that parallel writes cannot bypass it.
   * It stays active if the result is unknown (e.g. timeout), because the value may have been written.
   *
   * @param stateId State that is written.
   * @returns Function that releases the lock if the heat pump explicitly rejected the value.
   */
  reserveWriteLock(stateId) {
    const previousWrite = this.lastSuccessfulWrites.get(stateId);
    this.lastSuccessfulWrites.set(stateId, this.now());
    this.lastWriteAttempts.set(stateId, this.now());
    return () => {
      if (previousWrite === void 0) {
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
  async sendWriteRequest(stateId, options) {
    var _a;
    const releaseWriteLock = this.reserveWriteLock(stateId);
    try {
      const response = await this.apiRequest(options);
      return { response, releaseWriteLock };
    } catch (error) {
      const statusCode = (_a = error.statusCode) != null ? _a : 0;
      if (statusCode >= 400 && statusCode < 500) {
        releaseWriteLock();
      }
      throw error;
    } finally {
      this.lastWriteAttempts.set(stateId, this.now());
    }
  }
  async recoverFromFailedWrite(stateId, error, confirmedState) {
    this.logger.error(`Failed to process write for ${stateId}: ${error.message}`);
    try {
      await this.setCachedStateValue("info.lastError", this.maskSerialNumbers(error.message), true);
      await this.refreshSingleState(stateId);
    } catch (refreshError) {
      this.logger.warn(`Could not read back ${stateId} after failed write: ${refreshError.message}`);
      if (!confirmedState) {
        return;
      }
      try {
        await this.setCachedState(stateId, {
          val: confirmedState.val,
          ack: true,
          q: NibeRestApi.QUALITY_NOT_CONNECTED
        });
      } catch (restoreError) {
        this.logger.warn(`Could not restore ${stateId}: ${restoreError.message}`);
      }
    }
  }
  rememberSerialNumber(serialNumber) {
    const text = typeof serialNumber === "string" ? serialNumber.trim() : "";
    if (text.length >= 6) {
      this.serialNumbers.add(text);
    }
  }
  maskSerialNumbers(message) {
    let masked = message;
    for (const serialNumber of this.serialNumbers) {
      masked = masked.replaceAll(serialNumber, `***${serialNumber.slice(-3)}`);
    }
    return masked;
  }
  async onMessage(obj) {
    var _a, _b, _c, _d, _e;
    if (!obj.command) {
      return;
    }
    try {
      if (obj.command === "discoverPoints") {
        this.logger.debug(
          `Received admin message discoverPoints from ${(_a = obj.from) != null ? _a : "unknown"} with callback ${obj.callback ? "yes" : "no"}`
        );
        const payload = this.isRecord(obj.message) ? obj.message : {};
        const discoveryConfig = {
          baseUrl: (_b = this.readString(payload.baseUrl)) == null ? void 0 : _b.trim(),
          username: this.readString(payload.username),
          password: this.readString(payload.password),
          basicAuth: (_c = this.readString(payload.basicAuth)) == null ? void 0 : _c.trim(),
          ignoreTlsErrors: typeof payload.ignoreTlsErrors === "boolean" ? payload.ignoreTlsErrors : void 0,
          certFingerprint: (_d = this.readString(payload.certFingerprint)) == null ? void 0 : _d.trim(),
          deviceIds: (_e = this.readString(payload.deviceIds)) == null ? void 0 : _e.trim()
        };
        const catalog = await this.buildDiscoveredPointCatalog(
          discoveryConfig.baseUrl ? discoveryConfig : void 0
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
        `Admin message ${obj.command} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      this.sendMessageResponse(obj, { error: error.message });
    }
  }
  /** Monotonic time in milliseconds, which is not affected if the system clock is changed. */
  now() {
    return performance.timeOrigin + performance.now();
  }
  isConnectionError(error) {
    return (error == null ? void 0 : error.isConnectionError) === true;
  }
  scheduleNextPoll(connectionLost = false) {
    if (this.stopping) {
      return;
    }
    if (this.pollTimer) {
      this.clearTimeout(this.pollTimer);
    }
    const configuredSeconds = Math.min(Math.max(Number(this.config.pollInterval) || 1800, 10), 86400);
    const retrySeconds = NibeRestApi.CONNECTION_RETRY_SECONDS;
    const retryIndex = Math.min(Math.max(this.connectionErrorCount, 1), retrySeconds.length) - 1;
    const intervalSeconds = connectionLost ? Math.min(configuredSeconds, retrySeconds[retryIndex]) : configuredSeconds;
    this.pollTimer = this.setTimeout(() => {
      void this.pollApi();
    }, intervalSeconds * 1e3);
  }
  scheduleNextCustomPoll() {
    if (this.stopping) {
      return;
    }
    if (this.customPollTimer) {
      this.clearTimeout(this.customPollTimer);
    }
    this.customPollTimer = this.setTimeout(() => {
      void this.runCustomPointPolls();
    }, 1e3);
  }
  async pollApi() {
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
      const devicesResponse = await this.apiRequest({ path: "/api/v1/devices" });
      this.logger.debug("pollApi received /api/v1/devices response");
      const devicesResponseDurationMs = Math.round(this.now() - devicesRequestStartedAt);
      const devices = this.filterConfiguredDevices(this.getDeviceList(devicesResponse));
      this.logger.debug(
        `Poll devices response in ${devicesResponseDurationMs}ms, ${devices.length} device(s) selected from ${devicesResponse.devices.length}`
      );
      for (const device of devices) {
        await this.syncDevice(device, devicesRequestStartedAt);
      }
      this.connectionErrorCount = 0;
      await this.setCachedStateValue("info.connection", true, true);
      await this.setCachedStateValue("info.lastSync", (/* @__PURE__ */ new Date()).toISOString(), true);
      await this.setCachedStateValue("info.lastError", "", true);
      if (this.lastPollError) {
        this.logger.info("Connection to the heat pump restored");
        this.lastPollError = "";
      }
    } catch (error) {
      connectionLost = this.isConnectionError(error);
      this.connectionErrorCount = connectionLost ? this.connectionErrorCount + 1 : 0;
      await this.reportPollError(error);
    } finally {
      this.logger.debug(`Poll cycle finished in ${Date.now() - pollStartedAt}ms`);
      this.pollInProgress = false;
      this.scheduleNextPoll(connectionLost);
      this.scheduleNextCustomPoll();
    }
  }
  async reportPollError(error) {
    if (this.stopping) {
      return;
    }
    this.logger[this.lastPollError === error.message ? "debug" : "error"](`Polling failed: ${error.message}`);
    this.lastPollError = error.message;
    await this.setCachedStateValue("info.connection", false, true);
    await this.setCachedStateValue("info.lastError", this.maskSerialNumbers(error.message), true);
  }
  async runCustomPointPolls() {
    var _a, _b, _c, _d, _e;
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
          const unresolvedKey = `${(_a = schedule.deviceId) != null ? _a : "*"}:${schedule.pointId}`;
          if (!this.unresolvedCustomPolls.has(unresolvedKey)) {
            this.unresolvedCustomPolls.add(unresolvedKey);
            this.logger.debug(
              `Custom point poll could not yet resolve point ${schedule.pointId} on ${(_b = schedule.deviceId) != null ? _b : "all devices"}. A full poll must discover the point first.`
            );
          }
          continue;
        }
        this.unresolvedCustomPolls.delete(`${(_c = schedule.deviceId) != null ? _c : "*"}:${schedule.pointId}`);
        for (const stateId of resolvedStateIds) {
          const scheduleKey = `${stateId}:${schedule.intervalMs}`;
          const lastRun = (_d = this.customPollLastRun.get(scheduleKey)) != null ? _d : 0;
          if (now - lastRun < schedule.intervalMs) {
            continue;
          }
          this.logger.debug(
            `Custom point poll triggered for ${stateId} (point ${schedule.pointId}, device ${(_e = schedule.deviceId) != null ? _e : "auto"}, interval ${Math.round(schedule.intervalMs / 1e3)}s)`
          );
          this.customPollLastRun.set(scheduleKey, this.now());
          try {
            await this.refreshSingleState(stateId);
          } catch (error) {
            this.logger.debug(`Custom point poll of ${stateId} failed: ${error.message}`);
            if (this.isConnectionError(error) && error.statusCode === void 0) {
              await this.reportPollError(error);
              this.scheduleNextPoll(true);
              return;
            }
          }
        }
      }
    } catch (error) {
      this.logger.debug(`Custom point polling failed: ${error.message}`);
    } finally {
      this.customPollInProgress = false;
      this.scheduleNextCustomPoll();
    }
  }
  async buildDiscoveredPointCatalog(discoveryConfig) {
    const cachedCatalog = await this.buildDiscoveredPointCatalogFromObjects();
    if (cachedCatalog.length && !(discoveryConfig == null ? void 0 : discoveryConfig.baseUrl)) {
      return cachedCatalog;
    }
    const devicesResponse = await this.apiRequest({ path: "/api/v1/devices" }, discoveryConfig);
    const devices = this.filterConfiguredDevices(this.getDeviceList(devicesResponse), discoveryConfig == null ? void 0 : discoveryConfig.deviceIds);
    const catalog = [];
    for (const device of devices) {
      const deviceId = device.product.serialNumber || String(device.deviceIndex);
      const deviceName = device.product.name || deviceId;
      const points = await this.apiRequest(
        {
          path: `/api/v1/devices/${encodeURIComponent(deviceId)}/points`
        },
        discoveryConfig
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
          currentValue: this.convertPointToStateValue(point)
        });
      }
    }
    return catalog.sort(
      (left, right) => left.deviceId.localeCompare(right.deviceId) || left.pointId - right.pointId || left.title.localeCompare(right.title)
    );
  }
  async buildDiscoveredPointCatalogFromObjects() {
    var _a, _b, _c, _d, _e, _f;
    const objects = await this.getAdapterObjectsAsync();
    const catalog = [];
    const productNamesByDeviceId = /* @__PURE__ */ new Map();
    for (const [objectId, object] of Object.entries(objects)) {
      if (object.type !== "state" || !objectId.endsWith(".product.name") || !this.isRecord(object.native)) {
        continue;
      }
      const deviceId = (_a = this.readString(object.native.deviceId)) == null ? void 0 : _a.trim();
      if (!deviceId) {
        continue;
      }
      const stateId = objectId.startsWith(`${this.namespace}.`) ? objectId.slice(this.namespace.length + 1) : objectId;
      const state = await this.getStateAsync(stateId).catch(() => null);
      const productName = (_b = this.readString(state == null ? void 0 : state.val)) == null ? void 0 : _b.trim();
      if (productName) {
        productNamesByDeviceId.set(deviceId, productName);
      }
    }
    for (const [, object] of Object.entries(objects)) {
      if (object.type !== "state" || !this.isRecord(object.native)) {
        continue;
      }
      const pointId = Number(object.native.pointId);
      const deviceId = (_c = this.readString(object.native.deviceId)) == null ? void 0 : _c.trim();
      if (!Number.isFinite(pointId) || !deviceId) {
        continue;
      }
      const commonName = typeof object.common.name === "string" ? object.common.name : this.isRecord(object.common.name) ? this.readString(object.common.name.en) || this.readString(object.common.name.de) : void 0;
      const title = ((_d = this.readString(object.native.title)) == null ? void 0 : _d.trim()) || commonName || `Point ${pointId}`;
      const isWritable = (_e = this.readBoolean(object.native.isWritable)) != null ? _e : object.common.write === true;
      const unit = typeof object.common.unit === "string" ? this.normalizePointUnit(object.common.unit) : "";
      const stateId = object._id.startsWith(`${this.namespace}.`) ? object._id.slice(this.namespace.length + 1) : object._id;
      catalog.push({
        deviceId,
        deviceName: ((_f = this.readString(object.native.deviceName)) == null ? void 0 : _f.trim()) || productNamesByDeviceId.get(deviceId) || deviceId,
        pointId,
        title,
        writable: isWritable,
        unit,
        stateId,
        currentValue: null
      });
    }
    return catalog.sort(
      (left, right) => left.deviceId.localeCompare(right.deviceId) || left.pointId - right.pointId || left.title.localeCompare(right.title)
    );
  }
  async getKnownDevicesFromObjects() {
    var _a, _b;
    const objects = await this.getAdapterObjectsAsync();
    const devices = /* @__PURE__ */ new Map();
    for (const [objectId, object] of Object.entries(objects)) {
      if (object.type !== "state" || !objectId.endsWith(".product.name") || !this.isRecord(object.native)) {
        continue;
      }
      const deviceId = (_a = this.readString(object.native.deviceId)) == null ? void 0 : _a.trim();
      if (!deviceId) {
        continue;
      }
      const stateId = objectId.startsWith(`${this.namespace}.`) ? objectId.slice(this.namespace.length + 1) : objectId;
      const state = await this.getStateAsync(stateId).catch(() => null);
      devices.set(deviceId, ((_b = this.readString(state == null ? void 0 : state.val)) == null ? void 0 : _b.trim()) || deviceId);
    }
    return Array.from(devices.entries()).map(([deviceId, deviceName]) => ({ deviceId, deviceName })).sort(
      (left, right) => left.deviceName.localeCompare(right.deviceName) || left.deviceId.localeCompare(right.deviceId)
    );
  }
  /**
   * Another service at the address or a starting heat pump may answer without a device list. This must not count as
   * a successful connection.
   *
   * @param response Response of /api/v1/devices.
   */
  getDeviceList(response) {
    var _a;
    if (!Array.isArray(response == null ? void 0 : response.devices)) {
      throw new ApiRequestError("Unexpected response of the API: no list of devices");
    }
    for (const device of response.devices) {
      this.rememberSerialNumber((_a = device == null ? void 0 : device.product) == null ? void 0 : _a.serialNumber);
    }
    return response.devices;
  }
  filterConfiguredDevices(devices, deviceIdsOverride) {
    var _a;
    const configuredIds = (_a = deviceIdsOverride != null ? deviceIdsOverride : this.config.deviceIds) == null ? void 0 : _a.split(",").map((id) => id.trim()).filter(Boolean);
    if (configuredIds == null ? void 0 : configuredIds.includes(NO_ENABLED_DEVICES_MARKER)) {
      return [];
    }
    if (!(configuredIds == null ? void 0 : configuredIds.length)) {
      return devices;
    }
    const configuredSet = new Set(configuredIds);
    return devices.filter(
      (device) => configuredSet.has(String(device.deviceIndex)) || configuredSet.has(device.product.serialNumber)
    );
  }
  async syncDevice(device, requestedAt) {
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
        this.logger.warn(`Could not read notifications of device ${deviceId}: ${error.message}`);
      }
    }
    if (!notificationsUpdated) {
      await this.flagOutdatedState(`${devicePath}.notifications.activeCount`);
      await this.flagOutdatedState(`${devicePath}.notifications.json`);
    }
    this.logger.debug(`Poll device ${deviceId} synchronized in ${Date.now() - syncStartedAt}ms`);
  }
  async ensureDeviceObjects(devicePath, deviceId, deviceDisplayName) {
    await this.upsertChannel(devicePath, deviceDisplayName || "Device", {
      deviceId,
      isDeviceRoot: true
    });
    await this.upsertChannel(`${devicePath}.product`, "Product", { deviceId });
    await this.upsertChannel(`${devicePath}.points`, "Points", { deviceId });
    await this.upsertChannel(`${devicePath}.points.readOnly`, "Read-only points", { deviceId });
    await this.upsertChannel(`${devicePath}.points.writable`, "Writable points", { deviceId });
    await this.upsertChannel(`${devicePath}.notifications`, "Notifications", { deviceId });
  }
  async upsertChannel(id, name, native = {}) {
    const channelDefinition = {
      type: "channel",
      common: { name },
      native
    };
    await this.upsertObjectIfNeeded(id, channelDefinition);
  }
  async syncDeviceSummary(devicePath, deviceId, device, requestedAt) {
    var _a;
    await this.upsertState(`${devicePath}.deviceIndex`, {
      name: "Device index",
      role: "value",
      type: "number",
      read: true,
      write: false,
      native: { deviceId }
    });
    await this.upsertState(`${devicePath}.aidMode`, {
      name: "Aid mode",
      role: "text",
      type: "string",
      read: true,
      write: this.areModesReleased(),
      states: {
        off: "off",
        on: "on"
      },
      native: { deviceId }
    });
    await this.upsertState(`${devicePath}.smartMode`, {
      name: "Smart mode",
      role: "text",
      type: "string",
      read: true,
      write: this.areModesReleased(),
      states: {
        normal: "normal",
        away: "away"
      },
      native: { deviceId }
    });
    await this.upsertState(`${devicePath}.product.serialNumber`, {
      name: "Serial number",
      role: "text",
      type: "string",
      read: true,
      write: false,
      native: { deviceId }
    });
    await this.upsertState(`${devicePath}.product.name`, {
      name: "Name",
      role: "text",
      type: "string",
      read: true,
      write: false,
      native: { deviceId }
    });
    await this.upsertState(`${devicePath}.product.manufacturer`, {
      name: "Manufacturer",
      role: "text",
      type: "string",
      read: true,
      write: false,
      native: { deviceId }
    });
    await this.upsertState(`${devicePath}.product.firmwareId`, {
      name: "Firmware ID",
      role: "text",
      type: "string",
      read: true,
      write: false,
      native: { deviceId }
    });
    this.deviceModes.set(`${devicePath}.aidMode`, { deviceId, kind: "aidMode" });
    this.deviceModes.set(`${devicePath}.smartMode`, { deviceId, kind: "smartMode" });
    await this.setCachedStateValue(`${devicePath}.deviceIndex`, device.deviceIndex, true);
    for (const kind of ["aidMode", "smartMode"]) {
      if (((_a = this.lastWriteAttempts.get(`${devicePath}.${kind}`)) != null ? _a : 0) < requestedAt) {
        await this.setCachedStateValue(`${devicePath}.${kind}`, device[kind], true);
      }
    }
    await this.setCachedStateValue(`${devicePath}.product.serialNumber`, device.product.serialNumber, true);
    await this.setCachedStateValue(`${devicePath}.product.name`, device.product.name, true);
    await this.setCachedStateValue(`${devicePath}.product.manufacturer`, device.product.manufacturer, true);
    await this.setCachedStateValue(`${devicePath}.product.firmwareId`, device.product.firmwareId, true);
  }
  async syncPoints(devicePath, deviceId) {
    var _a, _b, _c;
    await this.loadKnownPointPaths(devicePath, deviceId);
    const pointsRequestStartedAt = this.now();
    const points = await this.apiRequest({
      path: `/api/v1/devices/${encodeURIComponent(deviceId)}/points`
    });
    const pointsResponseDurationMs = Math.round(this.now() - pointsRequestStartedAt);
    if (!this.isRecord(points)) {
      throw new ApiRequestError("Unexpected response of the API: no list of points");
    }
    const pointsPreparationStartedAt = Date.now();
    let skippedPoints = 0;
    const normalizedPoints = [];
    const discoveredPointKeys = /* @__PURE__ */ new Set();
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
    const pointNameCounts = /* @__PURE__ */ new Map();
    for (const { point } of normalizedPoints) {
      const pointGroup = point.metadata.isWritable ? "writable" : "readOnly";
      const baseName = this.getPointStateBaseName(point.title);
      const countKey = `${pointGroup}:${baseName}`;
      pointNameCounts.set(countKey, ((_a = pointNameCounts.get(countKey)) != null ? _a : 0) + 1);
    }
    const usedPaths = new Set(this.pointStateIndex.values());
    for (const { pointId, point } of normalizedPoints) {
      if (!this.isDiscoveredPointEnabled(deviceId, pointId)) {
        continue;
      }
      const pointGroupPath = point.metadata.isWritable ? `${devicePath}.points.writable` : `${devicePath}.points.readOnly`;
      const baseName = this.getPointStateBaseName(point.title);
      const countKey = `${point.metadata.isWritable ? "writable" : "readOnly"}:${baseName}`;
      const pointStateId = ((_b = pointNameCounts.get(countKey)) != null ? _b : 0) > 1 ? `${baseName}_${pointId}` : baseName;
      const pointIndexKey = this.getPointIndexKey(deviceId, pointId);
      const previousPath = this.pointStateIndex.get(pointIndexKey);
      let pointPath = (previousPath == null ? void 0 : previousPath.startsWith(`${pointGroupPath}.`)) ? previousPath : `${pointGroupPath}.${pointStateId}`;
      if (pointPath !== previousPath && usedPaths.has(pointPath)) {
        pointPath = `${pointGroupPath}.${baseName}_${pointId}`;
      }
      usedPaths.add(pointPath);
      if (previousPath && previousPath !== pointPath) {
        this.pointStateDescriptors.delete(previousPath);
        this.writablePoints.delete(previousPath);
        if (await this.flagOutdatedState(previousPath)) {
          this.logger.info(
            `Point ${pointId} moved from ${previousPath} to ${pointPath}, because the heat pump changed its write access. The old data point is no longer updated.`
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
        unit: this.normalizePointUnit(point.metadata.shortUnit || point.metadata.unit) || void 0,
        desc: this.buildPointDescription(point, pointId),
        native: {
          pointId,
          deviceId,
          title: point.title,
          isWritable: point.metadata.isWritable,
          variableId: point.metadata.variableId
        }
      });
      if (point.metadata.isWritable) {
        this.writablePoints.set(pointPath, {
          deviceId,
          pointId,
          metadata: point.metadata
        });
      } else {
        this.writablePoints.delete(pointPath);
      }
      this.pointStateIndex.set(pointIndexKey, pointPath);
      this.pointStateDescriptors.set(pointPath, { deviceId, pointId });
      discoveredPointKeys.add(pointIndexKey);
      if (((_c = this.lastWriteAttempts.get(pointPath)) != null ? _c : 0) >= pointsRequestStartedAt) {
        continue;
      }
      await this.setCachedState(pointPath, {
        val: this.convertPointToStateValue(point),
        ack: true,
        q: this.getPointQuality(point)
      });
    }
    if (skippedPoints > 0) {
      this.logger.debug(`Skipped ${skippedPoints} invalid points on device ${deviceId}`);
    }
    await this.markMissingPoints(deviceId, discoveredPointKeys);
    this.logger.debug(
      `Poll points for device ${deviceId}: response ${pointsResponseDurationMs}ms, preparation ${Date.now() - pointsPreparationStartedAt}ms, ${normalizedPoints.length} point(s)`
    );
  }
  async loadKnownPointPaths(devicePath, deviceId) {
    var _a;
    if (this.devicesWithLoadedPaths.has(deviceId)) {
      return;
    }
    const objects = await this.getAdapterObjectsAsync();
    for (const [objectId, object] of Object.entries(objects)) {
      const stateId = objectId.startsWith(`${this.namespace}.`) ? objectId.slice(this.namespace.length + 1) : objectId;
      if (object.type !== "state" || !this.isRecord(object.native) || object.native.deviceId !== deviceId || typeof object.native.pointId !== "number" || !stateId.startsWith(`${devicePath}.points.`)) {
        continue;
      }
      const pointIndexKey = this.getPointIndexKey(deviceId, object.native.pointId);
      const knownPath = this.pointStateIndex.get(pointIndexKey);
      const isCurrent = stateId.endsWith(
        `.${this.getPointStateBaseName((_a = this.readString(object.native.title)) != null ? _a : "")}`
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
  async markMissingPoints(deviceId, receivedPointKeys) {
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
        `${newlyMissing} known point(s) are missing in the response of device ${deviceId}. Their objects are kept.`
      );
    }
  }
  async syncNotifications(devicePath, deviceId) {
    const notificationsRequestStartedAt = Date.now();
    const notifications = await this.apiRequest({
      path: `/api/v1/devices/${encodeURIComponent(deviceId)}/notifications`
    });
    const alarms = Array.isArray(notifications == null ? void 0 : notifications.alarms) ? notifications.alarms : [];
    const notificationsResponseDurationMs = Date.now() - notificationsRequestStartedAt;
    const notificationsPreparationStartedAt = Date.now();
    await this.upsertState(`${devicePath}.notifications.activeCount`, {
      name: "Active notifications",
      role: "value",
      type: "number",
      read: true,
      write: false
    });
    await this.upsertState(`${devicePath}.notifications.json`, {
      name: "Notifications JSON",
      role: "json",
      type: "string",
      read: true,
      write: false
    });
    await this.setCachedStateValue(`${devicePath}.notifications.activeCount`, alarms.length, true);
    await this.setCachedStateValue(`${devicePath}.notifications.json`, JSON.stringify(alarms), true);
    this.logger.debug(
      `Poll notifications for device ${deviceId}: response ${notificationsResponseDurationMs}ms, preparation ${Date.now() - notificationsPreparationStartedAt}ms, ${alarms.length} alarm(s)`
    );
  }
  async handleModeWrite(stateId, value) {
    var _a;
    const descriptor = this.deviceModes.get(stateId);
    if (!descriptor) {
      return;
    }
    const normalizedValue = String(value);
    const allowedValues = descriptor.kind === "aidMode" ? ["off", "on"] : ["normal", "away"];
    if (!allowedValues.includes(normalizedValue)) {
      throw new Error(
        `Invalid value "${normalizedValue}" for ${descriptor.kind}. Allowed: ${allowedValues.join(", ")}`
      );
    }
    const path = descriptor.kind === "aidMode" ? `/api/v1/devices/${encodeURIComponent(descriptor.deviceId)}/aidmode` : `/api/v1/devices/${encodeURIComponent(descriptor.deviceId)}/smartmode`;
    for (const key of [descriptor.kind, descriptor.kind.toLowerCase()]) {
      const body = { [key]: normalizedValue };
      this.logger.debug(`Writing mode ${stateId} via ${path} with payload: ${this.formatUnknownForLog(body)}`);
      try {
        const { response } = await this.sendWriteRequest(stateId, { method: "POST", path, body });
        this.logger.debug(`Write response for mode ${stateId}: ${this.formatUnknownForLog(response)}`);
      } catch (error) {
        if (key === descriptor.kind && error.statusCode === 400) {
          continue;
        }
        throw error;
      }
      try {
        await this.refreshSingleState(stateId);
      } catch (error) {
        await this.keepUnverifiedValue(stateId, normalizedValue, error);
        return;
      }
      if (((_a = this.stateValueCache.get(stateId)) == null ? void 0 : _a.val) === normalizedValue) {
        return;
      }
    }
    this.logger.warn(
      `${stateId} was written, but the heat pump still reports another value. Check if write access is enabled for the local REST API.`
    );
  }
  async handlePointWrite(stateId, value) {
    var _a;
    const descriptor = this.writablePoints.get(stateId);
    if (!descriptor) {
      return;
    }
    const payload = {
      type: "datavalue",
      isOk: true,
      variableId: descriptor.pointId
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
      `Writing point ${stateId} (${descriptor.pointId}) with payload: ${this.formatUnknownForLog(payload)}`
    );
    const { response: result, releaseWriteLock } = await this.sendWriteRequest(stateId, {
      method: "PATCH",
      path: `/api/v1/devices/${encodeURIComponent(descriptor.deviceId)}/points`,
      body: [payload]
    });
    this.logger.debug(
      `Write response for point ${stateId} (${descriptor.pointId}): ${this.formatUnknownForLog(result)}`
    );
    const resultValue = (_a = result == null ? void 0 : result[String(descriptor.pointId)]) != null ? _a : null;
    if (!this.isAcceptedPointWriteResult(resultValue, descriptor.pointId)) {
      releaseWriteLock();
      throw new Error(`API rejected point ${descriptor.pointId}: ${this.formatApiResultValue(resultValue)}`);
    }
    const updatedPoint = this.extractWritablePointFromWriteResult(resultValue, descriptor.pointId);
    if (updatedPoint) {
      await this.setCachedState(stateId, {
        val: this.convertPointToStateValue(updatedPoint),
        ack: true,
        q: this.getPointQuality(updatedPoint)
      });
      return;
    }
    let currentPoint;
    try {
      currentPoint = await this.refreshSingleState(stateId);
    } catch (error) {
      const writtenValue = this.convertPointToStateValue({
        title: "",
        description: "",
        metadata: descriptor.metadata,
        datavalue: payload
      });
      await this.keepUnverifiedValue(stateId, writtenValue, error);
      return;
    }
    if (currentPoint && (payload.integerValue !== void 0 ? currentPoint.datavalue.integerValue !== payload.integerValue : currentPoint.datavalue.stringValue !== payload.stringValue)) {
      this.logger.warn(
        `Point ${descriptor.pointId} was written, but the heat pump still reports another value. Check if write access is enabled for the local REST API.`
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
  async keepUnverifiedValue(stateId, value, error) {
    this.logger.warn(`${stateId} was written, but could not be read back: ${error.message}`);
    await this.setCachedState(stateId, { val: value, ack: true, q: NibeRestApi.QUALITY_NOT_CONNECTED });
  }
  /**
   * Keeps the last value of a state, but flags it as no longer updated.
   *
   * @param stateId State to flag, ignored if it does not exist.
   * @returns Whether the state was flagged now.
   */
  async flagOutdatedState(stateId) {
    var _a;
    const lastState = (_a = this.stateValueCache.get(stateId)) != null ? _a : await this.getStateAsync(stateId);
    if (!lastState || lastState.q === NibeRestApi.QUALITY_NOT_CONNECTED) {
      return false;
    }
    await this.setCachedState(stateId, { val: lastState.val, ack: true, q: NibeRestApi.QUALITY_NOT_CONNECTED });
    return true;
  }
  async refreshSingleState(stateId) {
    var _a;
    const pointDescriptor = (_a = this.writablePoints.get(stateId)) != null ? _a : this.pointStateDescriptors.get(stateId);
    const requestedAt = this.now();
    const isOutdated = () => {
      var _a2;
      return ((_a2 = this.lastWriteAttempts.get(stateId)) != null ? _a2 : 0) > requestedAt;
    };
    if (pointDescriptor) {
      const response = await this.apiRequest({
        path: `/api/v1/devices/${encodeURIComponent(pointDescriptor.deviceId)}/points/${pointDescriptor.pointId}`
      });
      const point = this.extractPointValue(response, pointDescriptor.pointId);
      if (!this.isValidPointValue(point)) {
        throw new Error(`Point ${pointDescriptor.pointId} has no metadata or datavalue`);
      }
      if (!isOutdated()) {
        await this.setCachedState(stateId, {
          val: this.convertPointToStateValue(point),
          ack: true,
          q: this.getPointQuality(point)
        });
      }
      return point;
    }
    const deviceDescriptor = this.deviceModes.get(stateId);
    if (deviceDescriptor) {
      const device = await this.apiRequest({
        path: `/api/v1/devices/${encodeURIComponent(deviceDescriptor.deviceId)}`
      });
      const value = deviceDescriptor.kind === "aidMode" ? device.aidMode : device.smartMode;
      if (!isOutdated()) {
        await this.setCachedStateValue(stateId, value, true);
      }
    }
    return void 0;
  }
  convertPointToStateValue(point) {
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
  isSensorNotConnected({ metadata, datavalue }) {
    return metadata.variableType === "integer" && datavalue.integerValue !== void 0 && datavalue.integerValue === NOT_CONNECTED_VALUES[metadata.variableSize] && (datavalue.integerValue < 0 || !metadata.isWritable);
  }
  getPointQuality(point) {
    if (this.isSensorNotConnected(point)) {
      return NibeRestApi.QUALITY_SENSOR_NOT_CONNECTED;
    }
    return point.datavalue.isOk ? 0 : 1;
  }
  /**
   * Times and dates are reported as numbers: seconds since midnight and days since 2010-01-01.
   *
   * @param value Raw value of the heat pump.
   * @param variableType Type reported by the heat pump.
   * @returns Text like "01:30" or "2026-12-02", empty for other types and invalid values.
   */
  formatTimeOrDate(value, variableType) {
    if (value === void 0 || value < 0) {
      return "";
    }
    if (variableType === "time" && value <= SECONDS_PER_DAY) {
      const parts = [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60];
      return (parts[2] ? parts : parts.slice(0, 2)).map((part) => String(part).padStart(2, "0")).join(":");
    }
    if (variableType === "date" && value <= 65535) {
      return new Date(DATE_OFFSET_MS + value * SECONDS_PER_DAY * 1e3).toISOString().slice(0, 10);
    }
    return "";
  }
  parseTimeOrDate(value, variableType) {
    var _a;
    const text = typeof value === "string" ? value.trim() : "";
    if (variableType === "time") {
      const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(text);
      if (!match) {
        throw new Error(`Invalid time: ${JSON.stringify(value)}. Expected e.g. "01:30"`);
      }
      return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number((_a = match[3]) != null ? _a : 0);
    }
    const days = (Date.parse(`${text}T00:00:00Z`) - DATE_OFFSET_MS) / (SECONDS_PER_DAY * 1e3);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || this.formatTimeOrDate(days, "date") !== text) {
      throw new Error(`Invalid date: ${JSON.stringify(value)}. Expected e.g. "2027-01-31"`);
    }
    return days;
  }
  determineIoBrokerType(metadata) {
    if (metadata.variableType === "binary") {
      return "boolean";
    }
    if (this.isStringLikeType(metadata.variableType)) {
      return "string";
    }
    return "number";
  }
  determinePointRole(metadata) {
    if (metadata.variableType === "binary") {
      return metadata.isWritable ? "switch" : "indicator";
    }
    if (metadata.variableType === "string" || metadata.variableType === "date" || metadata.variableType === "time") {
      return "text";
    }
    const role = metadata.isWritable ? "level" : "value";
    return metadata.shortUnit === "\xB0C" || metadata.unit === "\xB0C" ? `${role}.temperature` : role;
  }
  scalePointReadValue(integerValue, metadata) {
    const divisor = metadata.divisor || 1;
    return integerValue / divisor;
  }
  parseBinaryWriteValue(value) {
    const normalizedValue = typeof value === "string" ? value.trim().toLowerCase() : value;
    if (normalizedValue === true || normalizedValue === 1 || normalizedValue === "true" || normalizedValue === "1") {
      return 1;
    }
    if (normalizedValue === false || normalizedValue === 0 || normalizedValue === "false" || normalizedValue === "0") {
      return 0;
    }
    throw new Error(`Invalid switch value: ${JSON.stringify(value)}. Allowed: true, false, 1, 0`);
  }
  scalePointWriteValue(value, metadata) {
    if (typeof value === "boolean" && metadata.minValue === 0 && metadata.maxValue === 1) {
      return value ? 1 : 0;
    }
    const numericValue = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(numericValue)) {
      throw new Error(`Invalid numeric value: ${JSON.stringify(value)}`);
    }
    const divisor = metadata.divisor || 1;
    const rawValue = Math.round(numericValue * divisor);
    const { minValue, maxValue } = metadata;
    const hasLimits = !(minValue === 0 && maxValue === 0) && minValue <= maxValue;
    if (hasLimits && (rawValue < minValue || rawValue > maxValue)) {
      throw new Error(
        `Value ${numericValue} is out of range (${minValue / divisor} to ${maxValue / divisor}). Nothing was written.`
      );
    }
    return rawValue;
  }
  isStringLikeType(variableType) {
    return variableType === "string" || variableType === "time" || variableType === "date" || variableType === "unknown";
  }
  ensureWriteLockElapsed(stateId) {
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
    const remainingSeconds = Math.ceil((lockIntervalMs - elapsedMs) / 1e3);
    throw new Error(`Write lock active for ${stateId}. Try again in ${remainingSeconds}s`);
  }
  getWriteLockIntervalMs() {
    const configuredSeconds = parseFloat(String(this.config.writeLockInterval));
    return (Number.isFinite(configuredSeconds) ? Math.max(configuredSeconds, 0) : 120) * 1e3;
  }
  getCredentials(discoveryConfig) {
    if (discoveryConfig == null ? void 0 : discoveryConfig.baseUrl) {
      return discoveryConfig;
    }
    const { basicAuth, username, password } = this.config;
    return { basicAuth, username, password };
  }
  getAuthorizationHeaderValue(discoveryConfig) {
    const { basicAuth, username, password } = this.getCredentials(discoveryConfig);
    if (basicAuth == null ? void 0 : basicAuth.trim()) {
      return `Basic ${basicAuth.trim()}`;
    }
    if (!(username == null ? void 0 : username.trim()) && !(password == null ? void 0 : password.trim())) {
      return void 0;
    }
    const token = import_node_buffer.Buffer.from(`${username != null ? username : ""}:${password != null ? password : ""}`).toString("base64");
    return `Basic ${token}`;
  }
  getAuthorizationMode(discoveryConfig) {
    const { basicAuth, username, password } = this.getCredentials(discoveryConfig);
    if (basicAuth == null ? void 0 : basicAuth.trim()) {
      return "basicHash";
    }
    if ((username == null ? void 0 : username.trim()) || (password == null ? void 0 : password.trim())) {
      return "usernamePassword";
    }
    return "none";
  }
  formatApiErrorMessage(options, requestPath, statusCode, rawData, discoveryConfig) {
    var _a, _b, _c, _d;
    let details = statusCode != null ? `HTTP ${statusCode}` : "request failed";
    try {
      const parsed = rawData ? JSON.parse(rawData) : void 0;
      if (parsed == null ? void 0 : parsed.error) {
        details = this.formatUnknownForLog(parsed.error);
      }
    } catch {
      if (rawData) {
        details = rawData;
      }
    }
    const compactDetails = details.slice(0, 300).replace(/\s+/g, " ").trim();
    const isRefusedWrite = statusCode === 403 && ((_a = options.method) != null ? _a : "GET") !== "GET";
    const hint = isRefusedWrite ? ". HTTP 403: The heat pump refused the write access. The local REST API is probably set to read-only, check menu 7.5.15." : "";
    const isPinned = !!this.normalizeFingerprint((_b = discoveryConfig == null ? void 0 : discoveryConfig.certFingerprint) != null ? _b : this.config.certFingerprint);
    const isUnverified = !isPinned && ((_c = discoveryConfig == null ? void 0 : discoveryConfig.ignoreTlsErrors) != null ? _c : this.config.ignoreTlsErrors);
    const tlsMode = `certificate=${isPinned ? "fingerprint checked" : isUnverified ? "not verified" : "strict"}`;
    return `${(_d = options.method) != null ? _d : "GET"} ${requestPath.pathname}${requestPath.search} at ${requestPath.origin} failed: ${compactDetails} (auth=${this.getAuthorizationMode(discoveryConfig)}, ${tlsMode})${hint}`;
  }
  createHttpsAgent(discoveryConfig) {
    var _a, _b;
    const ignoreTlsErrors = (_a = discoveryConfig == null ? void 0 : discoveryConfig.ignoreTlsErrors) != null ? _a : this.config.ignoreTlsErrors;
    const expectedFingerprint = this.normalizeFingerprint(
      (_b = discoveryConfig == null ? void 0 : discoveryConfig.certFingerprint) != null ? _b : this.config.certFingerprint
    );
    const agent = new https.Agent({ rejectUnauthorized: !ignoreTlsErrors });
    if (!ignoreTlsErrors && !expectedFingerprint) {
      return agent;
    }
    const createConnection = (connectionOptions, callback) => {
      const onError = (error) => callback(error);
      const socket = tls.connect({
        ...connectionOptions,
        // A matching pinned certificate is sufficient, it does not have to be signed by a known CA.
        rejectUnauthorized: !ignoreTlsErrors && !expectedFingerprint
      });
      socket.setTimeout(
        NibeRestApi.API_REQUEST_TIMEOUT_MS,
        () => socket.destroy(new Error(`Connection timeout after ${NibeRestApi.API_REQUEST_TIMEOUT_MS}ms`))
      );
      socket.once("error", onError);
      socket.once("secureConnect", () => {
        var _a2;
        const fingerprint = (_a2 = socket.getPeerCertificate().fingerprint256) != null ? _a2 : "";
        if (expectedFingerprint && this.normalizeFingerprint(fingerprint) !== expectedFingerprint) {
          socket.destroy(
            new Error(
              `Certificate fingerprint does not match. Received SHA-256 fingerprint: ${fingerprint}`
            )
          );
          return;
        }
        if (!expectedFingerprint && !this.tlsHintLogged) {
          this.tlsHintLogged = true;
          this.logger.info(
            `The TLS certificate is not verified. To pin it, enter this SHA-256 fingerprint in the adapter settings: ${fingerprint}`
          );
        }
        socket.setTimeout(0);
        socket.removeListener("error", onError);
        callback(null, socket);
      });
      return void 0;
    };
    agent.createConnection = createConnection;
    return agent;
  }
  normalizeFingerprint(fingerprint) {
    const trimmedFingerprint = (fingerprint != null ? fingerprint : "").trim();
    if (!trimmedFingerprint) {
      return "";
    }
    const normalizedFingerprint = trimmedFingerprint.replace(/^.*=/, "").replace(/[\s:]/g, "").toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(normalizedFingerprint)) {
      throw new Error(
        "Invalid certificate fingerprint in the settings. Expected SHA-256 (64 hexadecimal digits)."
      );
    }
    return normalizedFingerprint;
  }
  async apiRequest(options, discoveryConfig) {
    const request = this.requestQueue.then(() => {
      if (this.stopping) {
        throw new Error("The adapter is stopping");
      }
      return this.sendApiRequest(options, discoveryConfig);
    });
    this.requestQueue = request.catch(() => void 0);
    const response = await request;
    if (this.stopping && !options.method) {
      throw new Error("The adapter is stopping");
    }
    return response;
  }
  async sendApiRequest(options, discoveryConfig) {
    var _a;
    const resolvedBaseUrl = ((_a = discoveryConfig == null ? void 0 : discoveryConfig.baseUrl) == null ? void 0 : _a.trim()) || this.config.baseUrl;
    const baseUrl = new URL(resolvedBaseUrl);
    if (baseUrl.protocol !== "https:") {
      throw new Error("Only https:// is supported, credentials must not be sent unencrypted");
    }
    const authorization = this.getAuthorizationHeaderValue(discoveryConfig);
    if (!authorization) {
      throw new Error("Missing authentication. Configure username/password or a Basic auth hash.");
    }
    const requestPath = new URL(options.path, `${baseUrl.origin}/`);
    const body = options.body == null ? void 0 : JSON.stringify(options.body);
    const headers = {
      Accept: "application/json",
      Authorization: authorization
    };
    if (body) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = import_node_buffer.Buffer.byteLength(body).toString();
    }
    const agent = this.createHttpsAgent(discoveryConfig);
    return await new Promise((resolve, reject) => {
      var _a2;
      const fail = (details, statusCode) => reject(
        new ApiRequestError(
          this.formatApiErrorMessage(options, requestPath, statusCode, details, discoveryConfig),
          statusCode
        )
      );
      const request = https.request(
        {
          protocol: requestPath.protocol,
          hostname: requestPath.hostname,
          port: requestPath.port,
          path: `${requestPath.pathname}${requestPath.search}`,
          method: (_a2 = options.method) != null ? _a2 : "GET",
          headers,
          agent
        },
        (response) => {
          let rawData = "";
          response.setEncoding("utf8");
          response.on("error", (error) => fail(error.message));
          response.on("data", (chunk) => {
            rawData += chunk;
            if (rawData.length > NibeRestApi.MAX_RESPONSE_BYTES) {
              response.destroy(new Error("Response is too large"));
            }
          });
          response.on("end", () => {
            var _a3;
            const statusCode = (_a3 = response.statusCode) != null ? _a3 : 500;
            if (statusCode < 200 || statusCode >= 300) {
              fail(rawData, statusCode);
              return;
            }
            if (!rawData) {
              resolve(void 0);
              return;
            }
            try {
              resolve(JSON.parse(rawData));
            } catch {
              resolve(rawData);
            }
          });
        }
      );
      request.on("error", (error) => fail(error instanceof Error ? error.message : String(error)));
      const totalTimeout = this.setTimeout(
        () => request.destroy(new Error("The response took too long")),
        NibeRestApi.API_TOTAL_TIMEOUT_MS
      );
      const abort = () => void request.destroy(new Error("The adapter is stopping"));
      this.abortActiveRequest = abort;
      request.on("close", () => {
        if (this.abortActiveRequest === abort) {
          this.abortActiveRequest = void 0;
        }
        this.clearTimeout(totalTimeout);
      });
      request.setTimeout(NibeRestApi.API_REQUEST_TIMEOUT_MS, () => {
        request.destroy(
          new Error(
            `Request timeout after ${NibeRestApi.API_REQUEST_TIMEOUT_MS}ms for ${requestPath.pathname}${requestPath.search}`
          )
        );
      });
      if (body) {
        request.write(body);
      }
      request.end();
    });
  }
  extractPointValue(response, pointId) {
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
  isValidPointValue(point) {
    return !!(point == null ? void 0 : point.metadata) && !!point.datavalue;
  }
  normalizePointValue(rawPoint, pointId) {
    var _a, _b, _c, _d;
    const candidates = this.collectPointCandidates(rawPoint, pointId);
    for (const candidate of candidates) {
      const metadata = this.extractMetadata(candidate);
      const datavalue = this.extractDataValue(candidate);
      if (!metadata || !datavalue) {
        continue;
      }
      return {
        // NIBE uses soft hyphens in long words. They are invisible, but searching for the word would fail.
        title: (_b = (_a = this.readString(candidate.title)) == null ? void 0 : _a.replace(INVISIBLE_WORD_JOINERS, "")) != null ? _b : `Point ${pointId}`,
        description: (_d = (_c = this.readString(candidate.description)) == null ? void 0 : _c.replace(INVISIBLE_WORD_JOINERS, "")) != null ? _d : "",
        metadata: this.correctMetadata(pointId, metadata),
        datavalue
      };
    }
    return void 0;
  }
  correctMetadata(pointId, metadata) {
    const correction = METADATA_CORRECTIONS[pointId];
    const isWrong = correction && Object.entries(correction.wrong).every(([key, value]) => metadata[key] === value);
    return isWrong ? { ...metadata, ...correction.correct } : metadata;
  }
  collectPointCandidates(rawPoint, pointId) {
    if (!this.isRecord(rawPoint)) {
      return [];
    }
    const candidates = [rawPoint];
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
  extractMetadata(candidate) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n, _o;
    const metadataCandidate = this.isRecord(candidate.metadata) ? candidate.metadata : candidate;
    if (!this.readString(metadataCandidate.variableType)) {
      return void 0;
    }
    return {
      type: "metadata",
      variableId: (_a = this.readNumber(metadataCandidate.variableId)) != null ? _a : 0,
      variableType: (_b = this.readString(metadataCandidate.variableType)) != null ? _b : "unknown",
      variableSize: (_c = this.readString(metadataCandidate.variableSize)) != null ? _c : "",
      unit: (_d = this.readString(metadataCandidate.unit)) != null ? _d : "",
      modbusRegisterType: (_e = this.readString(metadataCandidate.modbusRegisterType)) != null ? _e : "",
      shortUnit: (_f = this.readString(metadataCandidate.shortUnit)) != null ? _f : "",
      isWritable: (_g = this.readBoolean(metadataCandidate.isWritable)) != null ? _g : false,
      divisor: (_h = this.readNumber(metadataCandidate.divisor)) != null ? _h : 1,
      decimal: (_i = this.readNumber(metadataCandidate.decimal)) != null ? _i : 0,
      modbusRegisterID: (_j = this.readNumber(metadataCandidate.modbusRegisterID)) != null ? _j : 0,
      minValue: (_k = this.readNumber(metadataCandidate.minValue)) != null ? _k : 0,
      maxValue: (_l = this.readNumber(metadataCandidate.maxValue)) != null ? _l : 0,
      intDefaultValue: (_m = this.readNumber(metadataCandidate.intDefaultValue)) != null ? _m : 0,
      change: (_n = this.readNumber(metadataCandidate.change)) != null ? _n : 0,
      stringDefaultValue: (_o = this.readString(metadataCandidate.stringDefaultValue)) != null ? _o : ""
    };
  }
  extractDataValue(candidate) {
    var _a, _b;
    const explicitDataValue = this.isRecord(candidate.datavalue) ? candidate.datavalue : this.isRecord(candidate.dataValue) ? candidate.dataValue : this.isRecord(candidate.value) ? candidate.value : void 0;
    const dataValueCandidate = explicitDataValue || (typeof candidate.integerValue === "number" || typeof candidate.stringValue === "string" ? candidate : void 0);
    if (!dataValueCandidate) {
      return void 0;
    }
    const integerValue = this.readNumber(dataValueCandidate.integerValue);
    const stringValue = this.readString(dataValueCandidate.stringValue);
    if (integerValue === void 0 && stringValue === void 0) {
      return void 0;
    }
    return {
      type: "datavalue",
      isOk: (_a = this.readBoolean(dataValueCandidate.isOk)) != null ? _a : false,
      variableId: (_b = this.readNumber(dataValueCandidate.variableId)) != null ? _b : 0,
      integerValue,
      stringValue
    };
  }
  logUnknownPointShapeOnce(deviceId, pointId, rawPoint) {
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
      `Skipping point ${pointId} on device ${deviceId} because metadata or datavalue is missing. Raw sample: ${serialized.slice(0, 300)}`
    );
  }
  isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  readString(value) {
    return typeof value === "string" ? value : void 0;
  }
  readNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : void 0;
  }
  readBoolean(value) {
    return typeof value === "boolean" ? value : void 0;
  }
  getPointStateBaseName(title) {
    const sanitizedTitle = this.normalizeTitleForStateId(title).replace(/\s+/g, "_").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
    return sanitizedTitle || "point";
  }
  normalizeTitleForStateId(title) {
    return title.normalize("NFKD").replace(INVISIBLE_WORD_JOINERS, "").replace(COMBINING_MARKS, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  }
  buildPointDescription(point, pointId) {
    var _a;
    const lines = [point.description.trim(), `Point ID: ${pointId}`];
    const { modbusRegisterID, modbusRegisterType } = point.metadata;
    const registerType = (_a = /INPUT|HOLDING/.exec(modbusRegisterType)) == null ? void 0 : _a[0].toLowerCase();
    if (registerType && modbusRegisterID >= 0) {
      lines.push(`Modbus register: ${modbusRegisterID} (${registerType})`);
    }
    return lines.filter(Boolean).join("\n");
  }
  getCustomPointPollSchedules() {
    var _a;
    const intervalProfiles = new Map(
      ((_a = this.config.customPollIntervals) != null ? _a : []).filter((entry) => {
        var _a2;
        return ((_a2 = entry.id) == null ? void 0 : _a2.trim()) && Number(entry.intervalSeconds) >= 5;
      }).map((entry) => {
        var _a2, _b;
        return [(_b = (_a2 = entry.id) == null ? void 0 : _a2.trim()) != null ? _b : "", Number(entry.intervalSeconds) * 1e3];
      })
    );
    return this.getConfiguredCustomPointPollEntries().map((entry) => {
      var _a2, _b, _c;
      return {
        enabled: entry.enabled !== false,
        deviceId: ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) || void 0,
        pointId: Number(entry.pointId),
        intervalMs: (_c = intervalProfiles.get(((_b = entry.intervalProfileId) == null ? void 0 : _b.trim()) || "")) != null ? _c : 0
      };
    }).filter(
      (entry) => entry.enabled && Number.isFinite(entry.pointId) && entry.pointId > 0 && entry.intervalMs > 0
    );
  }
  getConfiguredCustomPointPollEntries() {
    var _a, _b, _c, _d, _e, _f;
    const configuredEntries = /* @__PURE__ */ new Map();
    for (const entry of (_a = this.config.discoveredPointCatalog) != null ? _a : []) {
      const deviceId = (_b = entry.deviceId) == null ? void 0 : _b.trim();
      const pointId = Number(entry.pointId);
      const intervalProfileId = (_c = entry.intervalProfileId) == null ? void 0 : _c.trim();
      if (!deviceId || !Number.isFinite(pointId) || pointId <= 0 || !intervalProfileId) {
        continue;
      }
      configuredEntries.set(`${deviceId}:${pointId}`, {
        enabled: entry.enabled !== false,
        deviceId,
        pointId,
        intervalProfileId
      });
    }
    for (const entry of (_d = this.config.customPointPolls) != null ? _d : []) {
      const deviceId = (_e = entry.deviceId) == null ? void 0 : _e.trim();
      const pointId = Number(entry.pointId);
      const intervalProfileId = (_f = entry.intervalProfileId) == null ? void 0 : _f.trim();
      const key = `${deviceId != null ? deviceId : "*"}:${pointId}`;
      if (!Number.isFinite(pointId) || pointId <= 0 || !intervalProfileId) {
        continue;
      }
      configuredEntries.set(key, {
        enabled: entry.enabled !== false,
        deviceId,
        pointId,
        intervalProfileId
      });
    }
    return [...configuredEntries.values()];
  }
  isDiscoveredPointEnabled(deviceId, pointId, config = this.config) {
    var _a;
    const configuredPoints = ((_a = config.discoveredPointCatalog) != null ? _a : []).filter(
      (entry) => {
        var _a2;
        return ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) && Number.isFinite(entry.pointId);
      }
    );
    if (!configuredPoints.length) {
      return true;
    }
    const configuredPoint = configuredPoints.find(
      (entry) => {
        var _a2;
        return ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) === deviceId && Number(entry.pointId) === pointId;
      }
    );
    return (configuredPoint == null ? void 0 : configuredPoint.enabled) !== false && !!configuredPoint;
  }
  async cleanupDisabledConfiguredPoints(config = this.config) {
    var _a, _b;
    const configuredPoints = ((_a = config.discoveredPointCatalog) != null ? _a : []).filter(
      (entry) => {
        var _a2;
        return ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) && Number.isFinite(entry.pointId);
      }
    );
    if (!configuredPoints.length) {
      return;
    }
    const enabledPointKeys = new Set(
      configuredPoints.filter((entry) => entry.enabled !== false).map((entry) => {
        var _a2;
        return `${(_a2 = entry.deviceId) == null ? void 0 : _a2.trim()}:${Number(entry.pointId)}`;
      })
    );
    const objects = await this.getAdapterObjectsAsync();
    let removedCount = 0;
    for (const [objectId, object] of Object.entries(objects)) {
      if (object.type !== "state" || !this.isRecord(object.native)) {
        continue;
      }
      const pointId = Number(object.native.pointId);
      const deviceId = (_b = this.readString(object.native.deviceId)) == null ? void 0 : _b.trim();
      if (!deviceId || !Number.isFinite(pointId)) {
        continue;
      }
      const pointKey = `${deviceId}:${pointId}`;
      if (enabledPointKeys.has(pointKey)) {
        continue;
      }
      const stateId = objectId.startsWith(`${this.namespace}.`) ? objectId.slice(this.namespace.length + 1) : objectId;
      this.pointStateIndex.delete(pointKey);
      this.pointStateDescriptors.delete(stateId);
      this.writablePoints.delete(stateId);
      this.stateValueCache.delete(stateId);
      this.objectDefinitionCache.delete(stateId);
      await this.delStateAsync(stateId).catch(() => void 0);
      await this.delObjectAsync(stateId).catch(() => void 0);
      removedCount++;
    }
    if (removedCount > 0) {
      this.logger.debug(`Removed ${removedCount} non-selected point state(s) from objects/states`);
    }
  }
  getConfiguredDeviceDisplayName(deviceId, config = this.config) {
    var _a, _b, _c;
    return (_c = (_b = (_a = config.deviceDisplayNames) == null ? void 0 : _a.find((entry) => {
      var _a2;
      return ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) === deviceId;
    })) == null ? void 0 : _b.displayName) == null ? void 0 : _c.trim();
  }
  getCatalogDeviceDisplayName(deviceId, config = this.config) {
    var _a, _b, _c;
    return (_c = (_b = (_a = config.discoveredPointCatalog) == null ? void 0 : _a.find((entry) => {
      var _a2;
      return ((_a2 = entry.deviceId) == null ? void 0 : _a2.trim()) === deviceId;
    })) == null ? void 0 : _b.deviceName) == null ? void 0 : _c.trim();
  }
  getDeviceDisplayName(deviceId, config = this.config, fallback) {
    return this.getConfiguredDeviceDisplayName(deviceId, config) || this.getCatalogDeviceDisplayName(deviceId, config) || fallback || deviceId;
  }
  getDevicePath(deviceId, config = this.config, fallbackDisplayName) {
    var _a, _b;
    const folderBaseName = this.getDeviceDisplayName(deviceId, config, fallbackDisplayName);
    const folderSegment = this.sanitizeSegment(folderBaseName);
    const idSegment = this.sanitizeSegment(deviceId);
    const knownDeviceIds = [...(_a = config.discoveredPointCatalog) != null ? _a : [], ...(_b = config.deviceDisplayNames) != null ? _b : []].map(
      (entry) => {
        var _a2;
        return (_a2 = entry.deviceId) == null ? void 0 : _a2.trim();
      }
    );
    const isAmbiguous = [...new Set(knownDeviceIds)].some(
      (otherId) => otherId && otherId !== deviceId && this.sanitizeSegment(this.getDeviceDisplayName(otherId, config)) === folderSegment
    );
    if (!folderSegment) {
      return `devices.${idSegment}`;
    }
    return `devices.${folderSegment}${isAmbiguous ? `_${idSegment}` : ""}`;
  }
  clearCachesForPrefix(prefix) {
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
  async removeAdapterObjectsByPrefix(relativePrefix) {
    const fullPrefix = `${this.namespace}.${relativePrefix}`;
    const objects = await this.getAdapterObjectsAsync();
    const matchingObjectIds = Object.keys(objects).filter((objectId) => objectId === fullPrefix || objectId.startsWith(`${fullPrefix}.`)).sort((left, right) => right.length - left.length);
    if (!matchingObjectIds.length) {
      return 0;
    }
    let removedCount = 0;
    for (const objectId of matchingObjectIds) {
      const relativeId = objectId.startsWith(`${this.namespace}.`) ? objectId.slice(this.namespace.length + 1) : objectId;
      await this.delStateAsync(relativeId).catch(() => void 0);
      await this.delObjectAsync(relativeId).catch(() => void 0);
      removedCount++;
    }
    this.clearCachesForPrefix(relativePrefix);
    return removedCount;
  }
  async cleanupStaleDeviceFolders(config = this.config) {
    var _a, _b;
    const objects = await this.getAdapterObjectsAsync();
    let removedCount = 0;
    for (const [objectId, object] of Object.entries(objects)) {
      if (object.type !== "channel" || !this.isRecord(object.native) || object.native.isDeviceRoot !== true) {
        continue;
      }
      const deviceId = (_a = this.readString(object.native.deviceId)) == null ? void 0 : _a.trim();
      if (!deviceId) {
        continue;
      }
      const expectedFullId = `${this.namespace}.${this.getDevicePath(deviceId, config)}`;
      if (objectId === expectedFullId) {
        continue;
      }
      const relativePrefix = objectId.startsWith(`${this.namespace}.`) ? objectId.slice(this.namespace.length + 1) : objectId;
      removedCount += await this.removeAdapterObjectsByPrefix(relativePrefix);
    }
    const configuredAliases = new Set(
      ((_b = config.deviceDisplayNames) != null ? _b : []).map((entry) => {
        var _a2;
        return (_a2 = entry.deviceId) == null ? void 0 : _a2.trim();
      }).filter((entry) => !!entry)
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
  logLoadedCustomPollSchedules() {
    const schedules = this.getCustomPointPollSchedules();
    if (!schedules.length) {
      this.logger.debug("Loaded 0 custom poll schedules");
      return;
    }
    const serializedSchedules = schedules.map(
      (schedule) => {
        var _a;
        return `${(_a = schedule.deviceId) != null ? _a : "all devices"}:${schedule.pointId} -> ${Math.round(schedule.intervalMs / 1e3)}s`;
      }
    ).join(", ");
    this.logger.debug(`Loaded ${schedules.length} custom poll schedule(s): ${serializedSchedules}`);
  }
  resolveCustomPollStateIds(schedule) {
    if (schedule.deviceId) {
      const stateId = this.pointStateIndex.get(this.getPointIndexKey(schedule.deviceId, schedule.pointId));
      return stateId ? [stateId] : [];
    }
    const matches = [];
    for (const [pointIndexKey, stateId] of this.pointStateIndex.entries()) {
      if (pointIndexKey.endsWith(`:${schedule.pointId}`)) {
        matches.push(stateId);
      }
    }
    return matches;
  }
  getPointIndexKey(deviceId, pointId) {
    return `${deviceId}:${pointId}`;
  }
  sendMessageResponse(obj, response) {
    if (!obj.from || !obj.command || !obj.callback) {
      return;
    }
    this.sendTo(obj.from, obj.command, response, obj.callback);
  }
  sanitizeSegment(value) {
    return value.replace(this.FORBIDDEN_CHARS, "_").replace(/^\.+|\.+$|\.{2,}/g, "_");
  }
  normalizePointUnit(unit) {
    const normalizedUnit = String(unit || "").trim();
    if (!normalizedUnit) {
      return "";
    }
    if (normalizedUnit === "\xB0") {
      return "\xB0C";
    }
    return normalizedUnit;
  }
  formatApiResultValue(value) {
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
  formatUnknownForLog(value) {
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
  isAcceptedPointWriteResult(value, pointId) {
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
  extractWritablePointFromWriteResult(value, pointId) {
    if (!this.isRecord(value)) {
      return void 0;
    }
    const point = this.normalizePointValue(value, pointId);
    return this.isValidPointValue(point) ? point : void 0;
  }
  async upsertState(id, common) {
    var _a, _b, _c, _d, _e, _f;
    const stateDefinition = {
      type: "state",
      common: {
        name: (_a = common.name) != null ? _a : id,
        type: (_b = common.type) != null ? _b : "string",
        role: (_c = common.role) != null ? _c : "state",
        read: (_d = common.read) != null ? _d : true,
        write: (_e = common.write) != null ? _e : false,
        unit: common.unit,
        desc: common.desc,
        min: common.min,
        max: common.max,
        states: common.states
      },
      native: (_f = common.native) != null ? _f : {}
    };
    await this.upsertObjectIfNeeded(id, stateDefinition);
  }
  async upsertObjectIfNeeded(id, definition) {
    const definitionSignature = JSON.stringify(definition);
    if (this.objectDefinitionCache.get(id) === definitionSignature) {
      return;
    }
    await this.extendObjectAsync(id, definition, { preserve: { common: ["name"] } });
    this.objectDefinitionCache.set(id, definitionSignature);
  }
  async setCachedStateValue(id, val, ack) {
    await this.setCachedState(id, { val, ack });
  }
  getStateUpdateMode() {
    return this.config.stateUpdateMode === "always" ? "always" : "onValueChange";
  }
  async setCachedState(id, state) {
    var _a, _b;
    const normalizedState = {
      val: (_a = state.val) != null ? _a : null,
      ack: (_b = state.ack) != null ? _b : false,
      q: state.q
    };
    const cachedState = this.stateValueCache.get(id);
    if (this.getStateUpdateMode() === "onValueChange" && cachedState && this.areStateSnapshotsEqual(cachedState, normalizedState)) {
      return;
    }
    await this.setState(id, state);
    this.stateValueCache.set(id, normalizedState);
  }
  areStateSnapshotsEqual(left, right) {
    return left.val === right.val && left.ack === right.ack && left.q === right.q;
  }
}
if (require.main !== module) {
  module.exports = Object.assign(
    (options) => new NibeRestApi(options),
    { NibeRestApi }
  );
} else {
  (() => new NibeRestApi())();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  NibeRestApi
});
//# sourceMappingURL=main.js.map
