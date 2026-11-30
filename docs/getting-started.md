# Getting started

## Install SF-Tools

Run `SF-Tools-0.2.5-windows-x64-setup.exe` and follow the installer. It checks for WebView2 Runtime and downloads it if missing, so an initial runtime installation requires internet access.

If a previous installer-based SF-Tools installation exists for the current Windows user, Setup displays **Existing installation detected**. Choose **Update existing installation to 0.2.5 (keep settings)** to reuse its location without uninstalling it, or choose to uninstall the previous version first. Cancel leaves the existing installation unchanged. Running the same version offers repair/reinstall; in-place downgrade is disabled. Portable copies are standalone files and are not registered installations, so Setup cannot discover arbitrary portable copies.

Alternatively, copy `SF-Tools-0.2.5-windows-x64.exe` anywhere, including the Desktop. The portable file prepares its embedded components in the current user's application-data cache. You do not need a DLL beside the EXE. The system WebView2 Runtime is still required.

Both distributions use the same application entry point. The portable build is separate from the private engine under `src-tauri/target/`, which is an intermediate build artifact.

## Connect

1. Attach the controller through USB serial, before or after opening SF-Tools. While disconnected, the port list refreshes automatically about every 1.5 seconds; **Refresh Ports** is also available.
2. Select the COM port, baud rate (default 115200), and node (default 0).
3. Connect. SF-Tools checks firmware version and node identity before showing a connected state.
4. For a hardware-free session, select **SIMULATOR** explicitly.

Port discovery lists available serial ports; it does not automatically connect or enable output. If a selected port disappears while disconnected, the selector falls back to an available port. After a connection is lost, reconnect explicitly.

**Response timeout:** The default is **2000 ms (2 seconds)** per request. While disconnected, open **Settings → Connection**, enter **Response timeout (ms)**, and choose **Save timeout** before connecting. Values from **100 to 60000 ms** are accepted and saved for future app sessions. For a slow USB-to-CAN bridge, try **5000 ms** and adjust for your link. The same timeout covers the handshake, configuration reads/writes, and requests after switching nodes. It does not change commissioning event deadlines or the serial read polling interval. A response timeout still closes the session; reconnect explicitly. **Restore default timeout** saves 2000 ms again.

One node is selected at a time. Switching nodes stops the old subscriptions, clears displayed measurements, and loads the new configuration. Switching is unavailable during commissioning or PVT upload.

The browser preview displays the interface; device and simulator operations require the desktop application.

## Configure

1. Read the actual device configuration after connecting.
2. Edit parameters or import a profile.
3. Use **Apply to device** to write only changed parameters and verify them by reading back. Failed fields remain marked as changed.
4. Use **Save to flash** separately for persistence.
5. Follow the save/restart notes for staged parameters such as node ID and encoder configuration.

Profile import does not apply values to hardware. Legacy profiles are migrated only where meanings are known; skipped parameters are reported.

**Restore defaults** disables output and PVT first, sends the firmware defaults command, and returns to node 0. Saving those defaults to flash remains a separate action.

## Control and commission

In Motion Control, select a supported mode and use **Enable selected mode** explicitly. Connect does not enable the motor. Position uses degrees, speed uses RPM, and electrical angle uses radians.

Commissioning requires **Enable output for commissioning** in the current session. Measurements wait for firmware completion events. A timeout leaves completion unconfirmed and stops the sequence.

### Cogging compensation over direct USB

1. Use firmware 0.3.0 and direct USB. Complete motor and encoder commissioning and tune the position loop first. Select and Apply **Sensored** FOC mode; Apply or revert other pending edits.
2. In **Self Commissioning**, enable output for commissioning and confirm mechanical preparation in **Cogging compensation**. Recording rotates the motor and replaces its previous table; there is no Undo.
3. Select **Record cogging**. Output is disabled after the recording-complete event. A full transfer has 1,024 finite LUT samples and can be plotted/exported against mechanical angle. The pinned firmware stops streaming before sending the final value, so a confirmed recording with 1,023 finite received samples is accepted with a persistent partial-transfer warning. The table used by the motor remains on the drive; the PC copy is diagnostic. No missing value is reconstructed. Partial graph/CSV use received order only because channel 92 has no sample indices to prove mechanical position.
4. Select **Start manual test**. SF-Tools prepares Torque mode with zero reference current before enabling output. Turn the shaft gently and compare **Compensation OFF** and **Compensation ON**. Zero reference current still allows the drive to generate compensation current.
5. Select **End test**, then **Save to flash**. Saving persists the entire current device configuration, including the table and compensation selection, without applying unrelated local edits. A save ACK is not a post-restart persistence check.
6. Restart the board, reconnect, and verify the compensation flag and physical behavior. The panel clears its captured graph on disconnect or node change; the firmware has no command to query validity or retrieve an arbitrary stored table for this workflow. A new manual test requires a new confirmed recording and supported capture in the current session.

Leaving the Commissioning page ends an active manual test; the session graph is retained while browsing other pages. E-STOP remains available during recording and testing. If recording times out or is interrupted before completion is confirmed, restart the board before reconnecting: firmware has no commissioning-abort command, and reconnecting alone does not prove the routine stopped. Only the known 1,023-sample case with a confirmed completion event is accepted as a partial transfer; other incomplete or invalid captures cannot unlock manual testing or panel Save. Telemetry restoration failures are reported explicitly.

PVT CSV files use the header `position_deg,velocity_deg_s`. Upload appends points to the firmware buffer. Run and Stop are separate operations. **Stop does not clear the buffer.**

**E-STOP** cancels pending movement commands, prioritizes motor disable through register 102, then stops PVT through register 104. The displayed result follows device responses. Firmware has no commissioning-abort register, so disabling output does not prove its internal measurement routine has stopped.

Read the [firmware limitations](firmware-compatibility.md) before interpreting device results.

## Terminal help

Open **Terminal**, enter `help`, and choose **Run**. The guide works without a connection and groups commands by information, registers, motion, and configuration. It includes mode numbers, units, and read-only examples. Device writes take effect separately from `save_config`, which persists configuration to flash.
