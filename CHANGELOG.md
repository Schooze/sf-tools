# Changelog

## 0.2.5 - 2026-11-30

- Add a saved response timeout in Settings for USB serial and USB-to-CAN sessions. Keep the 2000 ms default and allow 100–60000 ms per request, including handshake and node changes.
- Validate timeout values in the interface and backend; require disconnect before changing them. Include the active timeout and reconnection guidance in timeout errors.
- Add delayed-response, validation, persistence, and connection-setting regression coverage. No board firmware update is required.

## 0.2.4 - 2026-11-29

- Refresh the serial-port list automatically while disconnected, including devices attached after startup. Preserve an available selection, prevent overlapping scans, and retain manual refresh and explicit Connect.
- Keep minimize, maximize, and close visible when resizing the window. Let search shrink and truncate the device indicator without wrapping.
- Replace the terminal's single-line Help with grouped commands, descriptions, mode values, units, examples, and the supported E-STOP command. Share the same guide for offline and connected Help.
- Add port-discovery regressions and native UI checks for hot-plug enumeration, compact title bars, and Help. No board firmware update is required.

## 0.2.3 - 2026-11-28

- Handle the pinned firmware's 1023/1024 cogging transfer after its recording-complete event: permit an explicit on-drive manual test and save, while retaining a partial-capture warning.
- Keep incomplete transfers distinct from completed recordings. Do not reconstruct missing values or assign mechanical positions to partial CSV/plots; missing completion events, malformed values, and other short captures remain failures.
- Make the simulator reproduce the firmware's final-frame omission and add frontend, backend, and native UI regressions.

## 0.2.2 - 2026-11-28

- Add an integrated direct-USB cogging panel with 1,024-sample acquisition, scaled current-versus-angle graph, and CSV export.
- Add manual Torque-zero testing with verified compensation OFF/ON, explicit end-test, and whole-device flash save.
- Disable output after recording, retain tables across page navigation within a session, and clear them on disconnect or node changes.
- Block reuse after unconfirmed recording; report invalid samples and telemetry restoration failures. Add simulator, frontend, backend fault, and native UI coverage.
- Clarify installer upgrade options while retaining the previous per-user installation identity and location; prevent in-place downgrades.

## 0.2.1 — 2026-11-27

- Package the Windows core and WebView2 loader inside one portable EXE.
- Use the same standalone executable for installed and portable distributions.
- Verify and repair cached components automatically.
- Add portable relocation, cache repair, and native simulator UI smoke validation.
- Organize source, branding, documentation, tests, and ignored build artifacts for GitHub.
- Add formatting checks, Windows CI, contribution templates, and release instructions.
- Update compatible Vite 6 and transitive build dependency patches.

## 0.2.0 — 2026-11-27

- Align the application with SF-Motion firmware 0.3.0 at commit 2e58c941.
- Add real USB serial sessions, frame parsing, register operations, node selection, and event routing.
- Share the register catalog across Rust, TypeScript, and the explicit simulator.
- Expand motor configuration with readback-verified Apply and separate flash persistence.
- Add motion modes, S-curve/PVT control, sequential commissioning, cogging acquisition, and E-STOP priority.
- Replace generated readings and fake acknowledgments with device telemetry, events, and transport diagnostics.
- Provide real firmware version information and ST-Link update guidance.
