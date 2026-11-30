import { APP_VERSION } from '../../lib/app-version';
import React, { useEffect, useState } from 'react';
import { Page, Card, input, button, primary } from '../../components/common/DeviceUI';
import { useConnectionStore } from '../../stores/useConnectionStore';
import {
  DEFAULT_RESPONSE_TIMEOUT_MS,
  MIN_RESPONSE_TIMEOUT_MS,
  MAX_RESPONSE_TIMEOUT_MS,
  validResponseTimeout,
} from '../../lib/connection-settings';
export const SettingsView: React.FC = () => {
  const { responseTimeoutMs, setResponseTimeoutMs, isConnected, isConnecting } =
    useConnectionStore();
  const [draft, setDraft] = useState(String(responseTimeoutMs));
  useEffect(() => setDraft(String(responseTimeoutMs)), [responseTimeoutMs]);
  const value = Number(draft);
  const valid = validResponseTimeout(value);
  const locked = isConnected || isConnecting;
  return (
    <Page
      title="Settings & Application"
      description="SF-Tools desktop runtime and display information."
    >
      <Card title="Appearance">
        <p className="text-sf-muted">
          Dark desktop theme. Canvas plot rendering targets 60 FPS; UI telemetry snapshots are
          sampled approximately every 16 ms.
        </p>
      </Card>
      <Card title="Connection">
        <p className="text-sf-muted">
          Choose USB serial port, baudrate and node in the sidebar. Device access and the explicit
          simulator require the desktop application.
        </p>
        <form
          className="space-y-3 max-w-lg"
          onSubmit={(e) => {
            e.preventDefault();
            if (!locked && valid) setResponseTimeoutMs(value);
          }}
        >
          <label className="block space-y-2">
            <span className="text-sf-text">Response timeout (ms)</span>
            <input
              aria-label="Response timeout (ms)"
              aria-describedby="response-timeout-help"
              aria-invalid={!valid}
              className={input}
              type="number"
              min={MIN_RESPONSE_TIMEOUT_MS}
              max={MAX_RESPONSE_TIMEOUT_MS}
              step={1}
              required
              value={draft}
              disabled={locked}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <p id="response-timeout-help" className="text-sf-muted leading-relaxed">
            Default: 2000 ms (2 seconds). Range: 100–60000 ms. For slow CAN responses, try 5000 ms.
            The limit applies to each request, including the connection handshake and node changes.
            Disconnect before changing it; the saved value is used on the next connection.
          </p>
          {!valid && (
            <p role="alert" className="text-red-400">
              Enter an integer from 100 to 60000 ms.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              className={primary}
              type="submit"
              disabled={locked || !valid || value === responseTimeoutMs}
            >
              Save timeout
            </button>
            <button
              className={button}
              type="button"
              disabled={locked}
              onClick={() => {
                setResponseTimeoutMs(DEFAULT_RESPONSE_TIMEOUT_MS);
                setDraft(String(DEFAULT_RESPONSE_TIMEOUT_MS));
              }}
            >
              Restore default timeout
            </button>
          </div>
          {locked && <p className="text-sf-muted">Disconnect to change the response timeout.</p>}
        </form>
      </Card>
      <Card title="About SF-Tools">
        <div className="space-y-2 text-sf-muted">
          <p>Application: {APP_VERSION} · Tauri 2 · Rust · React 18</p>
          <p>Firmware: SF-Motion 0.3.0 · register protocol 0xA5A5</p>
          <p>One active node · up to 10 streaming channels · no USB flashing endpoint</p>
        </div>
      </Card>
    </Page>
  );
};
