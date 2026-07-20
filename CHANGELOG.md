# Changelog

All notable changes to this project are documented here.
This project adheres to [Semantic Versioning](https://semver.org/).

## 1.0.2 — 2026-07-20

### Changed

- **Quieter logging for devices that are not always powered on.** A portable air conditioner spends
  most of its life switched off at the socket, while the reconnect backoff keeps retrying every
  30–60 s — which filled the Homebridge log with a warning for a completely normal state. Being
  unreachable is now reported **once per offline period at info level**, with a matching message when
  the device answers again; the repeated retries stay on debug. Genuine faults (wrong local key,
  protocol mismatch, decrypt failures) still warn every time, so real problems remain visible.

## 1.0.1 — 2026-06-26

- Releases are now built, signed, and published from GitHub Actions with **npm provenance** — a
  verifiable link between the published package and the exact source commit. No functional changes.

## 1.0.0 — 2026-06-26

First public release. Verified end-to-end on a real Klarstein Kraftwerk Smart 12K (Tuya protocol 3.3).

### Features

- Homebridge **dynamic platform** plugin for the Klarstein Kraftwerk Smart 12K and other Tuya-based
  portable air conditioners.
- **Two HomeKit presentations** per device (`presentation`):
  - **Heater Cooler** tile (Active, Cool/Auto, setpoint, current temp, fan-speed slider, swing).
  - **Thermostat** — a circular temperature dial with an **Off / Cool / Auto** mode dropdown.
- **Tuya Local** control over the LAN via `tuyapi` (no cloud), plus a **Mock** mode for
  hardware-free testing.
- Fully **configuration-driven datapoint mapping** (handles the canonical low-DP and the vendor
  high-DP schemes, including inverted fans), with a **discovery mode** and the
  `homebridge-klarstein-discover` **CLI**.
- Optional **Fan** tile — a 3-speed **air-flow** control whose on/off mirrors the AC power (it does
  not switch the AC off) and whose slider sets the fan speed in any mode.
- Optional **Dry-mode** switch.
- Robust transport: non-blocking HomeKit getters, background polling, automatic reconnect with
  backoff, and fire-and-forget writes (`shouldWaitForResponse: false`) for devices that apply a
  command but never echo it back.
- **Secret-safe logging**: local keys are never printed and device ids are masked.
