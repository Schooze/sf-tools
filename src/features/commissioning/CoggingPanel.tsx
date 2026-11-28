import React from 'react';
import { Card, button, primary } from '../../components/common/DeviceUI';
import { useCoggingStore } from '../../stores/useCoggingStore';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useConfigStore } from '../../stores/useConfigStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import {
  coggingCsv,
  coggingPlot,
  validCoggingLut,
  validCoggingCapture,
} from '../../lib/cogging-model';
import { download } from '../../lib/config-model';

export function CoggingPanel() {
  const g = useCoggingStore();
  const connection = useConnectionStore();
  const config = useConfigStore();
  const diagnostics = useDeviceStore((s) => s.diagnostics);
  const enabled = diagnostics?.motor_enabled_acknowledged ?? false;
  const complete = validCoggingLut(g.lut);
  const ready = g.recordingConfirmed && validCoggingCapture(g.lut);
  const plot = coggingPlot(g.lut);
  const locked = !connection.isConnected || connection.busy || config.isLoading || config.isSaving;
  const prepared =
    config.loaded &&
    config.deviceConfig.foc_mode === 0 &&
    config.dirtyKeys.size === 0 &&
    !g.restartRequired;
  const on =
    config.loaded && g.readbackKnown ? config.deviceConfig.anti_cogging_enable === 1 : null;
  return (
    <Card title="Cogging compensation">
      <p className="text-sf-muted leading-relaxed">
        Record the motor’s cogging pattern over USB, compare compensation by turning the shaft by
        hand, then save the table and device configuration.
      </p>
      <div className="grid md:grid-cols-3 gap-3">
        <div className="rounded-lg border border-border p-3">
          <span className="text-sf-muted">1 · Record</span>
          <p className="mt-1">
            {g.phase === 'recording'
              ? 'Waiting for recording and table acquisition…'
              : ready
                ? `Recording completed · ${g.lut.length} / 1024 samples received`
                : 'No confirmed recording in this session'}
          </p>
        </div>
        <div className="rounded-lg border border-border p-3">
          <span className="text-sf-muted">2 · Manual test</span>
          <p className="mt-1">
            {g.testActive
              ? 'Active · Torque · zero reference current'
              : 'Output must be enabled explicitly for testing'}
          </p>
        </div>
        <div className="rounded-lg border border-border p-3">
          <span className="text-sf-muted">3 · Persistence</span>
          <p className="mt-1">
            {g.pendingSave
              ? 'Changes have not been saved by this panel'
              : 'Restart verification is separate from save ACK'}
          </p>
        </div>
      </div>
      <label className="flex items-start gap-2 text-sf-muted leading-relaxed">
        <input
          type="checkbox"
          checked={g.prepared}
          disabled={locked || g.testActive}
          onChange={(e) => g.setPrepared(e.target.checked)}
        />
        Motor and encoder commissioning and tuning are complete; the shaft is free to rotate and the
        mechanical setup and supply are ready.
      </label>
      <p className="text-amber-300 leading-relaxed">
        Recording replaces the previous table and disables compensation. There is no Undo. Use
        Sensored FOC; Apply or revert configuration edits first.
      </p>
      {connection.isConnected && config.loaded && config.deviceConfig.foc_mode !== 0 && (
        <p role="status" className="text-amber-300">
          Select and apply Sensored FOC mode before recording or testing.
        </p>
      )}
      {config.dirtyKeys.size > 0 && (
        <p role="status" className="text-amber-300">
          Apply or revert configuration edits before using this panel. Other edits will not be
          applied automatically.
        </p>
      )}
      {g.error && (
        <p role="alert" className="text-red-400 leading-relaxed">
          {g.error}
        </p>
      )}
      {g.captureWarning && (
        <p role="status" className="text-amber-300 leading-relaxed">
          {g.captureWarning}
        </p>
      )}
      {g.restartRequired && (
        <p className="text-amber-300">
          Restart the board before reconnecting. Reconnecting alone does not prove that the firmware
          routine stopped.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className={primary}
          disabled={locked || !prepared || !g.prepared || !enabled || g.testActive}
          onClick={() => void g.record()}
        >
          {g.phase === 'recording' ? 'Recording…' : 'Record cogging'}
        </button>
        <button
          className={button}
          disabled={locked || !prepared || !ready || g.testActive || g.phase === 'recording'}
          onClick={() => void g.startTest()}
        >
          Start manual test
        </button>
        <button
          className={button}
          disabled={locked || !g.testActive}
          onClick={() => void g.endTest()}
        >
          End test
        </button>
      </div>
      <p role="status" className="text-sf-muted">
        Compensation readback:{' '}
        <strong className="text-white">{on === null ? 'Unknown' : on ? 'ON' : 'OFF'}</strong>.
        Output:{' '}
        {connection.isConnected
          ? enabled
            ? 'enable acknowledged'
            : 'not enabled in this session'
          : 'unknown / disconnected'}
        .
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          className={on === false ? primary : button}
          disabled={locked || !prepared || !g.testActive || !ready}
          onClick={() => void g.setCompensation(false)}
        >
          Compensation OFF
        </button>
        <button
          className={on === true ? primary : button}
          disabled={locked || !prepared || !g.testActive || !ready}
          onClick={() => void g.setCompensation(true)}
        >
          Compensation ON
        </button>
      </div>
      <p className="text-sf-muted leading-relaxed">
        During the manual test, turn the shaft gently and compare OFF and ON. Zero reference current
        still allows compensation current. End test disables output; E-STOP is always available
        below.
      </p>
      {plot && (
        <div className="space-y-2">
          <svg
            viewBox="0 0 800 194"
            className="w-full bg-background rounded-lg"
            role="img"
            aria-label={
              complete
                ? 'Cogging current versus mechanical position, 0 to 360 degrees'
                : 'Incomplete cogging capture, received sample order only'
            }
          >
            <title>{`Cogging current · ${g.lut.length} received samples`}</title>
            <path d="M48 24 V160 H752 M48 92 H752" fill="none" stroke="#475569" />
            <polyline fill="none" stroke="#38bdf8" strokeWidth="1.5" points={plot.points} />
            <g fill="#94a3b8" fontSize="11">
              <text x="4" y="28">
                {plot.extent.toPrecision(3)}
              </text>
              <text x="14" y="96">
                0 A
              </text>
              <text x="2" y="160">
                {(-plot.extent).toPrecision(3)}
              </text>
              <text x="44" y="178">
                {complete ? '0°' : '0'}
              </text>
              <text x="390" y="178">
                {complete ? '180°' : Math.floor((g.lut.length - 1) / 2)}
              </text>
              <text x="728" y="178">
                {complete ? '360°' : g.lut.length - 1}
              </text>
              <text x="282" y="192">
                {complete
                  ? 'Mechanical position · compensation current (A)'
                  : 'Received sample order · current (A) · position unavailable'}
              </text>
            </g>
          </svg>
          <button
            className={button}
            onClick={() => download('sf-cogging.csv', coggingCsv(g.lut), 'text/csv')}
          >
            {complete ? 'Export LUT CSV' : 'Export received samples CSV'}
          </button>
        </div>
      )}
      <div className="border-t border-border pt-4 space-y-3">
        <p className="text-sf-muted leading-relaxed">
          Save writes the entire current device configuration, including the LUT and compensation
          selection. End the test first. A save ACK does not verify persistence after restart; no
          existing-table validity query is provided by this firmware.
        </p>
        <button
          className={primary}
          disabled={
            locked || !prepared || !ready || g.testActive || g.phase !== 'ready' || !g.pendingSave
          }
          onClick={() => void g.save()}
        >
          Save to flash
        </button>
      </div>
    </Card>
  );
}
