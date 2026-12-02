# Changelog

## 0.2.0

- Battery percentage for devices with feature 0x1004 (unified battery).
- Every battery feature a device has is used (0x1000, 0x1004, 0x1001, 0x1F20); voltage-only devices are re-read every 60 s.
- Voltage from feature 0x1F20 (ADC measurement).
- Device type (keyboard, mouse, headset, …) in the tooltip, from feature 0x0005 or the receiver's pairing record.
- Disconnected devices keep their last battery value in the tooltip.
- Status bar "Logi Status": device icon and battery value per device, a spinner while refreshing (click to refresh), details in the tooltip. Mouse, trackball, touchpad, headset, microphone and speaker icons from Lucide.
- Supports VS Code 1.61 and later.

## 0.1.0

- First release: battery of Logitech HID++ devices (direct USB and behind
  Unifying, Bolt and Lightspeed receivers) in the status bar, on Windows and macOS.
