"use strict";

// Minimal replacement for @iobroker/adapter-core, so the unit tests run without an installed js-controller.
const Module = require("node:module");
const { EventEmitter } = require("node:events");

class Adapter extends EventEmitter {
    constructor(options) {
        super();
        this.name = options.name;
        this.namespace = `${options.name}.0`;
        this.FORBIDDEN_CHARS = /[^._\-/ :!#$%&()+=@^{}|~\p{Ll}\p{Lu}\p{Nd}]+/gu;
        this.config = {};
        this.states = new Map();
        this.deletedObjects = [];
        this.logs = [];
        this.log = {};
        for (const level of ["debug", "info", "warn", "error"]) {
            this.log[level] = message => this.logs.push(`${level}: ${message}`);
        }
    }
    setTimeout(callback, ms) {
        return setTimeout(callback, ms).unref();
    }
    clearTimeout(timer) {
        clearTimeout(timer);
    }
    async setState(id, state) {
        this.states.set(id, { ...state });
    }
    async getStateAsync(id) {
        return this.states.get(id) ?? null;
    }
    async extendObjectAsync() {}
    async setObjectNotExistsAsync() {}
    async getAdapterObjectsAsync() {
        return {};
    }
    async delStateAsync() {}
    async delObjectAsync(id) {
        this.deletedObjects.push(id);
    }
    subscribeStates() {}
    sendTo() {}
}

const originalLoad = Module._load;
Module._load = function (request, ...args) {
    return request === "@iobroker/adapter-core" ? { Adapter } : originalLoad.call(this, request, ...args);
};
