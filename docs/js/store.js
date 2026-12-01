/** localStorage-backed device state. Tokens are never stored here. */

import { uuid } from "./util.js";

const P = "betterla.v1.";
const KEYS = {
  device: P + "device",
  events: P + "events",
  outbox: P + "outbox",
  remote: P + "remote-events",
  acks: P + "acks",
  ui: P + "ui",
  resolutions: P + "resolutions",
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn("本地存储写入失败", err);
    return false;
  }
}

export function getDeviceId() {
  let device = read(KEYS.device, null);
  if (!device?.device_id) {
    device = { device_id: uuid(), created_at: new Date().toISOString() };
    write(KEYS.device, device);
  }
  return device.device_id;
}

export function getDeviceInfo() {
  getDeviceId();
  return read(KEYS.device, null);
}

export function getEvents() {
  const arr = read(KEYS.events, []);
  return Array.isArray(arr) ? arr : [];
}

export function getRemoteEvents() {
  const arr = read(KEYS.remote, []);
  return Array.isArray(arr) ? arr : [];
}

export function appendEvent(event) {
  const events = getEvents();
  if (!events.some((e) => e.event_id === event.event_id)) {
    events.push(event);
    write(KEYS.events, events);
  }
  const outbox = getOutbox();
  if (!outbox.includes(event.event_id)) {
    outbox.push(event.event_id);
    write(KEYS.outbox, outbox);
  }
  return event;
}

export function getOutbox() {
  const arr = read(KEYS.outbox, []);
  return Array.isArray(arr) ? arr : [];
}

export function setOutbox(ids) {
  write(KEYS.outbox, [...new Set(ids)]);
}

export function removeFromOutbox(eventIds) {
  const set = new Set(eventIds);
  write(
    KEYS.outbox,
    getOutbox().filter((id) => !set.has(id))
  );
}

export function saveRemoteEvents(events) {
  write(KEYS.remote, events);
}

export function getAcks() {
  const arr = read(KEYS.acks, []);
  return Array.isArray(arr) ? arr : [];
}

export function addAcks(records) {
  const map = new Map(getAcks().map((a) => [`${a.collection_id}:${a.event_id}:${a.revision}`, a]));
  for (const rec of records) {
    map.set(`${rec.collection_id}:${rec.event_id}:${rec.revision}`, rec);
  }
  write(KEYS.acks, [...map.values()]);
}

export function getUI() {
  return read(KEYS.ui, { theme: "system", book: "Strang", openChapters: [], lastUnit: null });
}

export function setUI(patch) {
  const ui = { ...getUI(), ...patch };
  write(KEYS.ui, ui);
  return ui;
}

export function getResolutions() {
  return read(KEYS.resolutions, {});
}

export function setResolution(taskId, resolution) {
  const all = getResolutions();
  all[taskId] = resolution;
  write(KEYS.resolutions, all);
}

export function clearLocalEvents() {
  write(KEYS.events, []);
  write(KEYS.outbox, []);
}

export function storageKeys() {
  return Object.values(KEYS);
}

export function containsTokenLike() {
  for (const key of storageKeys()) {
    const value = localStorage.getItem(key) || "";
    if (/gh[pousr]_[A-Za-z0-9]{20,}/.test(value) || /github_pat_[A-Za-z0-9_]{20,}/.test(value)) {
      return key;
    }
  }
  return null;
}
