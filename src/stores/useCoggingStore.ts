import { create } from 'zustand';
import { SFBridge } from '../lib/tauri-bridge';
import { validCoggingCapture, type CoggingPhase } from '../lib/cogging-model';
import { useConnectionStore } from './useConnectionStore';
import { useConfigStore } from './useConfigStore';
import { useAppStore } from './useAppStore';
import { runDeviceAction } from './useDeviceStore';
import type { Diagnostics } from '../types';

export interface CoggingStore {
  epoch: number;
  phase: CoggingPhase;
  lut: number[];
  prepared: boolean;
  pendingSave: boolean;
  error: string | null;
  restartRequired: boolean;
  testActive: boolean;
  readbackKnown: boolean;
  recordingConfirmed: boolean;
  captureWarning: string | null;
  setPrepared: (prepared: boolean) => void;
  reset: () => void;
  syncDiagnostics: (d: Diagnostics) => void;
  record: () => Promise<void>;
  startTest: () => Promise<void>;
  endTest: () => Promise<void>;
  setCompensation: (enabled: boolean) => Promise<void>;
  save: () => Promise<void>;
  saved: () => void;
}

function requireAvailable() {
  const connection = useConnectionStore.getState();
  const config = useConfigStore.getState();
  if (!connection.isConnected || !config.loaded) throw Error('Connect and read a device first');
  if (connection.busy || config.isLoading || config.isSaving)
    throw Error('Another device operation is running');
  if (config.dirtyKeys.size) throw Error('Apply or revert configuration edits first');
  if (config.deviceConfig.foc_mode !== 0) throw Error('Select and apply Sensored FOC mode first');
  const cogging = useCoggingStore.getState();
  if (cogging.restartRequired) throw Error('Restart the board and reconnect before continuing');
}

