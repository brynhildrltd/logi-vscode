# Logi for VS Code

[![Marketplace](https://img.shields.io/visual-studio-marketplace/v/brynhildr.logi-vscode?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=brynhildr.logi-vscode)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/brynhildr.logi-vscode)](https://marketplace.visualstudio.com/items?itemName=brynhildr.logi-vscode)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/brynhildr.logi-vscode)](https://marketplace.visualstudio.com/items?itemName=brynhildr.logi-vscode&ssr=false#review-details)
[![CI](https://github.com/brynhildrltd/logi-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/brynhildrltd/logi-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/brynhildrltd/logi-vscode)](LICENSE)

Shows the battery of your Logitech devices in the VS Code status bar.

![Logi status bar item with its tooltip](media/screenshot.png)

The extension talks HID++ directly to the hardware. It does not need Logi
Options+ or G HUB, and it runs alongside them.

## What it shows

- One status bar item listing your Logitech devices, ordered and worded as in Logitech Options+:
  - a device-type icon and a percentage (`85%`), a level (`GOOD`) or a voltage (`3.91V`), depending on what the device reports;
  - `$(zap)` while charging; a yellow background when a battery is low, red when it is critical;
  - a device that is paired but switched off shows its icon only, and `INACTIVE` in the tooltip.
- Hover for one line per device. Values update by themselves from the devices.
- Click the item, or run **Logi: Show Log**, to open the protocol log. Set `logi.verboseLog` to log every report.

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
