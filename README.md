# RBMS Battery Reporter

Electron desktop app for generating battery reports and uploading them to RBMS.

## Use

1. Sign in with your RBMS email and password.
2. Insert one or two batteries and wait for detection, then press Enter (or choose **Generate report**). Detection must succeed and match the report.
3. Check battery 1's health. The report is kept locally and is not uploaded yet.
4. Remove battery 1, scan or enter its serial number, and choose **Upload to RBMS**.
5. After the upload attempt, choose the default or backup printer and print the battery label, or skip printing. If RBMS rejects the report, the app shows the upload error but still offers to print. Printing still requires retrieving the battery details from RBMS. If printing fails, you can retry or choose the other printer without uploading again.
6. If a second battery was detected, repeat the scan, upload, and print steps for battery 2. Results and failures are shown for each battery. A battery with invalid capacity data is skipped without preventing the other from being processed.
7. The app returns to the report-generation step.

The authentication token is held in memory only. Closing the app ends the session.
If the app cannot connect, check the internet connection and retry; the service may also be unavailable.
Printing sends ZPL over HTTP to the selected printer (`192.168.50.140` by default, or `192.168.51.111` for the backup). The app must be able to reach the printer on the network. A successful response means the printer accepted the request; it does not verify that a label physically printed.

Use **Settings > Printer test** to send a sample label to either printer without logging in or uploading a report. It uses the same label template and printer request as a battery label. If the request fails or times out, check the printer before retrying: the label may still have printed. The selected printer is shared with the upload workflow for the current app session.

## Battery data by platform

- **Windows:** generates the report with `powercfg /batteryreport`.
- **Ubuntu/Linux:** reads capacity data from `/sys/class/power_supply` and creates a small HTML report with the capacity fields expected by the RBMS upload endpoint. Batteries are numbered in sorted device-name order, and the device name is shown beside each battery. If usable data for a battery is unavailable, the app shows an error and does not upload that battery.

Battery health is rounded from full-charge capacity divided by design capacity. When full-charge capacity exceeds design capacity, the app warns the user; RBMS saves 100% and the label prints 100%. The original report remains unchanged. This behavior requires the corresponding RBMS backend update.

The first step refreshes the operating system's detected battery count approximately every three seconds. On Windows this uses `Win32_Battery`; on Linux it reads the `type` and `present` values under `/sys/class/power_supply`. This workflow assumes the detected batteries are removable. It blocks generation if detection fails, reports zero or more than two batteries, or does not match the generated report. After generation, the batteries may be removed for serial scanning.

RBMS accepts one serial number and reads the first battery column per upload. The app uploads a separate copy of the complete report for each battery, placing that battery's column first. Temporary reports are removed when the next report is generated or the app closes.

## Development

Requires Node.js and pnpm.

```sh
pnpm install
pnpm dev
pnpm typecheck
pnpm test
pnpm build
```

## Portable builds

Build on the target operating system:

```sh
pnpm build:win
pnpm build:linux
```

The Windows command creates a portable `.exe`; the Linux command creates an AppImage. Outputs are written to `release/`.
The app icon uses `build/icon.png`, derived from the supplied `build/rb-logo.png`; it is included in portable builds and used for the application window.

## Releases and updates

Every push to `main` or `master` runs the Windows release workflow. It tests and builds the pushed commit, assigns version `1.0.<workflow run number>` (numbers can have gaps), and publishes a GitHub release containing `RBMS-Battery-Reporter.exe`. The version is embedded in the build; the workflow does not commit a version bump. The repository must allow GitHub Actions to write contents and releases. A failed publishing run may leave a draft release that must be inspected before retrying.

In the Windows portable app, use **Settings > App updates > Check for updates**. If a newer release is available, **Update now** downloads and verifies the release executable, then closes and restarts the app to replace the original file. The current RBMS session ends; complete any in-progress report first. The executable's directory must be writable and other copies using the same file must be closed. If replacement fails, an error identifies the original, backup, and downloaded files for recovery. Automatic installation is not supported in development, unpacked builds, or Linux AppImages. Releases are unsigned, so Windows may display security warnings.
