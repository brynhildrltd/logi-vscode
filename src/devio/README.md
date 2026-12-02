# devio

The device I/O layer. Class names, method names and field names follow the
structure of a typical HID++ host stack:

- **hardware/**: raw report transports, which know nothing about HID++.
  - `IHardwareBus` / `IHardwareDevice`: abstract bases that own the publishers.
  - `HardwareBus` / `HardwareDevice`: enumeration and one HID collection, through
    hidapi (node-hid) on Windows and macOS.
  - `CombinerBus` / `CombinerDevice`: the collections of one physical device,
    presented as a single device.
  - `UnifyingDevice`: a device paired to a receiver.
- **`Device`**: one HID++ endpoint: request/reply matching, software id,
  retries, quarantine, feature table.
- **`UnifyingBus`**: a receiver; both a `Device` and a bus of `UnifyingDevice`s.
- **`DeviceManager`**: turns hardware devices into `Device`s and `UnifyingBus`es.
- **features/**: one class per HID++ 2.0 feature, `FeatureXXXX<Name>`.

## Conventions

- Events use publish/subscribe. Each event type is an interface of callbacks
  nested in the class that publishes it (e.g. `IHardwareBus.PlugUnplug` with
  `onPlug` / `onUnplug`, `Device.Connect`, `Feature1004UnifiedBattery.BatteryStatus`).
  The publisher owns a `Publisher<…>`, and subscribers implement the callbacks.
- Concurrency: everything runs on Node's single event loop. Requests to one
  `Device` are serialized with a promise queue; there are no worker threads
  or executors.
