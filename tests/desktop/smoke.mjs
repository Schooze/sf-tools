import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {
  version,
  testCache,
  windowsOutput,
  validationOutput,
  portableFilename,
} from '../../scripts/paths.mjs';
const fixture = path.join(testCache, 'desktop-smoke-' + Date.now());
await mkdir(fixture, { recursive: true });
const reportDirectory = process.env.SF_TOOLS_SMOKE_REPORT_DIR ?? validationOutput;
await mkdir(reportDirectory, { recursive: true });
const executable = path.join(fixture, 'sf-tools.exe');
await copyFile(
  process.env.SF_TOOLS_SMOKE_EXECUTABLE ?? path.join(windowsOutput, portableFilename),
  executable,
);
const server = net.createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise((resolve) => server.close(resolve));
const app = spawn(executable, [], {
  cwd: fixture,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    SF_TOOLS_RUNTIME_DIR: path.join(fixture, 'runtime'),
    WEBVIEW2_USER_DATA_FOLDER: path.join(fixture, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-port=' + port + ' --remote-debugging-address=127.0.0.1',
  },
});
let startupLogs = '';
app.stdout.on('data', (data) => {
  startupLogs += data;
});
app.stderr.on('data', (data) => {
  startupLogs += data;
});
let socket;
let id = 0;
const pending = new Map();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await pause(150);
  }
  throw Error('Timed out: ' + label);
}
function command(method, params = {}) {
  const current = ++id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(current);
      reject(Error('CDP timeout: ' + method));
    }, 10000);
    pending.set(current, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject,
    });
    socket.send(JSON.stringify({ id: current, method, params }));
  });
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
  return result.result?.value;
}
async function clickButton(label) {
  await until(
    () =>
      evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)});
    if (!b || b.disabled) return false;
    b.click(); return true;
  })()`),
    'enabled button: ' + label,
  );
}
try {
  const target = await until(async () => {
    try {
      const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      return targets.find((t) => t.type === 'page' && /tauri/.test(t.url));
    } catch {
      return null;
    }
  }, 'own SF-Tools WebView');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const response = JSON.parse(event.data);
    const p = pending.get(response.id);
    if (p) {
      pending.delete(response.id);
      if (response.error) p.reject(Error(JSON.stringify(response.error)));
      else p.resolve(response.result);
    }
  });
  await until(
    () => evaluate('document.body?.innerText.includes("Connect SIMULATOR")'),
    'application UI',
  );
  // Inject only enumeration results: never open a real or fixture COM port.
  await evaluate(`(() => {
    window.discoveryTest = { original: window.fetch, attached: true, scans: 0, connections: 0 };
    window.fetch = async function(input, ...args) {
      const test = window.discoveryTest;
      const url = String(input);
      if (url === window.__TAURI_INTERNALS__.convertFileSrc('connect_device', 'ipc')) test.connections++;
      const response = await test.original.call(window, input, ...args);
      if (url !== window.__TAURI_INTERNALS__.convertFileSrc('list_ports', 'ipc')) return response;
      if (!response.ok || response.headers.get('Tauri-Response') !== 'ok') return response;
      const result = await response.json();
      test.scans++;
      const ports = test.attached ? [...result, { name: 'COM_SF_TOOLS_UI_TEST', description: 'Enumeration fixture', is_virtual: false }] : result;
      return new Response(JSON.stringify(ports), { status: response.status, headers: response.headers });
    };
  })()`);
  await until(
    () =>
      evaluate(
        `!!document.querySelector('select[aria-label="Serial port"] option[value="COM_SF_TOOLS_UI_TEST"]')`,
      ),
    'port attached after startup appears without manual refresh',
  );
  await evaluate(`(() => {
    const select = document.querySelector('select[aria-label="Serial port"]');
    select.value = 'COM_SF_TOOLS_UI_TEST';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await pause(1700);
  if (
    !(await evaluate(
      `document.querySelector('select[aria-label="Serial port"]').value === 'COM_SF_TOOLS_UI_TEST'`,
    ))
  )
    throw Error('Background refresh changed an available selection');
  await evaluate('window.discoveryTest.attached = false');
  await until(
    () =>
      evaluate(
        `!document.querySelector('select[aria-label="Serial port"] option[value="COM_SF_TOOLS_UI_TEST"]') && document.querySelector('select[aria-label="Serial port"]').value === 'SIMULATOR'`,
      ),
    'removed port disappears and selection falls back',
  );
  if (await evaluate('window.discoveryTest.connections !== 0'))
    throw Error('Port discovery unexpectedly connected a device');
  await evaluate('window.fetch = window.discoveryTest.original; delete window.discoveryTest');

  const compactLayouts = [];
  for (const width of [1320, 1100, 980, 784]) {
    await command('Emulation.setDeviceMetricsOverride', {
      width,
      height: 840,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const layout = await evaluate(`(() => {
      const header = document.querySelector('header');
      const bounds = (element) => {
        const r = element.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
      };
      return {
        viewport: innerWidth,
        controls: ['Minimize', 'Maximize', 'Close'].map(name => bounds(header.querySelector('button[title="' + name + '"]'))),
        search: bounds(header.querySelector('button[aria-label="Search parameters, actions, commands"]')),
        header: bounds(header),
      };
    })()`);
    if (
      layout.controls.some(
        (b) =>
          b.left < 0 ||
          b.right > width ||
          b.width < 28 ||
          b.top < layout.header.top ||
          b.bottom > layout.header.bottom,
      ) ||
      layout.search.right > layout.controls[0].left
    )
      throw Error('Title bar clips or overlaps at width ' + width + ': ' + JSON.stringify(layout));
    compactLayouts.push(layout);
    if (width === 980) {
      const image = await command('Page.captureScreenshot', { format: 'png' });
      await writeFile(
        path.join(reportDirectory, 'desktop-titlebar-980.png'),
        Buffer.from(image.data, 'base64'),
      );
    }
  }
  await command('Emulation.clearDeviceMetricsOverride');
  await clickButton('Terminal Console');
  await clickButton('Run');
  await until(
    () => evaluate(`document.querySelector('pre')?.innerText.includes('CONFIGURATION')`),
    'offline grouped terminal Help',
  );
  const offlineHelp = await evaluate("document.querySelector('pre').innerText");
  for (const text of [
    'INFORMATION\n',
    'REGISTERS\n',
    'MOTION\n',
    'estop',
    'Modes:',
    'EXAMPLES\n',
    'read actual_rpm',
  ])
    if (!offlineHelp.includes(text)) throw Error('Missing terminal Help content: ' + text);
  const helpScreenshot = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    path.join(reportDirectory, 'desktop-terminal-help.png'),
    Buffer.from(helpScreenshot.data, 'base64'),
  );
  await clickButton('Settings');
  async function setTimeoutField(value) {
    await evaluate(`(() => {
      const field = document.querySelector('input[aria-label="Response timeout (ms)"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(String(value))});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  await setTimeoutField(99);
  if (
    !(await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save timeout').disabled`,
    ))
  )
    throw Error('Out-of-range response timeout can be saved');
  await setTimeoutField(5000);
  await clickButton('Save timeout');
  await until(
    () => evaluate(`localStorage.getItem('sf-tools.response-timeout-ms') === '5000'`),
    'timeout saved',
  );
  await command('Page.reload');
  await until(
    () => evaluate('document.body?.innerText.includes("Connect SIMULATOR")'),
    'reloaded application',
  );
  await clickButton('Settings');
  if (
    !(await evaluate(
      `document.querySelector('input[aria-label="Response timeout (ms)"]').value === '5000'`,
    ))
  )
    throw Error('Response timeout did not survive reload');
  await clickButton('Restore default timeout');
  await until(
    () => evaluate(`localStorage.getItem('sf-tools.response-timeout-ms') === '2000'`),
    'default timeout restored',
  );
  await setTimeoutField(5000);
  await clickButton('Save timeout');
  const settingsScreenshot = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    path.join(reportDirectory, 'desktop-connection-settings.png'),
    Buffer.from(settingsScreenshot.data, 'base64'),
  );
  const invalidTimeout = await evaluate(
    `window.__TAURI_INTERNALS__.invoke('connect_device', { port: 'SIMULATOR', baudrate: 115200, nodeId: 0, responseTimeoutMs: 99 }).then(() => false, e => String(e).includes('100 to 60000'))`,
  );
  if (!invalidTimeout) throw Error('Backend accepted an invalid response timeout');
  await clickButton('Overview');
  await evaluate(
    '[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Connect SIMULATOR"))?.click()',
  );
  await until(
    () =>
      evaluate(
        'document.body.innerText.includes("SF-Motion Simulator") && document.body.innerText.includes("Bus voltage")',
      ),
    'simulator connected through UI',
  );
  const overview = await evaluate('document.body.innerText');
  const connectedHelp = await evaluate(
    "window.__TAURI_INTERNALS__.invoke('execute_terminal', { command: 'help' })",
  );
  if (!offlineHelp.trimEnd().endsWith(connectedHelp.trimEnd()))
    throw Error('Connected and offline Help differ');
  await evaluate(
    '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Motion Control")?.click()',
  );
  await until(
    () => evaluate('document.body.innerText.includes("PVT point editor")'),
    'Motion Control page',
  );
  const screenshot = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    path.join(reportDirectory, 'desktop-smoke.png'),
    Buffer.from(screenshot.data, 'base64'),
  );
  await clickButton('Self Commissioning');
  await until(
    () => evaluate('document.body.innerText.includes("Cogging compensation")'),
    'cogging panel',
  );
  await clickButton('Enable output for commissioning');
  await until(
    () => evaluate('document.body.innerText.includes("Enable was acknowledged")'),
    'explicit output enable',
  );
  await evaluate('document.querySelector("input[type=checkbox]").click()');
  await clickButton('Record cogging');
  await until(
    () => evaluate('document.body.innerText.includes("1023 / 1024 samples received")'),
    'confirmed recording with known 1023-sample firmware transfer',
  );
  await clickButton('Start manual test');
  await until(
    () => evaluate('document.body.innerText.includes("Active · Torque · zero reference current")'),
    'manual test active',
  );
  await clickButton('Compensation ON');
  await until(
    () => evaluate('document.body.innerText.includes("Compensation readback: ON")'),
    'compensation ON readback',
  );
  await clickButton('Compensation OFF');
  await until(
    () => evaluate('document.body.innerText.includes("Compensation readback: OFF")'),
    'compensation OFF readback',
  );
  await clickButton('Compensation ON');
  await until(
    () => evaluate('document.body.innerText.includes("Compensation readback: ON")'),
    'compensation ON for save',
  );
  await clickButton('End test');
  await clickButton('Save to flash');
  await until(
    () => evaluate('document.body.innerText.includes("Flash save acknowledged")'),
    'flash ACK',
  );
  // The LUT survives navigation in the same session. Leaving an active test
  // disables output before other pages can perform motion/settings writes.
  await clickButton('Start manual test');
  await until(
    () => evaluate('document.body.innerText.includes("Active · Torque · zero reference current")'),
    'second manual test active',
  );
  await clickButton('Motion Control');
  await until(
    () =>
      evaluate(
        `window.__TAURI_INTERNALS__.invoke('get_diagnostics').then(d => !document.body.innerText.includes('Device operation in progress') && !d.busy && !d.cogging_test_active && !d.motor_enabled_acknowledged)`,
      ),
    'navigation ends test',
  );
  await clickButton('Self Commissioning');
  await until(
    () => evaluate('document.body.innerText.includes("1023 / 1024 samples received")'),
    'LUT retained on navigation',
  );
  // Also exercise leaving and returning while the start command is in flight.
  await clickButton('Start manual test');
  await clickButton('Motion Control');
  await clickButton('Self Commissioning');
  await until(
    () =>
      evaluate(
        `window.__TAURI_INTERNALS__.invoke('get_diagnostics').then(d => !document.body.innerText.includes('Device operation in progress') && !d.busy && !d.cogging_test_active && !d.motor_enabled_acknowledged)`,
      ),
    'navigation during test startup disables output',
  );
  await evaluate(
    '[...document.querySelectorAll("h2")].find(h => h.textContent === "Cogging compensation").parentElement.scrollIntoView({block:"start"})',
  );
  await until(
    () => evaluate('!document.querySelector(".fixed.pointer-events-none")'),
    'transient notifications clear',
  );
  const coggingScreenshot = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    path.join(reportDirectory, 'desktop-cogging.png'),
    Buffer.from(coggingScreenshot.data, 'base64'),
  );
  await evaluate(
    '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Settings")?.click()',
  );
  await until(
    () => evaluate('document.body.innerText.includes("Application: ' + version + '")'),
    'new application version',
  );
  if (
    !(await evaluate(
      `document.querySelector('input[aria-label="Response timeout (ms)"]').disabled`,
    ))
  )
    throw Error('Connected response timeout remains editable');
  const report = {
    ok: true,
    application_version: version,
    cases: [
      'single EXE starts native WebView UI',
      'automatic port refresh detects injected attach/remove after startup without connecting',
      'background scans preserve an available selection',
      'window controls remain visible at 1320, 1100, 980, and 784 CSS pixels',
      'grouped Help works offline and matches connected Help',
      'response timeout rejects invalid values, persists after reload, and restores the default',
      'backend validates the response timeout before connecting',
      'response timeout remains locked while connected',
      'connect simulator through actual UI',
      'Motion Control page renders',
      'cogging confirms recording and handles the 1023-sample firmware transfer through UI',
      'manual Torque-zero test and verified OFF/ON',
      'end test and save configuration through UI',
      'navigation disables manual test and retains session LUT',
      'leaving and returning during test startup disables output',
      'Settings shows ' + version,
    ],
    fixture,
    compactLayouts,
    overview: overview.includes('0.3.0') ? 'firmware 0.3.0 visible' : 'firmware text unavailable',
  };
  // Return the CDP response before closing its WebView transport.
  await evaluate('setTimeout(() => window.__TAURI_INTERNALS__.invoke("window_close"), 100); true');
  await until(() => app.exitCode !== null, 'test application exits', 10000);
  if (app.exitCode !== 0) throw Error('Application exited with code ' + app.exitCode);
  report.cases.push('test application exits successfully');
  await writeFile(
    path.join(reportDirectory, 'desktop-validation.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  if (socket?.readyState === WebSocket.OPEN) {
    try {
      console.error(
        JSON.stringify(
          await evaluate(`({
        discovery: window.discoveryTest && { scans: window.discoveryTest.scans, attached: window.discoveryTest.attached, connections: window.discoveryTest.connections },
        invokeWritable: Object.getOwnPropertyDescriptor(window.__TAURI_INTERNALS__, 'invoke')?.writable,
        selects: [...document.querySelectorAll('select')].map(s => ({ label: s.getAttribute('aria-label'), value: s.value, options: [...s.options].map(o => o.value) })),
        body: document.body.innerText.slice(0, 650),
      })`),
          null,
          2,
        ),
      );
      const failure = await command('Page.captureScreenshot', { format: 'png' });
      await writeFile(
        path.join(reportDirectory, 'desktop-failure.png'),
        Buffer.from(failure.data, 'base64'),
      );
    } catch {}
  }
  console.error(
    JSON.stringify({ exit_code: app.exitCode, startup_logs: startupLogs, fixture }, null, 2),
  );
  throw error;
} finally {
  if (socket?.readyState === WebSocket.OPEN) socket.close();
  if (app.exitCode === null)
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
}
