# Changelog

## 0.4.1

- Fix: when VS Code starts, voltage-only devices showed their voltage for a few seconds before the percentage. Nothing is shown until the battery curve is found, and the cached curves are read as soon as the extension starts.

## 0.4.0

- Voltage-only devices (0x1001, 0x1F20) show a percentage, from the battery curve G HUB uses for the device: read from a local G HUB installation, or downloaded from G HUB's update server once per G HUB release and cached (setting `logi.downloadBatteryCurves`). Devices without their own curve use the G Pro Wireless one. As in G HUB: near the end of a charge, where the voltage stops rising, the percentage follows G HUB's charging timer; the percentage only rises while charging and only falls while discharging; after the charger is plugged in the percentage on battery stays for 5 minutes; once the cable is plugged in or unplugged, the percentage shown does not fall while charging nor rise on battery past the one shown at that moment (after a restart the estimate is shown, as G HUB does); and the last percentage carries over a reconnect or a VS Code restart.
- Fix: voltage-only devices showed no `$(zap)` while charging.
- With no device with a battery connected, the status bar shows `Logi` instead of a plug icon.
- Fix: the mouse, headset, trackball, touchpad, microphone and speaker icons were drawn off-centre, with extra space on the right.
- The hover lists every connected Logitech device as G HUB's device list does: per device its name, then its connection (an icon and `USB`, `LIGHTSPEED`, `BOLT` or `UNIFYING`, with a bolt while charging) and its battery (an icon for the level and `73%`), with dividers between devices. Devices without a battery, such as a wired keyboard or a webcam, are in the hover but not in the status bar. Webcams get a camera icon, and devices of unknown type a circuit-board icon instead of a monitor.
- Only devices that are on and have a battery are listed. Inactive devices are no longer shown (unlike Options+), so a mouse plugged in to charge shows once instead of twice. Devices without a battery, such as a webcam, no longer show as a blank monitor icon.

## 0.3.0

- Extension icon.
- Fix: mouse, trackball, touchpad, headset, microphone and speaker icons were missing in 0.2.0 (VS Code rejected their ids).
- Status bar behaves like Logitech Options+: nothing shown until the first scan finishes; inactive devices stay listed with their icon only; "CONNECT YOUR DEVICE(S)" when there are none; Options+ battery wording in the tooltip; red background for critical and yellow for low batteries; devices ordered as in Options+.
- No manual refresh (as in Options+): the Refresh command is removed and values update from device events. Clicking the status bar opens the log.

## 0.2.0

- Battery percentage for devices with feature 0x1004 (unified battery).
- Every battery feature a device has is used (0x1000, 0x1004, 0x1001, 0x1F20); voltage-only devices are re-read every 60 s.
- Voltage from feature 0x1F20 (ADC measurement).
- Device type (keyboard, mouse, headset, …) from feature 0x0005 or the receiver's pairing record selects the icon.
- Status bar "Logi Status" in the style of logi-battery: device icon and battery value per device, a spinner while refreshing (click to refresh), last values with a spinner at startup, details in the tooltip.
- Supports VS Code 1.61 and later.

## 0.1.0

- First release: battery of Logitech HID++ devices (direct USB and behind
  Unifying, Bolt and Lightspeed receivers) in the status bar, on Windows and macOS.