export const useCoggingStore = create<CoggingStore>((set, get) => {
  async function perform(title: string, action: () => Promise<void>) {
    const epoch = get().epoch;
    await runDeviceAction(title, async () => {
      try {
        await action();
      } catch (e) {
        if (get().epoch === epoch) {
          set({ error: String(e), phase: 'failed', readbackKnown: false });
          try {
            const config = await SFBridge.readConfig();
            if (get().epoch === epoch) {
              useConfigStore.getState().mergeFromDevice(config);
              set({ readbackKnown: true });
            }
          } catch {
            // Keep the last snapshot, but do not label it as current readback.
          }
        }
        throw e;
      }
    });
  }
  return {
    epoch: 0,
    phase: 'idle',
    lut: [],
    prepared: false,
    pendingSave: false,
    error: null,
    restartRequired: false,
    testActive: false,
    readbackKnown: true,
    recordingConfirmed: false,
    captureWarning: null,
    setPrepared: (prepared) => set({ prepared }),
    reset: () =>
      set({
        epoch: get().epoch + 1,
        phase: 'idle',
        lut: [],
        prepared: false,
        pendingSave: false,
        error: null,
        restartRequired: false,
        testActive: false,
        readbackKnown: true,
        recordingConfirmed: false,
        captureWarning: null,
      }),
    saved: () => set({ pendingSave: false }),
    syncDiagnostics: (d) => {
      const patch: Partial<CoggingStore> = {
        restartRequired: d.cogging_restart_required,
        testActive: d.cogging_test_active,
      };
      if (d.cogging_restart_required)
        patch.error =
          'Completion is unconfirmed. Restart the board and reconnect; the firmware has no commissioning-abort command.';
      if (get().phase === 'testing' && !d.cogging_test_active)
        patch.phase = get().recordingConfirmed && validCoggingCapture(get().lut) ? 'ready' : 'idle';
      if (
        d.cogging_ready === false &&
        get().recordingConfirmed &&
        get().phase !== 'recording' &&
        !useConnectionStore.getState().busy
      ) {
        patch.lut = [];
        patch.recordingConfirmed = false;
        patch.captureWarning = null;
        patch.phase = 'idle';
        patch.error =
          'The captured table is no longer available for testing. Record again after motor or encoder changes.';
      }
      set(patch);
    },
    record: async () => {
      try {
        requireAvailable();
        if (!get().prepared)
          throw Error('Confirm motor, encoder tuning and mechanical preparation first');
        if (get().testActive) throw Error('End the manual test before recording');
      } catch (e) {
        set({ error: String(e) });
        return;
      }
      const epoch = get().epoch;
      await perform('Record cogging', async () => {
        set({
          phase: 'recording',
          lut: [],
          error: null,
          pendingSave: true,
          recordingConfirmed: false,
          captureWarning: null,
        });
        const result = await SFBridge.runCommissioningAction('measure_cogging');
        if (get().epoch !== epoch) return;
        useConfigStore.getState().mergeFromDevice(result.config);
        if (!result.cogging_recording_confirmed || !validCoggingCapture(result.cogging_lut))
          throw Error('A confirmed recording and supported finite capture were not received');
        set({
          phase: 'ready',
          lut: result.cogging_lut,
          readbackKnown: true,
          recordingConfirmed: true,
          captureWarning: result.cogging_capture_warning,
        });
      });
    },
    startTest: async () => {
      try {
        requireAvailable();
        if (!get().recordingConfirmed || !validCoggingCapture(get().lut))
          throw Error('A confirmed cogging recording in this session is required first');
      } catch (e) {
        set({ error: String(e) });
        return;
      }
      const epoch = get().epoch;
      const navigationEpoch = useAppStore.getState().navigationEpoch;
      await perform('Start manual test', async () => {
        set({ error: null });
        let config = await SFBridge.setCoggingTest(true);
        // A navigation during startup must never leave an unobserved test running.
        if (get().epoch !== epoch) return;
        if (
          useAppStore.getState().currentView !== 'commissioning' ||
          useAppStore.getState().navigationEpoch !== navigationEpoch
        ) {
          config = await SFBridge.setCoggingTest(false);
          set({ phase: 'ready', testActive: false });
        } else set({ phase: 'testing', testActive: true });
        useConfigStore.getState().mergeFromDevice(config);
        set({ readbackKnown: true });
      });
    },
    endTest: async () => {
      if (!get().testActive) return;
      const epoch = get().epoch;
      await perform('End manual test', async () => {
        const config = await SFBridge.setCoggingTest(false);
        if (get().epoch !== epoch) return;
        useConfigStore.getState().mergeFromDevice(config);
        set({ testActive: false, phase: 'ready', error: null, readbackKnown: true });
      });
    },
    setCompensation: async (enabled) => {
      try {
        requireAvailable();
        if (!get().testActive || !get().recordingConfirmed || !validCoggingCapture(get().lut))
          throw Error('Start the manual test first');
      } catch (e) {
        set({ error: String(e) });
        return;
      }
      const epoch = get().epoch;
      await perform('Cogging compensation', async () => {
        set({ pendingSave: true, readbackKnown: false });
        await SFBridge.writeRegister(91, [enabled ? 1 : 0]);
        const config = await SFBridge.readConfig();
        if (get().epoch !== epoch) return;
        useConfigStore.getState().mergeFromDevice(config);
        set({ pendingSave: true, error: null, readbackKnown: true });
      });
    },
    save: async () => {
      try {
        requireAvailable();
        if (
          get().testActive ||
          get().phase !== 'ready' ||
          !get().recordingConfirmed ||
          !validCoggingCapture(get().lut)
        )
          throw Error('Finish recording and end the manual test before saving');
      } catch (e) {
        set({ error: String(e) });
        return;
      }
      const epoch = get().epoch;
      await perform('Save cogging and device configuration', async () => {
        const config = await SFBridge.saveConfig();
        if (get().epoch !== epoch) return;
        useConfigStore.getState().mergeFromDevice(config);
        set({ pendingSave: false, error: null, readbackKnown: true });
        useAppStore
          .getState()
          .addToast(
            'success',
            'Flash save acknowledged',
            'Verify persistence after restarting the board.',
          );
      });
    },
  };
});
