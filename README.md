# Logi for VS Code

Shows the battery of your Logitech devices in the VS Code status bar.

The extension talks HID++ directly to the hardware. It does not need Logi
Options+ or G HUB, and it runs alongside them.

## What it shows

- One status bar entry per connected device that reports battery:
  - a percentage (`85%`), for devices with HID++ feature 0x1000;
  - a level (`CRITICAL`, `LOW`, `GOOD`, `FULL`), for devices with feature 0x1004;
  - a voltage (`3.91V`), for devices that only report voltage (feature 0x1001).
- `$(zap)` while charging; a warning background at critical level.
- Hover for the full list, including devices that are paired but switched off.
- Click the entry, or run **Logi: Refresh**, to rescan.
- **Logi: Show Log** opens the protocol log. Set `logi.verboseLog` to log every report.

Devices connected directly over USB, and devices behind a Unifying, Bolt or
Lightspeed receiver, are supported.

## Platforms

Windows and macOS: x64 and arm64.

## Development

```sh
npm install
npm run compile      # type-check, lint, bundle to dist/
```

Press F5 in VS Code to start an Extension Development Host.

- `SPEC.md` is the specification the implementation follows.
- `src/devio/README.md` explains how the code is organised.

## License

MIT. See [LICENSE](LICENSE).

Logitech, Logi, Unifying, Bolt and Lightspeed are trademarks of Logitech. This
project is not affiliated with or endorsed by Logitech.

## Third-party

Device icons (mouse, trackball, touchpad, headset, microphone, speaker) are from [Lucide](https://lucide.dev) (ISC licence, see `media/LUCIDE-LICENSE`).
