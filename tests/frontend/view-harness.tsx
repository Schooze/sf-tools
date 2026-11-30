import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import App from '../../src/app/App';
import { useAppStore } from '../../src/stores/useAppStore';
import { useConfigStore } from '../../src/stores/useConfigStore';
import { useConnectionStore } from '../../src/stores/useConnectionStore';
import { DEFAULT_MOTOR_CONFIG } from '../../src/lib/config-model';
import type { AppView } from '../../src/types';
import type { Diagnostics, MotorConfig } from '../../src/types';
import { useDeviceStore } from '../../src/stores/useDeviceStore';
import { useCoggingStore, type CoggingStore } from '../../src/stores/useCoggingStore';
import { SFBridge } from '../../src/lib/tauri-bridge';
import * as coggingModel from '../../src/lib/cogging-model';
import { useTelemetryStore } from '../../src/stores/useTelemetryStore';
export * as connectionSettings from '../../src/lib/connection-settings';
export { startPortDiscovery } from '../../src/lib/port-discovery';
export const coggingHarness = {
  useCoggingStore,
  useConfigStore,
  useConnectionStore,
  useAppStore,
  useTelemetryStore,
  SFBridge,
  coggingModel,
};
export function renderView(
  view: AppView,
  connected = true,
  options: {
    config?: Partial<MotorConfig>;
    cogging?: Partial<CoggingStore>;
    diagnostics?: Partial<Diagnostics>;
    busy?: boolean;
  } = {},
) {
  useConfigStore
    .getState()
    .loadConfig({ ...DEFAULT_MOTOR_CONFIG, ...options.config } as MotorConfig);
  useCoggingStore.getState().reset();
  useCoggingStore.setState(options.cogging ?? {});
  useDeviceStore.setState({
    diagnostics: {
      connected,
      busy: false,
      error: null,
      motor_enabled_acknowledged: false,
      packets_rx: 0,
      packets_tx: 0,
      malformed: 0,
      timeouts: 0,
      events: [],
      packets: [],
      cogging_restart_required: false,
      cogging_test_active: false,
      cogging_ready: false,
      ...options.diagnostics,
    },
  });
  useAppStore.setState({ currentView: view });
  useConnectionStore.setState({
    isConnected: connected,
    busy: options.busy ?? false,
    deviceInfo: connected
      ? {
          name: 'SF-Motion Simulator',
          hardware_version: null,
          firmware_version: '0.3.0',
          device_id: '0',
          node_id: 0,
          is_simulator: true,
          capabilities: [],
          firmware_commit: '2e58c94',
        }
      : null,
  });
  return renderToStaticMarkup(<App />);
}
