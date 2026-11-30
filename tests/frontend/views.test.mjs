import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
);
const result = await build({
  entryPoints: ['tests/frontend/view-harness.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  plugins: [
    {
      name: 'snapshot-stores',
      setup(build) {
        build.onResolve({ filter: /^zustand$/ }, () => ({
          path: fileURLToPath(new URL('./snapshot-store.ts', import.meta.url)),
        }));
      },
    },
  ],
});
// Import beside node_modules so bundled application code resolves the installed React runtime.
const { writeFile, mkdir } = await import('node:fs/promises');
await mkdir('artifacts/test-cache', { recursive: true });
await writeFile('artifacts/test-cache/view-harness.mjs', result.outputFiles[0].text);
const {
  renderView,
  coggingHarness: h,
  startPortDiscovery,
  connectionSettings,
} = await import('../../artifacts/test-cache/view-harness.mjs');

test('response timeout validates persisted settings and recovers from invalid or unavailable storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  });
  try {
    assert.equal(connectionSettings.loadResponseTimeout(), 2000);
    for (const value of [100, 2000, 5000, 60000]) {
      assert.equal(connectionSettings.saveResponseTimeout(value), true);
      assert.equal(connectionSettings.loadResponseTimeout(), value);
    }
    for (const value of [0, 99, 60001, -1, 2000.5, NaN, Infinity])
      assert.equal(connectionSettings.saveResponseTimeout(value), false);
    assert.equal(connectionSettings.loadResponseTimeout(), 60000);
    for (const value of ['', 'NaN', '2000.5', '60001']) {
      values.set('sf-tools.response-timeout-ms', value);
      assert.equal(connectionSettings.loadResponseTimeout(), 2000);
    }
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw Error('Blocked');
      },
    });
    assert.equal(connectionSettings.loadResponseTimeout(), 2000);
    assert.equal(connectionSettings.saveResponseTimeout(5000), false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

test('connection passes the configured timeout and prevents changes during active sessions', async () => {
  const {
    SFBridge: bridge,
    useConnectionStore: store,
    useTelemetryStore: telemetry,
    useAppStore: app,
    useConfigStore: config,
  } = h;
  const original = { ...bridge };
  const snapshot = store.getState();
  const telemetrySnapshot = telemetry.getState();
  const configSnapshot = config.getState();
  const appSnapshot = app.getState();
  let args;
  bridge.connectDevice = async (...values) => {
    args = values;
    store.getState().setResponseTimeoutMs(9000);
    assert.equal(store.getState().responseTimeoutMs, 5000);
    return { firmware_version: '0.3.0' };
  };
  bridge.readConfig = async () => ({});
  telemetry.setState({ startStreaming: async () => {} });
  try {
    store.setState({
      isConnected: false,
      isConnecting: false,
      selectedPort: 'SIMULATOR',
      nodeId: 7,
      baudrate: 115200,
    });
    store.getState().setResponseTimeoutMs(5000);
    store.getState().setResponseTimeoutMs(0);
    assert.equal(store.getState().responseTimeoutMs, 5000);
    assert.equal(await store.getState().connect(), true);
    assert.deepEqual(args, ['SIMULATOR', 115200, 7, 5000]);
    store.getState().setResponseTimeoutMs(8000);
    assert.equal(store.getState().responseTimeoutMs, 5000);
    store.setState({ isConnected: false });
    store.getState().setResponseTimeoutMs(2000);
    assert.equal(store.getState().responseTimeoutMs, 2000);
  } finally {
    Object.assign(bridge, original);
    store.setState(snapshot);
    telemetry.setState(telemetrySnapshot);
    config.setState(configSnapshot);
    app.setState(appSnapshot);
  }
});

test('settings exposes the timeout range and locks editing while connected', () => {
  const offline = renderView('settings', false);
  assert.match(offline, /aria-label="Response timeout \(ms\)"[^>]*min="100"[^>]*max="60000"/);
  assert.ok(offline.includes('Default: 2000 ms (2 seconds)'));
  const connected = renderView('settings', true);
  assert.match(connected, /aria-label="Response timeout \(ms\)"[^>]*disabled=""/);
  assert.ok(connected.includes('Disconnect to change the response timeout.'));
});

test('port discovery scans after startup, pauses while connected, and cancels on unmount', async () => {
  let scans = 0;
  let disconnected = true;
  let next;
  let cancelled;
  const stop = startPortDiscovery(
    async () => {
      scans++;
    },
    () => disconnected,
    1500,
    {
      setTimeout: (callback, delay) => {
        assert.equal(delay, 1500);
        next = callback;
        return 42;
      },
      clearTimeout: (id) => {
        cancelled = id;
      },
    },
  );
  await new Promise(setImmediate);
  assert.equal(scans, 1);
  await next();
  assert.equal(scans, 2);
  disconnected = false;
  await next();
  assert.equal(scans, 2);
  disconnected = true;
  await next();
  assert.equal(scans, 3);
  stop();
  assert.equal(cancelled, 42);
  await next();
  assert.equal(scans, 3);
});

test('stopping discovery during a pending scan never schedules another scan', async () => {
  let finish;
  let scheduled = 0;
  const stop = startPortDiscovery(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    () => true,
    1500,
    {
      setTimeout: () => {
        scheduled++;
      },
      clearTimeout: () => {},
    },
  );
  stop();
  finish();
  await new Promise(setImmediate);
  assert.equal(scheduled, 0);
});

test('serial discovery coalesces scans and preserves selection without opening a port', async () => {
  const { SFBridge: bridge, useConnectionStore: store } = h;
  const original = { ...bridge };
  const snapshot = store.getState();
  const simulator = { name: 'SIMULATOR', description: 'Simulator', is_virtual: true };
  const com = { name: 'COM9', description: 'USB serial', is_virtual: false };
  let resolve;
  let scans = 0;
  bridge.listPorts = () => {
    scans++;
    return new Promise((r) => {
      resolve = r;
    });
  };
  bridge.connectDevice = () => {
    throw Error('Discovery must not open a port');
  };
  try {
    store.setState({
      isConnected: false,
      isConnecting: false,
      selectedPort: 'COM9',
      availablePorts: [simulator, com],
    });
    const first = store.getState().fetchPorts(true);
    const second = store.getState().fetchPorts();
    assert.equal(scans, 1);
    resolve([com, simulator]);
    await Promise.all([first, second]);
    assert.equal(store.getState().selectedPort, 'COM9');
    bridge.listPorts = async () => [simulator];
    await store.getState().fetchPorts(true);
    assert.equal(store.getState().selectedPort, 'SIMULATOR');
    bridge.listPorts = async () => [simulator, com];
    await store.getState().fetchPorts(true);
    assert.equal(store.getState().selectedPort, 'SIMULATOR');
    assert.deepEqual(store.getState().availablePorts, [simulator, com]);
    store.setState({ isConnecting: true, selectedPort: 'COM9' });
    bridge.listPorts = async () => [simulator];
    await store.getState().fetchPorts(true);
    assert.equal(store.getState().selectedPort, 'COM9');
    store.setState({ isConnecting: false, isConnected: true });
    await store.getState().fetchPorts();
    assert.equal(store.getState().selectedPort, 'COM9');
  } finally {
    Object.assign(bridge, original);
    store.setState(snapshot);
  }
});

test('background scan failure keeps ports, avoids repeated alerts, and retries successfully', async () => {
  const { SFBridge: bridge, useConnectionStore: store, useAppStore: app } = h;
  const original = { ...bridge };
  const snapshot = store.getState();
  const addToast = app.getState().addToast;
  const errors = [];
  app.setState({ addToast: (...args) => errors.push(args) });
  try {
    const ports = [{ name: 'SIMULATOR', description: 'Simulator', is_virtual: true }];
    store.setState({
      isConnected: false,
      isConnecting: false,
      selectedPort: 'SIMULATOR',
      availablePorts: ports,
    });
    bridge.listPorts = async () => {
      throw Error('Enumeration unavailable');
    };
    await store.getState().fetchPorts(true);
    assert.equal(errors.length, 0);
    assert.deepEqual(store.getState().availablePorts, ports);
    await store.getState().fetchPorts();
    assert.equal(errors.length, 1);
    bridge.listPorts = async () => [
      ...ports,
      { name: 'COM10', description: 'USB', is_virtual: false },
    ];
    await store.getState().fetchPorts(true);
    assert.equal(store.getState().availablePorts.length, 2);
  } finally {
    Object.assign(bridge, original);
    store.setState(snapshot);
    app.setState({ addToast });
  }
});
test('all connected views render using the latest device model', () => {
  for (const [view, label] of [
    ['overview', 'SF-Motion Simulator'],
    ['configuration', 'Save to flash'],
    ['motion', 'PVT point editor'],
    ['telemetry', 'Telemetry Signals'],
    ['commissioning', 'Estimate pole pairs'],
    ['diagnostics', 'Protection events'],
    ['firmware', 'Update through ST-Link'],
    ['terminal', 'Terminal &amp; Packet Inspector'],
    ['settings', version],
  ]) {
    const html = renderView(view);
    assert.ok(html.toLowerCase().includes(label.toLowerCase()), view + ' missing ' + label);
    assert.ok(!html.includes('1.4.2'), view + ' has obsolete firmware identity');
  }
});
test('disconnected overview does not show invented motor readings', () => {
  const html = renderView('overview', false);
  assert.ok(html.includes('Connect SIMULATOR'));
  assert.ok(!html.includes('48.0'));
  assert.ok(!html.includes('Optimal Range'));
});

const lut = Array.from({ length: 1024 }, (_, i) => Math.sin(i / 40) * 0.08);
const buttonDisabled = (html, label) => {
  const button = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find(
    (m) => m[2] === label,
  );
  assert.ok(button, 'missing button ' + label);
  return /\sdisabled(?:=|\s|$)/.test(button[1]);
};
test('cogging panel locks recording and testing until preparation and capture', () => {
  const empty = renderView('commissioning');
  assert.ok(empty.includes('Cogging compensation'));
  assert.ok(buttonDisabled(empty, 'Record cogging'));
  assert.ok(buttonDisabled(empty, 'Start manual test'));
  const prepared = renderView('commissioning', true, {
    cogging: { prepared: true },
    diagnostics: { motor_enabled_acknowledged: true },
  });
  assert.ok(!buttonDisabled(prepared, 'Record cogging'));
  const busy = renderView('commissioning', true, {
    busy: true,
    cogging: { prepared: true, phase: 'ready', recordingConfirmed: true, lut },
  });
  assert.ok(buttonDisabled(busy, 'Start manual test'));
  const wrongMode = renderView('commissioning', true, {
    config: { foc_mode: 1 },
    cogging: { prepared: true, phase: 'ready', recordingConfirmed: true, lut },
  });
  assert.ok(buttonDisabled(wrongMode, 'Start manual test'));
  assert.ok(wrongMode.includes('Select and apply Sensored'));
});
test('cogging plot scales current, exports position, and rejects partial or invalid data', () => {
  const { coggingCsv, coggingPlot, validCoggingLut } = h.coggingModel;
  assert.ok(validCoggingLut(lut));
  assert.ok(!validCoggingLut(lut.slice(1)));
  assert.throws(() => coggingCsv([...lut.slice(1), NaN]));
  assert.equal(coggingCsv(lut).split('\n')[1], '0,0,0');
  assert.equal(Number(coggingCsv(lut).split('\n')[1024].split(',')[1]), (1023 * 360) / 1024);
  assert.ok(coggingPlot(lut.map((v) => v * 100)).extent > 8);
  assert.ok(coggingPlot(Array(1024).fill(0)).points.includes('48,92'));
});
test('complete capture exposes graph and manual test; failed capture cannot unlock it', () => {
  const ready = renderView('commissioning', true, {
    cogging: { phase: 'ready', recordingConfirmed: true, lut, pendingSave: true },
  });
  assert.ok(!buttonDisabled(ready, 'Start manual test'));
  assert.ok(!buttonDisabled(ready, 'Save to flash'));
  assert.ok(ready.includes('0 to 360 degrees'));
  const failure = renderView('commissioning', true, {
    cogging: { phase: 'failed', error: 'Capture incomplete', restartRequired: true },
  });
  assert.ok(failure.includes('role="alert"'));
  assert.ok(buttonDisabled(failure, 'Start manual test'));
  assert.ok(buttonDisabled(failure, 'Save to flash'));
});

test('cogging actions verify OFF/ON, preserve unrelated edits, and reset across sessions', async () => {
  renderView('commissioning', true, { cogging: { prepared: true } });
  const calls = [];
  const { SFBridge: bridge, useCoggingStore: g, useConfigStore: config } = h;
  const original = { ...bridge };
  let current = { ...config.getState().deviceConfig, anti_cogging_enable: 0 };
  bridge.getDiagnostics = async () => ({
    connected: true,
    cogging_restart_required: false,
    cogging_test_active: g.getState().testActive,
  });
  bridge.runCommissioningAction = async () => ({
    config: current,
    cogging_lut: lut,
    cogging_recording_confirmed: true,
    cogging_capture_warning: null,
  });
  bridge.setCoggingTest = async (enabled) => {
    calls.push(['test', enabled]);
    return current;
  };
  bridge.writeRegister = async (address, values) => {
    calls.push(['write', address, values]);
    current = { ...current, anti_cogging_enable: values[0] };
    return true;
  };
  bridge.readConfig = async () => current;
  bridge.saveConfig = async () => {
    calls.push(['save']);
    return current;
  };
  try {
    await g.getState().record();
    assert.equal(g.getState().phase, 'ready');
    await g.getState().startTest();
    await g.getState().setCompensation(true);
    assert.equal(config.getState().deviceConfig.anti_cogging_enable, 1);
    assert.equal(g.getState().pendingSave, true);
    await g.getState().endTest();
    config.getState().updateParameter('kv', 123);
    await g.getState().save();
    assert.ok(!calls.some((c) => c[0] === 'save'));
    assert.equal(config.getState().localConfig.kv, 123);
    config.getState().discardChanges();
    await g.getState().save();
    assert.ok(calls.some((c) => c[0] === 'save'));
    assert.equal(g.getState().pendingSave, false);
    h.useAppStore.getState().setCurrentView('overview');
    assert.equal(g.getState().lut.length, 1024);
    h.useConnectionStore.getState().connectionLost('unplugged');
    assert.equal(g.getState().lut.length, 0);
    assert.equal(g.getState().testActive, false);
  } finally {
    Object.assign(bridge, original);
  }
});

test('capture failure and readback errors never report a successful test or toggle', async () => {
  renderView('commissioning', true, { cogging: { prepared: true } });
  const { SFBridge: bridge, useCoggingStore: g, useConfigStore: config } = h;
  const original = { ...bridge };
  bridge.getDiagnostics = async () => ({
    connected: true,
    cogging_restart_required: false,
    cogging_test_active: g.getState().testActive,
  });
  try {
    bridge.runCommissioningAction = async () => ({
      config: config.getState().deviceConfig,
      cogging_lut: lut.slice(1),
    });
    await g.getState().record();
    assert.equal(g.getState().phase, 'failed');
    assert.equal(g.getState().lut.length, 0);
    g.setState({ phase: 'testing', recordingConfirmed: true, lut, testActive: true });
    bridge.writeRegister = async () => {
      throw Error('ACK received, but readback did not match');
    };
    await g.getState().setCompensation(true);
    assert.equal(config.getState().deviceConfig.anti_cogging_enable, 0);
    assert.match(g.getState().error, /readback/);
  } finally {
    Object.assign(bridge, original);
  }
});

test('late acquisition results cannot repopulate a disconnected session', async () => {
  renderView('commissioning', true, { cogging: { prepared: true } });
  const { SFBridge: bridge, useCoggingStore: g } = h;
  const original = { ...bridge };
  const config = { ...h.useConfigStore.getState().deviceConfig };
  let complete;
  bridge.runCommissioningAction = () =>
    new Promise((resolve) => {
      complete = resolve;
    });
  bridge.getDiagnostics = async () => ({ connected: false });
  try {
    const task = g.getState().record();
    h.useConnectionStore.getState().connectionLost('unplugged');
    complete({
      config,
      cogging_lut: lut,
      cogging_recording_confirmed: true,
      cogging_capture_warning: null,
    });
    await task;
    assert.equal(g.getState().lut.length, 0);
    assert.equal(g.getState().phase, 'idle');
    assert.equal(h.useConfigStore.getState().loaded, false);
  } finally {
    Object.assign(bridge, original);
  }
});

test('changed motor or encoder calibration invalidates the captured session table', () => {
  renderView('commissioning', true, { cogging: { phase: 'ready', recordingConfirmed: true, lut } });
  h.useCoggingStore.getState().syncDiagnostics({
    cogging_ready: false,
    cogging_test_active: false,
    cogging_restart_required: false,
  });
  assert.equal(h.useCoggingStore.getState().lut.length, 0);
  assert.match(h.useCoggingStore.getState().error, /Record again/);
});

test('leaving and returning during test startup still ends the test', async () => {
  renderView('commissioning', true, { cogging: { phase: 'ready', recordingConfirmed: true, lut } });
  const { SFBridge: bridge, useCoggingStore: g } = h;
  const original = { ...bridge };
  const config = { ...h.useConfigStore.getState().deviceConfig };
  const calls = [];
  let started;
  bridge.setCoggingTest = (enabled) => {
    calls.push(enabled);
    return enabled
      ? new Promise((resolve) => {
          started = resolve;
        })
      : Promise.resolve(config);
  };
  bridge.getDiagnostics = async () => ({
    connected: true,
    cogging_test_active: false,
    cogging_ready: true,
    cogging_restart_required: false,
  });
  try {
    const task = g.getState().startTest();
    h.useAppStore.getState().setCurrentView('motion');
    h.useAppStore.getState().setCurrentView('commissioning');
    started(config);
    await task;
    assert.deepEqual(calls, [true, false]);
    assert.equal(g.getState().testActive, false);
    assert.equal(g.getState().phase, 'ready');
  } finally {
    Object.assign(bridge, original);
  }
});

test('confirmed 1023-sample capture unlocks testing and saves without fabricating positions', async () => {
  renderView('commissioning', true, { cogging: { prepared: true } });
  const { SFBridge: bridge, useCoggingStore: g, useConfigStore: config } = h;
  const original = { ...bridge };
  const partial = lut.slice(0, 1023);
  const warning = 'Firmware reported recording complete; PC transfer is 1023/1024 samples.';
  const calls = [];
  bridge.runCommissioningAction = async () => ({
    config: config.getState().deviceConfig,
    cogging_lut: partial,
    cogging_recording_confirmed: true,
    cogging_capture_warning: warning,
  });
  bridge.getDiagnostics = async () => ({
    connected: true,
    cogging_ready: true,
    cogging_test_active: g.getState().testActive,
    cogging_restart_required: false,
  });
  bridge.setCoggingTest = async (enabled) => {
    calls.push(['test', enabled]);
    return config.getState().deviceConfig;
  };
  bridge.saveConfig = async () => {
    calls.push(['save']);
    return config.getState().deviceConfig;
  };
  try {
    await g.getState().record();
    assert.equal(g.getState().phase, 'ready');
    assert.equal(g.getState().error, null);
    assert.equal(g.getState().recordingConfirmed, true);
    assert.equal(g.getState().captureWarning, warning);
    assert.equal(g.getState().lut.length, 1023);
    await g.getState().startTest();
    assert.equal(g.getState().testActive, true);
    await g.getState().endTest();
    await g.getState().save();
    assert.ok(calls.some((c) => c[0] === 'save'));
    const csv = h.coggingModel.coggingCsv(g.getState().lut);
    assert.equal(csv.split('\n').length, 1024); // header + 1023 actual values
    assert.equal(csv.split('\n')[0], 'received_index,current_A');
    assert.ok(!csv.includes('angle_deg'));
    assert.equal(h.coggingModel.coggingPlot(partial).complete, false);
  } finally {
    Object.assign(bridge, original);
  }
  const html = renderView('commissioning', true, {
    cogging: {
      phase: 'ready',
      recordingConfirmed: true,
      lut: partial,
      captureWarning: warning,
      pendingSave: true,
    },
  });
  assert.ok(html.includes('1023 / 1024 samples received'));
  assert.ok(html.includes(warning));
  assert.ok(!buttonDisabled(html, 'Start manual test'));
  assert.ok(!buttonDisabled(html, 'Save to flash'));
  assert.ok(html.includes('Export received samples CSV'));
  assert.ok(!html.includes('0 to 360 degrees'));
});

test('1023 values without a confirmed recording never unlock testing', () => {
  const html = renderView('commissioning', true, {
    cogging: { phase: 'ready', recordingConfirmed: false, lut: lut.slice(0, 1023) },
  });
  assert.ok(buttonDisabled(html, 'Start manual test'));
  assert.ok(buttonDisabled(html, 'Save to flash'));
  assert.throws(() => h.coggingModel.coggingCsv(lut.slice(0, 1022)));
});
