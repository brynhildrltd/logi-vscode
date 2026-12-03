# logi-vscode: Specification

Status: **v1. Ready to implement, except the items listed in §9 (Open items), which must not be guessed.**

This document is self-contained. An implementer should not need any other context.

---

## 0. Ground rules for this spec

1. **Single source of truth.** Every protocol fact in §3 onward was obtained by disassembling
   Logitech's own HID++ implementation with Capstone. Each fact in *this spec* cites the virtual
   address (VA) in the analysed binary that proves it, so a reviewer can re-check it. These citations
   belong in the spec only, never in the source code (§2.1 rule 3a).
2. **Nothing from memory, web pages, Solaar, the Linux kernel or other third-party projects is
   used as a fact.** If something has not been confirmed by disassembly, it is listed under
   *Unresolved* and must **not** be implemented by guessing. Implementers who need an unresolved
   detail must stop and ask.
3. Statements under "Product requirements" (§1) are decisions from the project owner, not protocol facts.

### 0.1 Analysed binary

| Item | Value |
|---|---|
| File | `logioptionsplus_agent.exe` (Logi Options+ background agent, Windows x64) |
| Size | 68 391 064 bytes |
| Product | Logi Options+ 2.9.1013853 (branch `staging_2.9`, buildId 888215) |
| Obtained from | `logioptionsplus_installer_offline.exe` (Authenticode-valid, signer CN=Logitech Inc) → appended ZIP → `logioptionsplus.depot` |
| Image base | `0x140000000` (all VAs below are absolute) |
| Tooling | Capstone 5.0.7 (x86-64) + pefile, run via `uv`. MSVC RTTI was used to find class vtables. |

### 0.2 How the code is organised in the binary

These names come from RTTI type descriptors and logging strings in the binary.

- Namespace `devio`: the device I/O layer.
  - `devio::Device`: one HID++ endpoint. `devio::UnifyingBus` (a receiver) derives from the same base.
  - `devio::DeviceManager`: owns devices.
  - `devio::Feature`: base class of every HID++ 2.0 feature. Each feature `XXXX` is a class
    `FeatureXXXX<Name>`, with an interface `IIFeatureXXXX<Name>` whose vtable (at `this+184` / `this+0xB8`)
    holds the feature's public getters.
- Inside `devio::Feature`, two virtual helpers are used by every getter:
  - `[vtable+0x10]`: **send function N** with params and return the response parameter bytes, i.e. the
    payload after the 4-byte header, as a byte vector.
  - `[vtable+0x70]`: **feature version** (as reported by the device). Getters change their parsing based on it.

---

## 1. Product requirements

| # | Requirement |
|---|---|
| R1 | VS Code extension, id `brynhildr.logi-vscode` (`publisher: brynhildr`, `name: logi-vscode`), TypeScript, bundled with esbuild (scaffolded from the official `yo code` generator). |
| R2 | Shows battery level of connected Logitech devices in the VS Code status bar. |
| R3 | **Must not depend on Logi Options+ or G HUB.** It talks HID++ to the hardware itself. |
| R4 | Must coexist with Options+/G HUB running at the same time (see §3.4 for how the vendor agent itself handles a shared device). |
| R5 | Platforms: those supported by Logitech's official apps (Windows and macOS). The analysed binary is the Windows build; macOS-specific behaviour is **unresolved**. |
| R6 | Runs in the UI extension host (`"extensionKind": ["ui"]`), because HID devices are local to the user's machine. |

---

## 2. Architecture: a readable mirror of the vendor agent's `devio` layer

### 2.1 Principle

The TypeScript code is a **clean implementation** that reuses the agent's names and structure, as
recovered from MSVC RTTI and the agent's own log strings. Reusing what was found is cheaper than
designing from scratch, and it avoids drifting from the meaning of the original. The code also stays
readable to a human who looks at the original structure.

Rules:

1. **Same names.** A TS class or interface that corresponds to an agent class keeps its exact name
   (`Device`, `DeviceManager`, `DeviceRequest`, `UnifyingBus`, `UnifyingDevice`, `Feature`,
   `Feature1004UnifiedBattery`, `IIFeature1004UnifiedBattery`, …). Event types nest in the class that publishes them
   (`BatteryStatus@IIFeature1004UnifiedBattery` becomes `Feature1004UnifiedBattery.BatteryStatus`), and the
   agent's `II*` event interfaces are not mirrored separately. The two hardware abstractions are abstract base
   classes `IHardwareBus` / `IHardwareDevice` (events `IHardwareBus.PlugUnplug`, `IHardwareDevice.Read`, …).
   Publishers are `Publisher<T>` with `publish()`; subscribers implement the callbacks.
   Method names reuse the agent's method names where they are known (e.g. `GetBatteryLevelStatus`,
   `GetBatteryCapability`, `GetFeature`, `GetProtocolVersion`, `sendFeatureCommand`, `swid_with_update`),
   converted to the project's TS casing convention (camelCase methods, PascalCase types) without changing the words.
2. **Same variable and field names.** Fields and parameters reuse the names found in the agent's log
   format strings and protobuf schemas (e.g. `BatteryDischargeLevel`, `BatteryDischargeNextLevel`,
   `BatteryStatus`, `NumberOfLevels`, `Flags`, `NominalBatteryLife`, `BatteryCriticalLevel`, `featureId`,
   `index`, `engineering`, `hidden`, `obsolete`, `version`, `state_of_charge` → `stateOfCharge`,
   `charging_status` → `chargingStatus`), converted to camelCase only.
3. **Same relationships.** Inheritance and the Producer/Subscriber wiring follow the RTTI
   `BaseClassArray` (§2.2). Don't collapse layers for brevity.
3a. **No citations in code.** The source contains no VAs, no "derived from the agent" comments and no
   references to the binary. Comments explain what the code does, as in any clean implementation.
   Evidence lives only in this spec.
4. **Only mirror what is used.** Implement only the classes needed for battery reporting (§2.4).
   Anything else in the agent (DFU, lighting, gestures, Centurion, GATT, …) is out of scope. It should
   not be stubbed, just left out.
5. **Platform layer.** The agent's OS-specific classes (`Win32Bus`/`Win32Device` on Windows,
   `MacOSBus`/`MacOSDevice` on macOS) become one cross-platform pair, **`HardwareBus`/`HardwareDevice`**,
   implemented on `node-hid` (hidapi). This is the only renaming.
6. **Concurrency.** The agent's executors (`job_queue`, `safe_executor`, `weak_executor`, …) are *not*
   mirrored. Node's single event loop plus Promises replaces them. Document this once in
   `src/devio/README.md`.

### 2.2 Recovered structure (from RTTI)

The agent uses a uniform observer pattern: `Producer<E>` publishes event type `E`, and `Subscriber<E>`
consumes it. Event types are nested in the `II*` interface that defines them.

**Hardware layer** (raw transports; knows nothing about HID++):

| RTTI class | Bases / role (from RTTI) | Produces | Subscribes to |
|---|---|---|---|
| `Win32Bus` | `IHardwareBus`, `IIHardwareBus` | `IIHardwareBus.PlugUnplug` | — |
| `Win32Device` | `IHardwareDevice`, `IIHardwareDevice` | `IIHardwareDevice.{FastDisconnect, Connect, Read, Write}` | `IIHardwareDevice.Read`, `IITimer.TimerEvent` |
| `UnifyingDevice` | `IHardwareDevice`, `IIHardwareDevice` (a paired child behind a receiver) | `IIHardwareDevice.{FastDisconnect, Connect, Read, Write}` | — |
| `CombinerBus` / `CombinerDevice` | `IHardwareBus` / `IHardwareDevice` | `PlugUnplug` / `{FastDisconnect, Connect, Read, Write}` | `PlugUnplug` / `{Read, Write, FastDisconnect, Connect}` of other hardware devices |
| (also present, out of scope unless §6A requires them) | `AccessoryBus/Device`, `PairingBus/Device`, `GattBus/Device`, `WinRTBluetoothBus/Device`, `BluetoothMicrosoftBus/Device`, `AdapterDevice`, `CenturionTransport`, `CenturionPacketLayer`, `Centurion0003SubdevicePlain` | | |

**Protocol layer** (HID++):

| RTTI class | Bases / role (from RTTI) | Produces | Subscribes to |
|---|---|---|---|
| `DeviceManager` | `IDeviceManager`, `IIDeviceManager` | `IIDeviceManager.{ArrivalRemoval, ActiveChanged, ConfigChanged, UnreportedError, SentryEvent}` | `IIHardwareBus.PlugUnplug`, `IIDeviceManager.{ActiveChanged, ConfigChanged}`, `IITimer.TimerEvent`, `IIDevice.AttributeChange` |
| `Device` | `IDevice`, `IIDevice`. One HID++ endpoint on top of one hardware device. | `IIDevice.{Report, WriteReport, CommandMonitor, Connect, ConfigChange, AttributeChange}` | `IIHardwareDevice.{Read, Write, Connect, FastDisconnect}`, `IIDeviceManager.ActiveChanged`, **`IIFeature1D4BWirelessStatus.Report`**, `IITimer.TimerEvent`, `IIHardwareBus.PlugUnplug` |
| `UnifyingBus` | **`Device` + `IHardwareBus` + `IReceiver`**: a receiver is an HID++ `Device` that is also a bus whose children are `UnifyingDevice`s | everything `Device` produces, plus `PlugUnplug` and `IIReceiver.{BleProDiscovery, BleProPairing, DfuControlTimeout, LockingChange, RegisterZeroOverwritten}` | everything `Device` subscribes to, plus `IIReceiver.RegisterZeroOverwritten` |
| `ReceiverStub` | `IReceiver`, `IIReceiver` | the `IIReceiver` events | — |
| `DeviceRequest` | `IDeviceRequest`, `IRequestControl`. One in-flight HID++ request. | — | — |
| `Feature` | `IFeature`, `IIFeature`. Base of all HID++ 2.0 features. | `IIFeature.FeatureReport` | — |
| `FeatureXXXX<Name>` | `Feature` + `FeatureCreator<FeatureXXXX<Name>>` + `IFeatureXXXX<Name>` + `IIFeatureXXXX<Name>` | its own event, e.g. `IIFeature1004UnifiedBattery.BatteryStatus`, `IIFeature1000BatteryUnifiedLevelStatus.Report`, `IIFeature1001BatteryVoltage.Report`, `IIFeature0104BatterySOC.Event`, `IIFeature1F20ADCMeasurement.Report`, `IIFeature1D4BWirelessStatus.Report` | — |
| `Timer` | `ITimer`, `IITimer` | `IITimer.TimerEvent` | — |

The full dump is in `docs/rtti-devio-hierarchy.txt` (each class with its complete RTTI base list).

### 2.3 Source layout

```
src/
  extension.ts                    VS Code activate/deactivate; wires DeviceManager → status bar
  ui/StatusBar.ts                 rendering (§7); not a mirror
  devio/
    README.md                     naming conventions (§2.1) and the executor → event-loop substitution
    events.ts                     Publisher<T>, logging
    Timer.ts                      Timer / IITimer.TimerEvent
    hardware/
      IHardwareBus.ts             abstract base + PlugUnplug event
      IHardwareDevice.ts          abstract base + Read / Connect / FastDisconnect events
      HardwareBus.ts              node-hid enumeration + hot-plug       (platform layer, §2.1 rule 5)
      HardwareDevice.ts           node-hid open/read/write, one HID collection (platform layer, §2.1 rule 5)
      CombinerBus.ts, CombinerDevice.ts   the collections of one physical device as one device
      UnifyingDevice.ts           child endpoint behind a receiver
    Device.ts                     IIDevice + Device (send, reply matching, swId)  (§3)
    DeviceRequest.ts              one in-flight request                            (§3.3, §3.5)
    DeviceManager.ts              IIDeviceManager + DeviceManager                  (§3.4, §6, §6A)
    UnifyingBus.ts                extends Device; IHardwareBus + IReceiver         (§6)
    features/
      Feature.ts                  IIFeature + Feature (sendFeatureCommand, version) (§3.1)
      Feature0000Root.ts          (§4)
      Feature0001FeatureSet.ts    (§4)
      Feature0003FirmwareInfo.ts  model product ids and unit id (§5.6.3, §6A.5)
      Feature0005DeviceNameType.ts (§4)
      Feature1004UnifiedBattery.ts (§5.1)
      Feature1000BatteryUnifiedLevelStatus.ts (§5.2)
      Feature1001BatteryVoltage.ts (§5.3)
      Feature0104BatterySOC.ts    (§5.4)
      Feature1F20ADCMeasurement.ts (§5.5)
      Feature1D4BWirelessStatus.ts (§6A, if confirmed needed)
  battery/
    BatteryModel.ts               mirrors the agent's mapping of feature data → published Battery (§5.6);
                                  the published shape follows logi.protocol.wireless.Battery (§2.5)
    curves/                       not a mirror: G HUB power models for voltage-only devices (§5.6.3)
      Depot.ts                    G HUB update pipeline: HTTPS, depot container
      CurveCatalog.ts             finds a device's model: local G HUB, cache, pipeline
      PowerModel.ts               battery.xml: curves and charge time slots
      BatteryGauge.ts             voltage samples → the percentage G HUB shows
```

### 2.4 Scope of the mirror

In scope: everything needed to discover Logitech HID++ devices (direct and behind receivers), track
connect/disconnect, and read and receive battery state. Out of scope: every other feature class, DFU,
pairing UI, lighting, Bluetooth pairing and GATT, unless a §9 open item, once resolved, shows that battery
reporting on a supported connection type cannot work without it.

### 2.5 Published battery shape

The agent publishes battery state as protobuf message `logi.protocol.wireless.Battery`. Its schema was
read from the serialized `FileDescriptorProto` for `logi/protocol/wireless.proto` embedded in the agent
binary (decoded with a protobuf wire-format parser, not inferred):

```
message Battery {
  string  device_id      = 1;
  float   percentage     = 2;
  uint32  mileage        = 3;
  bool    charging       = 4;
  Power.Consumption consumption = 5;
  bool    simple_battery = 6;
  bool    critical_level = 7;
  Battery.Warning.Level level = 8;
  message Warning { string device_id = 1; float percentage = 2; uint64 time = 3; Level level = 4;
    enum Level { DEAD = 0; CRITICAL = 15; LOW = 30; GOOD = 50; GREAT = 90; FULL = 100; } }
}
message BatteryCache { float percentage = 1; google.protobuf.Timestamp time = 2; float millivolts = 3; bool is_charging = 4; }
```

`logi/protocol/devices.proto` (same method) defines `Device.BatteryStatus { uint32 state_of_charge = 1; ChargingStatus charging_status = 2; }`
with `enum ChargingStatus { INVALID_CHARGING_STATUS = 0; DISCHARGING = 1; CHARGING = 2; CHARGING_SLOW_RATE = 3; CHARGE_COMPLETE = 4; CHARGE_ERROR = 5; WIRELESS_CHARGING = 6; }`,
and `enum Device.Type { INVALID_TYPE = 0; KEYBOARD = 1; MOUSE = 2; HEADSET = 3; STEERING_WHEEL = 4; HID_DEVICE = 5; CHARGE_PAD = 6; SPEAKER = 7; CAMERA = 8; MICROPHONE = 9; RECEIVER = 10; NUMPAD = 11; REMOTE = 12; TOUCHPAD = 13; TRACKBALL = 14; ILLUMINATION_LIGHT = 15; VIRTUAL_DEVICE = 16; CONTEXTUAL_KEYS = 17; DIAL = 18; PRESENTER = 19; }`.

The extension's internal `BatteryModel` uses these field names and enums, so it stays comparable with
the agent. How raw HID++ values become these fields is §5.6.

---

## 3. HID++ transport (as implemented by the vendor agent)

### 3.1 Request packet layout: `devio::Feature::sendFeatureCommand` @ `0x140b19610`

| Byte | Value | Evidence |
|---|---|---|
| 0 | Report ID. Starts as `0x10`; becomes `0x13` when the device's transport type `[this+0xB4] == 5`. After the parameters are appended, a `0x10` packet whose total length is **> 7 bytes** is changed to `0x11`. | `0x140b19710–0x140b1971d` (`mov ecx,0x10; mov edx,0x13; cmp eax,5; cmove ecx,edx`); `0x140b1977c–0x140b1978f` (`cmp byte [rcx],0x10; …; cmp rax,7; jbe; mov byte [rcx],0x11`) |
| 1 | Device index. Written as `0xFF` at this layer. For devices behind a receiver it is replaced on write (§3.2.1). | `0x140b1972c` (`mov byte ptr [rax+1],0xff`) |
| 2 | Feature index (the per-device index of the feature, cached in the feature object at `+0x9C`) | `0x140b19730–0x140b1973c` |
| 3 | `(function << 4) | swId`. The function number is the low byte of the method argument, shifted left 4. swId is obtained from the transport via virtual call `[vt+0xB8]` (§3.4). | `0x140b19744–0x140b1975b` (`call [rax+0xb8]; movzx ecx,r15b; shl cl,4; or al,cl; mov [rcx+3],al`) |
| 4… | Function parameters, appended as given. | `0x140b19772` (`call 0x1409c0640`, vector insert of params) |

So a short report (`0x10`) is used when there are at most 3 parameter bytes; with more, the long report (`0x11`) is used.

#### 3.1.1 Protocol type enum

The field `[this+0xB4]` used above holds the device's protocol type. Its to-string function
(`0x140bc0aa0`) gives these names:

| Value | Name |
|---|---|
| 1 | `Combined` |
| 2 | `HID++1.0` |
| 3 | `HID++2.0` |
| 4 | `Centurion++` |
| 5 | `VLP` |

So the `0x13` report ID in §3.1 is used for **VLP** devices only. VLP and Centurion++ are out of scope
(§2.4); the extension implements HID++ 1.0 (receivers) and HID++ 2.0.

### 3.2 Device index substitution, report padding, write path

#### 3.2.1 Device index for devices behind a receiver

- `devio::UnifyingDevice::write` (`0x140be70d0`) overwrites packet byte 1 with **`slot + 1`**, where
  `slot` is the `UnifyingDevice` field `+0x1F0` (`0x140be7133–0x140be713d`). This replaces the `0xFF`
  written by `sendFeatureCommand`.
- `slot` is the constructor argument (`devio::UnifyingDevice::UnifyingDevice`, ctor `0x140be3900`, store
  at `0x140be3c40`; the pid is stored at `+0x1F4`, `0x140be3c47`). It is passed in by
  `devio::UnifyingBus::perform_arrival` (`0x140bbe600`, `0x140bbe863`), whose value is
  `index = byte1 − 1` of the receiver's `0x41` connection notification (§6).
- Write refusals: a packet shorter than 2 bytes fails with "write data too short" (`0x140be7109`); a
  write while the child is not connected (`[+0x200] == 0`) fails with "device not connected" (`0x140be720e`).
  Otherwise the packet is forwarded to the receiver's own HID interface (`0x140be726f`).
- Devices that are not behind a receiver (USB-wired, direct) keep device index `0xFF`.

#### 3.2.2 Report sizing on write: `devio::Win32Device::write` @ `0x140c3ba70`

1. An empty buffer fails with `WriteTooShort` (`0x140c3bcf3`).
2. The device keeps the list of **output report IDs and their sizes, taken from the HID descriptor
   of the opened interface** (log: "open report length for ID 0x%x now %d (%d bits)"). The write walks
   that list in order and picks the first report ID whose capacity fits the packet:
   `packetSize <= ((bits + 7) >> 3) + 1`.
3. The buffer is **resized to that report's full length, zero-padded**, and **byte 0 is overwritten with
   that report ID** (`0x140c3be30–0x140c3beb2`, memset at `0x1409d0a71–0x1409d0a79`).
4. If the resulting size is larger than the interface's output report length, the write fails with
   `WriteExceedsCollectionSize` (`0x140c3bf20–0x140c3bf5d`).
5. The bytes are written with `WriteFile` on the HID handle (`devio::Win32Device::do_write`
   `0x140c35ad0` → `0x140c35d25` → import stub `0x140c2a6a0`). `HidD_SetOutputReport` is not used.

**Implication for the extension:** the report ID and length that actually go out on the wire follow the
interface's HID descriptor, which the OS reports when the interface is opened. A packet built as `0x10`
can therefore leave as a longer report if the interface has no short report. The extension must size
writes the same way: choose the smallest output report of the opened interface that fits, zero-pad to
its length, and set byte 0 to its ID.

#### 3.2.3 Interface acceptance

See §6.1.

### 3.3 Response matching and HID++ error replies

#### 3.3.1 Input report pre-processing: `devio::Device::onReadHandler` @ `0x140b941d0`

1. Every incoming report is first **padded to 20 bytes** (`0x140b94283`).
2. If `byte2 ∈ {0x40, 0x41, 0x49, 0x4B}` the report is treated as a **HID++ 1.0 notification** (`0x140b942ca`); see §6.
3. `swid = byte3 & 0x0F` (`0x140b94369`).
4. If the feature index `byte2` is known on this device **and `swid == 0`**, the report is a
   **HID++ 2.0 feature event**. It goes to that feature with `fn = byte3 >> 4` and `payload = bytes[4…]`
   (`0x140b943c6–0x140b9445e`, dispatcher `0x140b18790`).

#### 3.3.2 Matching a reply to the pending request (`0x140be8150`)

A reply needs `length > 4`. Let `req` be the request packet and `resp` the incoming report:

| Reply kind | Match condition |
|---|---|
| HID++ 1.0 error (`resp[2] == 0x8F`) | `resp[1] == req[1]` (or `resp[1] == 0x00` when `req[1] == 0xFF`) **and** `resp[3] == req[2]` **and** `resp[4] == req[3]` |
| HID++ 2.0 error (`resp[2] == 0xFF`) | `resp[1] == req[1]` **and** `resp[3] == req[2]` **and** `resp[4] == req[3]` |
| Normal reply | `resp[1..3] == req[1..3]` (device index, feature index or sub-id, and `fn<<4|swid`), plus any extra "echo" positions the request registered (`[req+0x68..0x70]`): for each registered index `i`, `resp[i+4] == req[i+4]` |

The ping (§3.5.3) is the one request that registers an echo position.

When a normal reply is accepted it is stored with the **swId nibble of byte 3 cleared** (`set_response`,
`0x140be8ed0`, `0x140be912b`).

#### 3.3.3 Decoding errors (`0x140be87c0`)

An error reply needs `length >= 6`. The error code is `resp[5]`. Names (table at `0x140bc0540`):

| Code | HID++ 1.0 (`0x8F`) | HID++ 2.0 (`0xFF`) |
|---|---|---|
| 0 | `Hpp10Success` | `NoError` |
| 1 | `Hpp10InvalidSubid` | `Unknown` |
| 2 | `Hpp10InvalidAddress` | `InvalidArgument` |
| 3 | `Hpp10InvalidValue` | `OutOfRange` |
| 4 | `Hpp10ConnectFail` | `HwError` |
| 5 | `Hpp10TooManyDevices` | `NotAllowed` |
| 6 | `Hpp10AlreadyExists` | `InvalidFeatureIndex` |
| 7 | `Hpp10Busy` | `InvalidFunctionId` |
| 8 | `Hpp10UnknownDevice` | `Busy` |
| 9 | `Hpp10ResourceError` | `Unsupported` |
| 10 | `Hpp10RequestUnavailable` | — |
| 11 | `Hpp10InvalidParamValue` | — |
| 12 | `Hpp10WrongPinCode` | — |
| higher | `Hpp10UnknownError` | `UnknownError` |

#### 3.3.4 Reports from other software on the same device

The agent assumes other programs may talk to the same device at the same time and classifies their
traffic (classifier around `0x140b94ad8–0x140b94da8`; log strings quoted):

| Situation | Agent behaviour |
|---|---|
| A protocol-check reply (feature index 0, fn 1, `byte6 == 0`) carrying another program's swid: "Report is a protocol check response from other SW using swid 0x%x, ignoring" | ignored (`0x140b94ad8`) |
| A feature reply carrying another program's swid: "Report is a feature response from other SW using swid 0x%x" | not matched to our requests; still used to update the swId usage stamps (below) |
| A reply to an unknown feature index from another program's swid | ignored |
| A reply carrying **our** swid that matches none of our requests, and is not the late reply to our last failed command: "…unexpected command response with our swid 0x%x, so we will switch our swid, will ping" | swid-switch flags are set (`[+0x6E1]`, `[+0x9B0]`, `[+0x9B3]`, `0x140b94be3`), i.e. another program is using our swid, so we move (§3.4) |
| Same, but it matches our last failed command | ignored |

Every reply stamps `lastSeen[swid] = ++counter` (`[+0x940][swid] = ++[+0x958]`, `0x140b94c22`).

### 3.4 Software ID (swId) selection

| Fact | Evidence |
|---|---|
| A device's swId is the 32-bit field `Device+0x938`, returned by `Device` vtable slot `+0xB8` (`mov eax,[rcx+0x938]; ret`). | `0x140b9fe60` |
| In the Device constructor the field is initialised from the owning `DeviceManager`, via its vtable slot `+0x40`. | `0x140b61374–0x140b6137d` |
| `DeviceManager` slot `+0x40` returns `DeviceManager+0x484`. | `0x140b15aa0` |
| `DeviceManager` constructor: `+0x484 = (rand() % 5) + 10`, i.e. **a random swId in 10…14 (0x0A…0x0E)**. `rand` is the import `api-ms-win-crt-utility-l1-1-0.dll!rand` at IAT `0x142f196c8`. | `0x140b02e38–0x140b02e5c` |
| `DeviceManager` swId setter: takes the requested value `v` when `1 ≤ v ≤ 15` (`lea eax,[rdx-1]; cmp eax,0xe; jbe`); otherwise picks a new random `(rand() % 5) + 10`. | `0x140b15ab0–0x140b15ae8` |
| The agent changes swId at runtime (`devio::Device::swid_with_update`, log "changing swid from 0x%x to 0x%x"). When a switch is pending (§3.3.4), it picks **the swid in 1…15 with the smallest `lastSeen` stamp** (the one least recently seen on the wire) and stores it as the device's swid. | `0x140b9fe70 → 0x140ba0003`; string `0x1430860d0` |

**Consequence for this extension (design decision, not a protocol fact):** mirror the agent's mechanism
rather than hard-coding a value.
1. Start with a random swid in 10…14, as the agent does.
2. Keep `lastSeen[1..15]` stamps from every reply on the wire (§3.3.4).
3. When a reply carrying our swid matches none of our requests, switch with `swid_with_update` to the
   least recently seen swid in 1…15, then ping (§3.5.3).

This is how the vendor agent coexists with other HID++ software on a shared device. G HUB's own swid
behaviour is **unresolved** (its binary has not been analysed); the mechanism above copes with
whatever it uses.

### 3.5 Timeouts, retries, ping

#### 3.5.1 Per-device defaults (set in the `Device` constructor, `0x140b611e9`, `0x140b611f3`)

| Field | Default | Use |
|---|---|---|
| command timeout (`+0x7B4`) | **3000 ms** | wait for a reply (`0x140ba2f37`); setter `devio::Device::set_command_timeout` |
| `retries` (`+0x7B8`) | **9** | read at `0x140ba4ecb`; setter `Device::set_retries` (`0x140b9db10`) |
| `unresponsive_retries` (`+0x7A8`) | 2 | silent tries before quarantine (§6A.3) |
| `+0x7AC` | 0 | hardware-reset threshold; 0 = disabled |
| current quarantine (`+0x7D0`) | 60 s | doubles on each quarantine (§6A.3) |
| `+0x7D4` | 60 | `min(quarantine_period, 60)` |
| `quarantine_period` (`+0x7D8`) | 3600 s | cap for the quarantine backoff |

(`0x140b611d7–0x140b6121f`)

#### 3.5.2 Retry and failure handling

- Delay before retry number `attempt`: `rand() % 500 + (10 << attempt)` ms (`0x140ba467b`).
- On repeated failure (`0x140ba4127–0x140ba41bd`): a hardware reset happens if `+0x7AC != 0` and
  failures `>= +0x7AC` (disabled by default); the "silent" path is taken if failures `> +0x7A8` (2); the
  handles are closed if failures `> 1`.
- swid conflict is an internal error, `SwidConflict` (value `0x45`, `0x140ba2ad5`). After it, a
  7-byte flush packet with `byte3 = 0x10 | swid` is sent (`0x140ba2d89`).

#### 3.5.3 Ping

- `build_ping_request` (`0x140be7850`) builds the 7-byte short report
  `[0x10, 0xFF, 0x00, 0x10 | swid, 0x00, 0x00, ping]`, i.e. IRoot (feature index 0), function 1.
- `ping` is random in `0x10…0xFF` (`0x140b9bbc0`, called at `0x140ba4858`).
- For HID++ 2.0 (protocol 3) the ping byte is at packet byte 6 and is registered as echo position
  `2` (`0x140be7bed`), so the reply must carry the same ping byte at `resp[6]` (§3.3.2). For the other
  non-VLP protocols the ping byte is at packet byte 4 (`0x140be7d11`).

### 3.6 HID++ 1.0 register commands (`HPP10Command`)

All are 7-byte short reports: `[0x10, 0xFF, subId, register, p0, p1, p2]`.

| Agent name | Packet | Reply parsing |
|---|---|---|
| `read_receiver_connection_state` (`0x140c19740`) | `10 FF 81 02 00 00 00` (sub-id `0x81` = short-register read, register `0x02`) | (`0x140c0db90`) `resp[5]` = `connectedDevices`, `resp[6]` = `remainingSlots` |
| `set_receiver_connection_state` (`0x140c1b504`) | `10 FF 80 02 <arg> 00 00` (sub-id `0x80` = short-register write, register `0x02`) | — (the meaning of `<arg>` is in §6) |
| `short_register_bit_operation_async` (`0x140c1b9b4`) | reads `10 FF 81 <reg> 00 00 00`, then writes the register back with bits set and cleared (log "(%02x: set %02x %02x %02x clear %02x %02x %02x)") | — |
| `read_pairing_info` (`0x140c1929a`) | `10 FF 83 B5 <0x20 + n> 00 00` (sub-id `0x83` = long-register read, register `0xB5`) | §6 |
| `read_receiver_paired_device_name` (`0x140c19dda`) | `10 FF 83 B5 <p4> <p5> 00`, with `p4 = (flag ? 0x61 : 0x40) + index` | §6 |

Other `HPP10Command` methods exist (`open_lock`, `close_lock`, `ble_pro_*`, `enter_dfu`,
`read_unique_identifier_async`, …) but are out of scope.

### 3.7 Unresolved in §3

- The source of `n` in `read_pairing_info`, and of `flag` and `p5` in `read_receiver_paired_device_name`.
- Whether the output report list in §3.2.2 is ordered by ascending ID.

---

## 4. Feature discovery (IRoot 0x0000, FeatureSet 0x0001, DeviceName/Type 0x0005)

The function number goes into the high nibble of byte 3, as `(fn << 4) | swid` (`devio::Feature::send`, `0x140b18f84`).

### 4.1 `Feature0000Root` (always at feature index 0)

| Method | Request | Reply |
|---|---|---|
| `GetFeature(featureId)` (`0x14099c7e0`) | fn 0, params `[featureId >> 8, featureId & 0xFF]` | zero-padded to 3 bytes (decoder `0x1409a1103–0x1409a114f`): `index = r[0]`; `obsolete = r[1] bit 7`; `hidden = r[1] bit 6`; `engineering = r[1] bit 5`; `profile = r[1] bit 4` (only applied when a context flag is set); `version = r[2]` |
| `GetProtocolVersion` (`0x14099d590`) | fn 1, params `[0, 0, ping]` | at least 3 bytes: `protocol = r[0]`, `targetsw = r[1]`, `ping_received = r[2]` |

**A feature is absent when the reply's `index` byte is 0.** `Device::load_feature` (HID++ 2.0 lambda,
`0x140b7eeb8`) tests the index (`test ebx,ebx; je` at `0x140b7eebe`) and branches to "Device::load_feature(0x%04x)
failing with FeatureNotPresent because device says so" (`0x140b7f100–0x140b7f12d`); otherwise it creates the
feature at that index (`0x140b7f007`). A second `load_feature` lambda (`0x140b7e430`) makes the same check
(`0x140b7e49a`). `FeatureNotPresent` is error 0x1E (§4.4).

The ping of §3.5.3 is this `GetProtocolVersion` call. The reply must echo the ping byte.

### 4.2 `Feature0005DeviceNameType`

| Method | Request | Reply |
|---|---|---|
| `GetCount` (`0x1409bfc70`) | fn 0 | `count = r[0]` |
| name chunk (`0x1409bfdc0`) | fn 1, param `[charIndex]` | the raw reply payload is the next characters |
| `GetDeviceType` (`0x1409bff10`) | fn 2 | `type = r[0]` |

`GetDeviceName` (`0x1409c01b0`):
1. `count = GetCount()`.
2. `charIndex = 0`; repeat: fetch a chunk at `charIndex`, append it, `charIndex += chunk length`, until
   `charIndex >= count`. An empty chunk fails with `NameTruncated`.
3. Truncate to `count` characters, then cut at the first NUL.

The protobuf `Device.Type` values are (enum in the descriptor; display names in switch
`0x14155836d–0x14155844d`): 0 INVALID_TYPE, 1 KEYBOARD, 2 MOUSE, 3 HEADSET, 4 STEERING_WHEEL,
5 HID_DEVICE, 6 CHARGE_PAD, 7 SPEAKER, 8 CAMERA, 9 MICROPHONE, 10 RECEIVER, 11 NUMPAD, 12 REMOTE,
13 TOUCHPAD, 14 TRACKBALL, 15 ILLUMINATION_LIGHT, 16 VIRTUAL_DEVICE, 17 CONTEXTUAL_KEYS, 18 DIAL,
19 PRESENTER.

#### 4.2.1 Device type: `logi::devices::devio_helper::dev_type(shared_ptr<IDevice>) → logi::protocol::Device_Type` (`0x140e3b670`)

The name and signature come from RTTI of its lambdas (`.?AV?$_Ref_count_obj2@V<lambda_1>@?N@??dev_type@devio_helper@devices@logi@@SA?AW4Device_Type@4protocol@5@V?$shared_ptr@VIDevice@devio@@@std@@@Z@@std@@`).
The device type is decided by the first of these sources that applies:

1. **0x0005 present.** The agent looks the feature up as `IFeature0005DeviceNameType` (`0x140de5cd0`, a
   `dynamic_cast` from `IFeature`), calls `GetDeviceType` and maps the raw byte with
   `devio_helper::from_devio_device_type` (`0x140e3c320`, switch over 0..16, jump table `0x140e3c5b0`):

   | 0x0005 `type` | `Device.Type` |
   |---|---|
   | 0 | 1 KEYBOARD |
   | 3 | 2 MOUSE |
   | 4 | 13 TOUCHPAD |
   | 5 | 14 TRACKBALL |
   | 6 | 19 PRESENTER |
   | 7 | 10 RECEIVER |
   | 8 | 3 HEADSET |
   | 10 | 4 STEERING_WHEEL |
   | 14 | 7 SPEAKER |
   | 15 | 9 MICROPHONE |
   | 16 | 15 ILLUMINATION_LIGHT |
   | 1, 2, 9, 11, 12, 13, > 16 | 0 INVALID_TYPE, logged "Info::Type not implemented for devio type (0x%02x)!" |

2. **No 0x0005, device behind a Bolt receiver.** `Device` vtable slot `+0x1D8` (`0x140b90200`) is true when
   the hardware device's bus kind (`Device +0xD78`, copied in the `Device` constructor from
   `IHardwareDevice` slot `+0x68`; `UnifyingDevice` returns 1) equals 1, the device has a receiver
   (`Device::receiver()`, slot `+0x78`, sync wrapper of `receiver_async`), and that receiver's kind
   (IReceiver slot `+0x30`, `0x140bbe580`, §6.2) is 0 (Bolt). Then the agent calls
   `ble_pro_pairing_info_async` (slot `+0x1B0`) → `HPP10Command::ble_pro_read_pairing_info`
   (`0x140c15c70`): request `10 FF 83 B5 (0x51 + index) 00 00`, where `index` is the 0-based slot
   (`UnifyingDevice +0x1F0`; the HID++ device byte is `index + 1`). The reply, zero-padded to 20 bytes,
   is parsed by `0x140c0d600`: `BleProPairing::Info` field `+4` = byte 5 is the device kind.
3. **No 0x0005, otherwise (other receivers).** `pairing_info_async` (slot `+0x1B8`) →
   `HPP10Command::read_pairing_info` (`0x140c19250`): request `10 FF 83 B5 (0x20 + index) 00 00`. The reply,
   zero-padded to 20 bytes, is parsed by `0x140c0d950` into `PairingInfo`: `+0` = byte 11 (device kind),
   `+4` = byte 9, `+8` = `(byte7 << 8) | byte8`.

In cases 2 and 3 the device kind is mapped by `0x140e3bda0` (jump table `0x140e3bdf0`):

| Pairing device kind | `Device.Type` |
|---|---|
| 1 | 1 KEYBOARD |
| 2 | 2 MOUSE |
| 3 | 11 NUMPAD |
| 4 | 19 PRESENTER |
| 7 | 12 REMOTE |
| 8 | 14 TRACKBALL |
| 9, 10 | 13 TOUCHPAD |
| 13 | 18 DIAL |
| 0, 5, 6, 11, 12, > 13 | 0 INVALID_TYPE |

`from_devio_device_type` has three callers: `dev_type` (`0x140e3b721`), `0x140e3be30` (which stores the
result at `[r15 + 0x40]`, `0x140e3c1e1`) and `devio_interface::_init_interface` (`0x140f8e0f7`). The extension
uses these tables to choose the device icon, and shows a neutral icon for INVALID_TYPE.

### 4.3 `Feature0001FeatureSet`, `Feature0007DeviceFriendlyName`

Names only: `featureIndex`, `featureID`, `engineeringHidden`, `swHidden`, `obsolete`, `profile`, `version`
(0x0001); `nameLen`, `nameMaxLen`, `defaultNameLen`, `charIndex` (0x0007). Byte layouts are unresolved,
and neither feature is needed: the extension looks features up one by one with `GetFeature`.

### 4.4 devio error enum

The agent's error names (jump table `0x140bc08e0`), reused verbatim as the extension's error enum:

| # | Name | # | Name |
|---|---|---|---|
| 0 | Success | 20 | Hpp10WrongPinCode |
| 1 | Failure | 21 | Hpp10UnknownError |
| 2 | CommandResponseTooShort | 22 | NotHpp20 |
| 3 | CouldNotOpenDevice | 23 | PingDidNotMatch |
| 4 | NoResponse | 24 | NoFeatureSetFeature |
| 5 | NotConnected | 25 | WriteExceedsCollectionSize |
| 6 | CannotOpenHandleToDevice | 26 | CannotPerformBlockingWriteOnReadThread |
| 7 | InvalidDeviceHandle | 27 | CannotPerformWriteWithoutReadThreadRunning |
| 8 | Hpp10Success | 28 | DeviceRemoved |
| 9 | Hpp10InvalidSubid | 29 | NameTruncated |
| 10 | Hpp10InvalidAddress | 30 | FeatureNotPresent |
| 11 | Hpp10InvalidValue | 31 | DynamicLinkError |
| 12 | Hpp10ConnectFail | 32 | DevicePathEmpty |
| 13 | Hpp10TooManyDevices | 33 | FailedToOpenDevice |
| 14 | Hpp10AlreadyExists | 34 | CannotGetHidAttributes |
| 15 | Hpp10Busy | 35 | CannotGetPreparsedData |
| 16 | Hpp10UnknownDevice | 36 | CannotGetHidCaps |
| 17 | Hpp10ResourceError | 37 | NonVendorUsagePage |
| 18 | Hpp10RequestUnavailable | 38 | NotHidppUsageCode |
| 19 | Hpp10InvalidParamValue | 39 | WriteTimeout |

The HID++ 2.0 error-code names of §3.3.3 are kept separately (`Hpp20…`).

---

## 5. Battery features

The agent implements these battery-related HID++ 2.0 features (RTTI class names):
`Feature1004UnifiedBattery`, `Feature1000BatteryUnifiedLevelStatus` (also spelled `…LeveStatus`),
`Feature1001BatteryVoltage`, `Feature0104BatterySOC`, `Feature1F20ADCMeasurement`.

Notation: `resp[i]` is the i-th byte **after** the 4-byte HID++ header (i.e. packet byte `4+i`).
`ver` is the feature version from `[vt+0x70]`.

**Field names (O-14, closed: no further names exist in the binary).** The agent names getter outputs only for
0x1000 (log strings at `0x143056f40` and `0x143057020`: `BatteryDischargeLevel`, `BatteryDischargeNextLevel`,
`BatteryStatus`; `NumberOfLevels`, `Flags`, `NominalBatteryLife`, `BatteryCriticalLevel`). For 0x1004 and
0x1001 the only strings are the event names (`IFeature1004UnifiedBattery::BatteryStatus::onBatteryStatus`,
`IFeature1001BatteryVoltage::Report::OnBatteryInfoChange`), and the providers
(`feature_1004_unified_battery_status`, `feature_1001_battery_voltage`) log no field names. The published
names are the protobuf ones: `Device.BatteryStatus { state_of_charge, charging_status }` with
`ChargingStatus { INVALID_CHARGING_STATUS=0, DISCHARGING=1, CHARGING=2, CHARGING_SLOW_RATE=3,
CHARGE_COMPLETE=4, CHARGE_ERROR=5, WIRELESS_CHARGING=6 }`, `Device.Info.battery_discharge_level`, and
`BatteryCapabilities { rechargeable, stateOfCharge, showBatteryStatus, supportedLevels }`. No code references
the `BatteryCapabilities` key strings, so they are filled by descriptor-driven parsing of device data, not
from HID++ replies. The implementation uses neutral, descriptive names for the 0x1004/0x1001 raw fields
(for example `level`, `flags`, `chargingState`), and the protobuf names for the published `Battery` (§2.5).

### 5.1 Feature 0x1004 UnifiedBattery

Interface vtable `0x143057718` (slots 1–3 below).

#### 5.1.1 Function 0: capabilities. Getter @ `0x1409dce00`

- Request: function `0`, no parameters (`xor edx,edx` before `call [rax+0x10]` @ `0x1409dce51`).
- Minimum response length: `3` if `ver ≥ 3`, otherwise `2` (`cmp eax,3; sbb rcx,rcx; add rcx,3` @ `0x1409dce66–0x1409dce6c`; shorter → error).
- `resp[0]` → out param 1 (byte) @ `0x1409dcecf`.
- `resp[1]` → out param 2 (byte) @ `0x1409dceda`.
- `resp[2]` → out param 3 (u32) **only if `ver ≥ 3`**, else 0 @ `0x1409dcef5–0x1409dcf05`.
- Field names: unresolved (O-14). This function is not needed for the status bar.

#### 5.1.2 Function 1: status. Getter @ `0x1409dcf80`

- Request: function `1`, no parameters (`lea edx,[rbp+1]` @ `0x1409dcfd1`).
- Minimum response length by `ver`: `ver ≤ 3` → 4, `ver == 4` → 5, `ver ≥ 5` → 6 (switch @ `0x1409dcfe7–0x1409dd00b`).
- `resp[0]` → out1 (u32) @ `0x1409dd079`.
- `resp[1]` is a bitfield mapped to an enum value in out2; **the first set bit, testing from bit 0 upward, wins**:
  bit0 → 0, bit1 → 1, bit2 → 2, bit3 → 3; no bit set → out2 unchanged (@ `0x1409dd083–0x1409dd0ab`).
- `resp[2]` → out3 (u32) @ `0x1409dd0b6`.
- `resp[3]` → out4 (u32) @ `0x1409dd0ca`.
- `resp[4]` → out5 only if `ver ≥ 4`, else 0 @ `0x1409dd0e3–0x1409dd0f8`.
- `resp[5]` → out6 only if `ver ≥ 5`, else 0 @ `0x1409dd10d–0x1409dd127`.
- How the agent uses these values for display: §5.6.2 (out1 = `[0]`, out2 = level, out3 = `[2] & 7` where `1` means charging). Names: unresolved (O-14).

#### 5.1.3 Function 2. Method @ `0x1409dd1a0`

- Request: function `2`, no parameters (`lea edx,[rdi+2]` @ `0x1409dd1dd`). Only the success flag is returned; the response bytes are discarded.
- Meaning: unresolved; not needed.

#### 5.1.4 Event `IFeature1004UnifiedBattery::BatteryStatus::onBatteryStatus` @ `0x1409dd280`

- Accepted only for event (function) number **0** (`0x1409dd28a`); other events are ignored.
- Payload decoding:
  - `[0]`: passed through raw (this is the same position as getStatus `resp[0]`).
  - `[1]`: level index. bit0 → 0, else bit1 → 1, else bit2 → 2, **else 3** (`0x1409dd2ba–0x1409dd2de`).
    This differs from the getter (§5.1.2), which requires bit3 for 3 and otherwise leaves the value unset.
  - `[2] & 7`, `[3] & 7`, `[4] & 1`, `[5] & 1` (`0x1409dd2e2–0x1409dd31e`).
- Observers receive `([0], level, [2] & 7, [3] & 7, [4] & 1, [5] & 1)` in that order (thunk `0x1409ddaf0`).
- The same event type is `IIFeature1004UnifiedBattery::BatteryStatus` (RTTI).

### 5.2 Feature 0x1000 BatteryUnifiedLevelStatus

#### 5.2.1 Function 0: `GetBatteryLevelStatus`. Getter @ `0x1409da8b0`

- Request: function `0`, no params. Minimum response length **3** (`cmp rax,3` @ `0x1409da912`).
- Log string (`0x1409da9ac`): `GetBatteryLevelStatus(*BatteryDischargeLevel = %d, *BatteryDischargeNextLevel = %d, *BatteryStatus = %d)`, printed with `resp[0], resp[1], resp[2]` (@ `0x1409da995–0x1409da9a8`).
  - `resp[0]` = BatteryDischargeLevel
  - `resp[1]` = BatteryDischargeNextLevel
  - `resp[2]` = BatteryStatus
- How the agent uses these values: §5.6.1.

#### 5.2.2 Function 1: `GetBatteryCapability`. Getter @ `0x1409daa40`

- Request: function `1` (`mov edx,1` @ `0x1409daa95`), no params. Minimum response length **5** (`cmp rax,5` @ `0x1409daaae`).
- Log string (`0x1409dab7c`): `GetBatteryCapability(*NumberOfLevels = %d, *Flags = %d, *NominalBatteryLife = %d, *BatteryCriticalLevel = %d)` with values (@ `0x1409dab52–0x1409dab78`):
  - `resp[0]` = NumberOfLevels
  - `resp[1]` = Flags
  - `(resp[2] << 8) | resp[3]` = NominalBatteryLife (big-endian u16)
  - `resp[4]` = BatteryCriticalLevel

#### 5.2.3 Event `Feature1000BatteryUnifiedLeveStatus::Report::onBatteryLevelStatus` @ `0x1409dac10`

- The event number is **not** checked. The payload must be at least 3 bytes, otherwise it is rejected (`0x1409dac23`).
- Observers receive `(BatteryDischargeLevel = [0], BatteryDischargeNextLevel = [1], BatteryStatus = [2])`
  (thunk `0x1409db470`). This is the same layout as function 0 (§5.2.1).

### 5.3 Feature 0x1001 BatteryVoltage

#### 5.3.1 Function 0. Getter @ `0x1409dbc10`

- Request: function `0` (the call at `0x1409dbc52` uses `edi`, which is 0 here), no params. Minimum response length **3** (`cmp rax,3` @ `0x1409dbc66`).
- Decoded into a struct (@ `0x1409dbc6c–0x1409dbcad`):
  - `+2` (u16) = `(resp[0] << 8) | resp[1]`, a big-endian u16
  - `+4` (u8) = `resp[2] >> 7` (bit 7)
  - `+5` (u8) = `(resp[2] >> 4) & 1` (bit 4)
  - `+6` (u8) = `(resp[2] >> 3) & 1` (bit 3)
  - `+8` (u32) = `resp[2] & 7` (bits 0–2)
- How the agent uses these values: §5.6.3 (the u16 is millivolts, since it is multiplied by 0.001 to get volts; bit7 and bit4 select the curve branch; `low3 == 1` forces 100%). Names: unresolved (O-14).

#### 5.3.2 Function 1. Getter @ `0x1409dbd50`

- Request: function `1` (`lea edx,[rdi+1]`). Minimum response length **1**. Parsing: unresolved; not needed.

#### 5.3.3 Event `IFeature1001BatteryVoltage::Report::OnBatteryInfoChange` @ `0x1409dbe60`

- Event number **0** only. The payload must be at least **4** bytes (`0x1409dbe80`).
- Decoded exactly like function 0 (§5.3.1): `[0..1]` big-endian u16, then bit7, bit4, bit3 and `& 7` of
  `[2]` (`0x1409dbe9c–0x1409dbed2`). Observers receive the struct
  `{valid = 1, u16, bit7, bit4, bit3, low3}` (thunk `0x1409dc660`).

### 5.4 Feature 0x0104 BatterySOC

| Function | Agent name | Request | Reply decoding |
|---|---|---|---|
| 0 | `Feature0104BatterySOC::getBatteryStatus` → `IIFeature0104BatterySOC::BatteryStatus` | fn 0, no params (`0x140ac79ae`) | zero-padded to 3 bytes; `[0]`, `[1]`, `[2]` kept raw (decoder `0x140ac9fb0`) |
| 1 | `Feature0104BatterySOC::getVoltageInfo` → `IIFeature0104BatterySOC::VoltageInfo` | fn 1, no params (`0x140ac7bde`) | zero-padded to 8 bytes; four big-endian u16 at `[0..1]`, `[2..3]`, `[4..5]`, `[6..7]` (decoder `0x140ac9d90`) |
| event 0 | `Feature0104BatterySOC::onFeatureReport` → `IIFeature0104BatterySOC::Event::onBatteryStatusChange` | — | zero-padded to 3 bytes; `[0]`, `[1]`, `[2]` raw (`0x140ac7e5c–0x140ac7ec1`) |

The `logi::devices` layer has **no** provider class for 0x0104 (RTTI only has providers for
1000/1001/1004/1F20). Field meanings and how the agent uses 0x0104: **unresolved**. The extension must
not use 0x0104 until this is resolved.

### 5.5 Feature 0x1F20 ADCMeasurement (vtable `0x1430617a0`)

| Function | Getter | Request | Reply decoding |
|---|---|---|---|
| 0 | `0x140a25600` | one param byte; the argument must have its high nibble clear (`test bl,0xf0`) | ≥3 bytes: `[0..1]` big-endian u16; `[2]` bit0, bit1, bit2, bit3 each stored separately |
| 1 | `0x140a257a0` | no params | ≥1 byte: `[0]` |
| 2 | `0x140a258a0` | one param byte | reply not read |
| 3 | `0x140a259c0` | only if the feature version ≥ 4 | ≥2 bytes: `[0]`; if `[0] & 1` then also `[1] & 1` |
| 4 | `0x140a25af0` | only if the feature version ≥ 4, and only when arg1 == 1; params `[1, arg2]` | — |
| event 0 | `IFeature1F20ADCMeasurement::Report::onStatusChange` `0x140a25c50` | — | ≥4 bytes: `[0..1]` big-endian u16; `[2]` bit0, bit1, bit2, bit3 |

The provider `feature_1f20_adc_measurement` (`0x140ef2530`) was not analysed: **unresolved**.

### 5.6 From raw feature data to the published `Battery`

The agent's `logi::devices` layer holds one provider class per battery feature (`feature_1000_battery_level_status`,
`feature_1001_battery_voltage`, `feature_1004_unified_battery_status`, `feature_1f20_adc_measurement`).
These subscribe to the feature events and fill `logi.protocol.wireless.Battery` (§2.5). The C++
`Battery` field offsets were matched to field numbers via its serializer (`0x1420169b0`).

#### 5.6.1 Feature 0x1000 → `Battery` (`feature_1000_battery_level_status`, `0x141124410`)

| `Battery` field | Value |
|---|---|
| (nothing published) | if `BatteryStatus == 9` (`0x141124477`) |
| `percentage` | `BatteryDischargeLevel` (as a signed 16-bit value, converted to float) |
| `charging` | `(BatteryStatus & 3) != 0` |
| `simple_battery` | `true` |
| `critical_level` | `BatteryDischargeNextLevel == 0` |

(`0x1411244bf–0x1411244de`)

#### 5.6.2 Feature 0x1004 → `Battery` (`feature_1004_unified_battery_status`, `0x1411259d0`)

The thunk `0x1409ddaf0` calls the provider with `(stateOfCharge = [0], level, chargingStatus = [2] & 7,
[3] & 7, [4] & 1, [5] & 1)` (registers `edx`, `r8d`, `r9d`, then the stack).

| `Battery` field | Value |
|---|---|
| `percentage` | `(float) stateOfCharge` (`0x141125a77`) |
| `charging` | `chargingStatus == 1` (`0x141125a82`) |
| `simple_battery` | `true` |
| `critical_level` | `level == 0` |
| `level` | `level` 0 → 15, 1 → 30, 2 → 50, 3 → 100, otherwise 0 (`0x141125a97–0x141125ac9`); these are the `Warning.Level` values CRITICAL, LOW, GOOD and FULL |

Two paths fill it:
- **Event path** (`0x1411259d0`): nothing is published when **`stateOfCharge == 4`** (`0x141125a2d` compares
  the state-of-charge argument). After a publish the agent sends `/battery/%s/state` and `/battery/state/changed`
  (`0x141125b07`, `0x141125b72`). A low-battery notice record `battery/%s/warning_notification {time, value}` is
  refreshed when more than 86 400 s have passed or the state of charge changed (`0x141125c75–0x141125ced`), and
  `/low_battery/notify` is sent only if `stateOfCharge <= 30` (`0x141125cf2`). Notifications are out of scope.
- **GET path** (`/battery/%s/state`, `0x141125da0` → `0x141125490`): a live function-1 read (§5.1.2), mapped the
  same way, except that nothing is published when **`chargingStatus == 4`** (`0x141125518`).

The extension reproduces both conditions exactly as the code reads; their intent was not established.

#### 5.6.3 Feature 0x1001 → `Battery`: a voltage model driven by per-device data

- The provider `feature_1001_battery_voltage` (`0x140ef1620`) packs each sample as
  `{mV (u32), b4 = flag bit7, b5 = 1, b6 = ((flags & 7) == 1), b7 = flag bit4}` and hands it to a
  `battery_model` object (Qt signal/slot, `0x140e2ec90` → slot `0x140ed7260`).
- Conversion (`0x140ece810`):
  1. `V = mV * 0.001` (volts).
  2. If `b4 == 0`, or `b4 && b7`: take the "charging-curve" branch (`0x140ece880`, below).
  3. Otherwise: `pct = lookup(V)`. The lookup (`0x140ece910`) searches an ordered `map<float voltage, float percent>`
     for the **first key ≥ V** and returns its value. There is **no interpolation**.
  4. Then: if `b6`, `pct = 100.0`; else if `pct >= 100`, `pct = 99.0`.
- The charging branch (`0x140ece880`) computes `pct = (maxKey − r.y) / maxKey * 100` from a second
  curve (`maxKey` = the largest key of that curve).
- Timers: a 30 000 ms `QTimer` (`0x140ecea44`); a 60 000 ms interval (`0x140ecee80`, used at `0x140ed72e3`);
  a stable-state sampler (`0x140ecef60`) that averages samples before trusting a voltage.
- **The curves are not in the code.** `battery_model.cpp` (`logi::devices::get_time_soc_map`) loads them
  from **per-device XML** with these keys: `discharge`, `charging`, `charging_topping`,
  `charging_time_slots`, and attributes `format` (`ascending`/`descending`), `relaxation_threshold_voltage`,
  `stable_state_detection_voltage`, `stable_state_minimum_voltage_change`,
  `stable_state_check_period_in_minute`, `gap_fill_speed`, `average_voltage_sample_count`,
  `average_voltage_sample_period_in_second`, `equation_coefficiency`. `battery_power_block.cpp` adds
  `percent`, `power`, `nominal_voltage`, `default_unit` (`milliwatts`/`milliamps`), `milliseconds`,
  `proportionalTo`. No voltage table exists in `.rdata`.

**Options+'s curves cannot be extracted.** The per-device depots that hold them use container format
`0x20210506` (reader `0x141af7f68–0x141af7f78`): `u32le magic`, `u32le headerLen`, JSON header
`{"header-sha", "key-id"}`, then a body encrypted with **AES-GCM** ("IV must not be empty for AES-128-GCM"
`0x141afa744`, "Failed to initialize AES_GCM module." `0x141afa7aa`). Keys are looked up by `key-id` in
`logi::pipeline::keymaster`, which is filled by `keymaster_download_job` from Logitech's update pipeline
(`0x141ad9fc8`), and depots are RSA-signed (`depot_verifier_rsa`, `0x141adb390`). These are Logitech's
access-controlled data; the project does not decrypt them.

**G HUB publishes the same kind of model in the clear.** Logitech G HUB (2026.8, build 894860) keeps one
`battery.xml` power model per voltage-only device in that device's depot, and its depots are plain:

- **Pipeline** (`https://updates.ghub.logitechg.com`, S3 behind CloudFront, byte ranges supported; found from the
  strings `pipeline/v2/update`, `update.json`, `details.json` in `lghub_updater.exe`):
  `/pipeline/v2/update/ghub14/win/public/update.json` is the current build (`buildId`, `version`, ~200 bytes);
  `…/details.json` (~1.1 MB) lists every depot of that build as `{name, url: "/depots/<uuid>/<name>.depot", size, mac}`
  (788 depots, none with a cipher suite). A depot's uuid changes with its content.
- **Depot container** (magic `0x20170110`): `u32le magic`, `u32le indexLength`, JSON index `{"files": [{"name", "mode"}]}`,
  then each file in index order as `u32le length` + bytes. Single files inside may be access-controlled containers
  (magic `0x20210521`, `{"key-id", …}` + encrypted body): 65 of the 76 `core/data/devices/devices_*.json` device lists
  are; the project does not decrypt them and does not need them.
- **Power model** (`<powermodel vid pid>`; 55 files in 302 device depots, 23 distinct pids, none encrypted). The `pid` is
  one of the model's product ids, wireless or USB (G Pro Wireless `4079`, G915 `c33e`). Sections, rows in CDATA:
  - `<discharge format="default">`: `minutes, volts (closed-circuit), mWh drawn`; the remaining charge is
    `1 − mWh / total mWh`. Resampled at 1 % steps, the G Pro Wireless curve is the 100-entry table of Linux
    `hidpp20_map_battery_capacity` (mean difference 0.9 mV). `format="direct"` (G735): `volts, percent`.
  - `<charging format="default">`: `volts, percent`; the voltage stops rising at the constant-voltage phase (G Pro
    Wireless: 4.200 V from 68 % to 99 %). `format="charging_topping"`: an `<ascending>` section in that form and a
    `<descending>` constant-voltage section.
  - `<charging_time_slots stable_state_detection_voltage stable_state_minimum_voltage_change gap_fill_speed>` (G Pro
    Wireless: 4100, 3, 0.835): rows `minutes, percent` (1 → 66 … 88 → 99) for the constant-voltage phase.
  - Some models (PRO X Wireless mouse, G303 Wireless) have only `<capacity>` and power blocks, no curve.

**What G HUB shows** (G HUB 2026.8, G Pro Wireless charged from 2 % on its cable, 2026-12-02). G HUB saves
`battery/<device>/percentage = {isCharging, millivolts, percentage, time}` in `%LOCALAPPDATA%\LGHUB\settings.db`
(SQLite, one JSON blob; the key Options+ uses too, §6A.7) each time the percentage changes, and older versions of the
record stay in its write-ahead log for a while; 22 of them give this charge:
- **Plug-in:** 3 % (the charging curve at the last voltage on battery, 3559 mV) stays for 5 minutes
  (19:40:04 → 19:45:04). G HUB holds it: plugged in again at 71 % (22:12:53, 3932 mV), the mouse's voltage rose at
  once (4108 mV a minute later, 4147 mV at four).
- **Plug-in above the charging curve** (that 71 %; the charging curve gives 58 % at 4155 mV after the 5 minutes): the
  saved percentage follows the curve (60 % at 4162 mV, 62 % at 4166 mV, 63 % at 4175 mV, 22:19–22:21, as the gauge),
  but G HUB's device list kept showing 71 %; restarted, G HUB showed 60 %, the saved value. Unplugged later, where the
  discharge curve gives 99 % at the voltage just off the charger, the list kept the percentage it showed. On screen,
  then, the percentage does not fall while charging nor rise on battery past the one shown when the cable went in or
  out; the estimate G HUB saves does, and a restart shows the estimate.
- **Unplug** (20:56:56, after the time slots reached 96 %): 100 %, then the discharge curve a minute later (82 % at
  4002 mV), with no hold. On battery, 8 of 8 readings to 21:39 (82 % at 4002 mV … 73 % at 3944 mV) are the discharge
  curve interpolated and rounded (the curve is too dense to tell this from the next point rounded).
- **Charging curve:** 13 of 13 readings (3968 → 17 % … 4200 → 68 %) are the percentage of the first curve point at
  or above the voltage, without interpolation (interpolating is 1–2 % low); Options+'s lookup is the same (above).
- **Constant-voltage phase:** at 4.205 V the percentage keeps rising, 68 → 80 % in 15 minutes, as the time slots at
  two table minutes per minute from about 20:01:04 (a slot counting once its time has passed); a 1× or 1.5× clock fits
  none of the 7 readings. The phase began ~4 minutes after the voltage reached 4.200 V; the rule is not known
  (no voltages were logged between 19:57 and 20:03). `gap_fill_speed` had no visible effect.

**0x1001 flags** (byte 2; names from Linux `hidpp20_battery_map_status_voltage` and Solaar, which agree): bit 7 external
power; with it, bits 0–2: 0 charging, 1 full, 2 not charging; bit 3 fast charge, bit 4 slow charge, bit 5 critical.
Verified: a G Pro Wireless on its cable reports `0x80`. **0x1F20 flags** (Linux): `0x01` discharging, `0x03` charging,
`0x07` full, `0x0F` unknown.

**Extension mapping:**
1. **State:** 0x1001: charging when bit 7 and `low3 == 0`; full when bit 7 and `low3 == 1`; otherwise discharging.
   0x1F20: charging at `0x03`, full at `0x07`, otherwise discharging. `charging` is published only for charging.
2. **Curves** (`src/battery/curves/PowerModel.ts`): discharging → the discharge curve, interpolated linearly and
   rounded, as G HUB (above); charging → the charging curve (`<ascending>` for
   `charging_topping`), the percentage of the first point at or above the voltage, as G HUB; no charging curve → none.
   Points are merged per voltage (discharge: the mean; charging: the first, lowest percentage) and made non-decreasing.
3. **Percentage** (`src/battery/curves/BatteryGauge.ts`, one per physical device, keyed by 0x0003 model pid and unit id
   so that the receiver and cable interfaces share it):
   - full → 100 (as Options+); otherwise the curve's value, at most 99 (as Options+).
   - **Time slots**, while charging when the model has them: the phase begins once the voltage is at least the detection
     voltage and has risen less than the minimum change over the last ~3 minutes (a guess: it reproduces the ~4-minute
     wait above if the voltage crept from 4.200 to 4.205 V). From then the percentage is at least the slot whose time
     has passed, at two table minutes per minute. Replaying the charge above with that voltage path, the gauge equals
     G HUB at all 28 samples after the plug-in hold.
   - **Monotonic** (as Options+, §6A.7): while the state stays the same, the percentage only rises while charging and only
     falls while discharging.
   - **Plug-in** (discharging → charging): the percentage on battery stays for 5 minutes (G HUB); unplugged, the
     discharge curve applies at once.
   - **On screen** (G HUB's device list): after the state changes (plugged in or unplugged; not to or from full), the
     percentage shown is at least (charging) or at most (on battery) the one on screen at that moment, until the
     estimate passes it. The saved reading is the estimate, so a restart shows it (as G HUB after its restart); after
     a restart the saved reading counts as the one on screen.
   - **Saved reading** (VS Code `globalState`, `battery/<pid>-<unit id>`, G HUB's record): written when the percentage or
     state changes. When the device reappears (reconnect, the other interface, a restart) and the reading is under
     5 minutes old, the gauge continues from it, including the time slots' clock; otherwise it starts over.
   - While the model is looked up, no value is shown (the icon; `…` in the tooltip), as before the first reading, so
     the voltage does not flash before the percentage. Without a model, no percentage: the voltage is shown.
4. **Model lookup** (`src/battery/curves/CurveCatalog.ts`), once per device that has 0x1001 or 0x1F20, by the
   interface's pid and the model's pids on every transport (0x0003 `pid1..pid3`, §6A.5; a G Pro Wireless on its
   cable reports `4079, c088`). Sources in order: G HUB's installed depots (`%ProgramData%\LGHUB\depots\<build>\<depot>\`);
   the extension's cache (global storage `ghub/catalog.json` and `ghub/depots/<uuid>/<depot>/<file>`, mirroring the
   depot URL); the pipeline. The pipeline is asked for `update.json` at most once a day; when the build differs from
   the cached one, every device depot (all but core, applets, drivers, SDKs, firmware and string depots) is read for its
   power model files, so the requests do not depend on the user's devices (~1 s). A scan with failed depots keeps the old
   build id so that the next check retries. A device without a model gets the G Pro Wireless model (`4079`) as the
   general curve. Setting `logi.downloadBatteryCurves` (default on) allows the pipeline; offline, the cache is used.
   The installed depots and the cache are read at activation (local files only; the cached files in parallel, added in
   the catalog's order), not at the first lookup: at a VS Code start one lookup took 8 s while reading takes ~30 ms,
   the mouse answering 0x0003 in ~6 ms, so the time presumably went to the extension host, busy while VS Code starts
   (not confirmed). The log line of each lookup gives the time to read the ids and to find the model.

#### 5.6.4 Feature 0x1F20 → `Battery`

The provider `feature_1f20_adc_measurement` reads function 0 with argument 0 (`0x140ef2b60`, via the feature's
vtable `+8`) and emits `{u32 = word0, b4 = byte2, b5 = this+0x1d9, b6 = b5 ? byte4 : 0, b7 = 0}` into the same
`battery_helper` slot as 0x1001 (`0x140ed7260`; signal `0x140e2ecd0`). A failed read still emits zeros. So
0x1F20 is a second voltage source for the same voltage model (§5.6.3), with `word0` in the millivolt position.
**The extension treats `word0` as millivolts and handles it like 0x1001 (§5.6.3), with the 0x1F20 flags.**

#### 5.6.5 Several battery features on one device: no priority

`battery_manager` (constructor `0x14107f0a0`) tries every battery feature in turn and builds a provider for
**each one present**: 0x1000 (`0x14107f1fc`), 0x1004 (`0x14107f3e1`), 0x1001 (`0x14107f9a6`), 0x1F20
(`0x14107fcf4`), all pushed onto one vector (`+0x120`, `0x140ef34e0`). There is no exclusion. If 0x1001 or
0x1F20 is present (`0x14107f539–0x14107f570`), a `battery_helper` (`0x140ed4d50`) is created from the device's
`battery` resource, with a `battery_model` (§5.6.3). **The extension subscribes to every battery feature the
device has; the most recent report wins.** Which GET handler wins when both 0x1000 and 0x1004 register
`/battery/%s/state` is unresolved.

#### 5.6.6 Warning thresholds and notifications

`Battery.level` uses the `Warning.Level` values (§2.5). The notification rules (`battery_notify`,
`BatteryNotifyRule`) were not analysed and are out of scope for the status bar.

---

## 6. Interfaces, receivers and enumeration

### 6.1 Which HID interfaces are opened (`devio::Win32Device::open`)

1. **Vendor:** the VID and PID are parsed from the device path. The interface is accepted only if
   `VID == 0x046D` and `PID != 0` (`0x140c36e0c`, `0x140c37248–0x140c3727f`; errors "path contains a
   non-Logitech VID", `NotLogitechVendorId`). The attributes are then read with `HidD_GetAttributes`
   into `vid`, `pid` and `ver`.
2. **Caps:** `inReportLength`, `outReportLength`, `usagePage`, `usage` are read with `HidP_GetCaps`. If
   input and output report lengths differ, the interface is rejected ("mismatched input and output report sizes").
3. **Usage page `0xFF00`** (HID++): accepted for **usage `0x0001` or `0x0002`** only (`usage − 1 <= 1`).
   Any other usage fails with `NotHidppUsageCode` ("not a hidpp collection usage code")
   (`0x140c377d7–0x140c37918`).
4. **Usage page `0xFF43`** (VLP; out of scope, §3.1.1): `thisusage = usage & 0xFF` must be a single bit,
   `expected = usage >> 8` is a bit mask, and `thisusage & expected` must be non-zero. `thisusage == 0x08`
   sets `device_interface = NormalVLP`, `0x10` sets `ExtendedVLP` (enum: 1 `NotVLP`, 2 `NormalVLP`, 3 `ExtendedVLP`).
5. **Any other usage page** fails with `NonVendorUsagePage` (`0x140c38745–0x140c38764`).
6. Separately, a table of "centurion devices" can match an interface first ("matches centurion device");
   that path is out of scope.

**Extension rule:** open every HID interface with `vendorId == 0x046D`, `productId != 0`,
`usagePage == 0xFF00`, `usage ∈ {0x0001, 0x0002}`, whose input and output report lengths are equal. Write
sizing follows §3.2.2.

### 6.2 Receivers (`devio::UnifyingBus`)

- Receiver kind (`IReceiver` slot 6, `UnifyingBus` `0x140bbe580`), keyed by the receiver's own PID:

  | PID | Kind value | Label (consumer `0x140f22477–0x140f224d3`) |
  |---|---|---|
  | `0xC548`, `0xC546` | 0 | `"Bolt receiver"` |
  | `0xC52F`, `0xC534` | 2 | (falls through to `"Other"`) |
  | any other | 1 | `"Unifying receiver"` |

  The extension does not use these labels: its hover names the connection as G HUB does (`LIGHTSPEED`, §7).

- **Which interfaces become a `UnifyingBus`** (`DeviceManager::makeDevice`, `0x140b11e90`):
  1. Config item 6 "Unifying" (`DeviceManager +0x53c`) must be set and arg4 must be 0 (`0x140b11ef0–0x140b11eff`).
     The only caller, `onPlugHandler` (`0x140b131de`), passes 0. At startup the agent sets config items 0, 1, 6, 7
     and 9 (Bluetooth, Ble, Unifying, Usb, UnifyingBrb) to true (`0x1413edb10`); the ConfigItem names come
     from the to-string table at `0x140bc03f0`.
  2. The receiver's PID must be in this table (`0x140b11f05–0x140b1200c`), which also gives **`maxDevices`**:

     | PID | maxDevices | PID | maxDevices | PID | maxDevices |
     |---|---|---|---|---|---|
     | `C52B` | 6 | `C53D` | 1 | `C545` | 2 |
     | `C52F` | 2 | `C53E` | 1 | `C546` | 6 |
     | `C534` | 2 | `C53F` | 1 | `C547` | 2 |
     | `C539` | 1 | `C540` | 1 | `C548` | 6 |
     | `C53A` | 7 | `C541` | 2 | `C54D` | 2 |
     | `C53B` | 1 | `C543` | 1 | | |

     On a match the agent logs "making a unifying bus" (`0x140b1201a`) and passes `maxDevices` to the
     `UnifyingBus` factory (`0x140bb7670`, `r9d`), which stores it at object field `+0x12D0` (`0x140bb231f`;
     read by `onRead` as `[r15 + 0x1050]` through the sub-object at `+0x280`). Any other PID: "making a device"
     (`0x140b122df`).
  3. Before `makeDevice`, `onPlugHandler` filters by the hardware device's bus kind (vtable `+0x68`,
     `0x140b12b3c–0x140b12bbe`): kind 1 needs "Unifying", kind 2 "Bluetooth", kind 3 "Ble"; kind 0 is accepted if
     `0xC500 <= PID <= 0xC5FF` and "Unifying" is set, otherwise it needs "Usb". A suppressed kind logs "ignoring
     suppressed device".

### 6.3 Enumerating the devices behind a receiver

The agent's sequence, using the `HPP10Command` packets of §3.6:

1. **Enable notifications:** `UnifyingBus::enable_receiver_notifications` does a register-0 bit
   operation with `set = (0x00, 0x01, 0x00)`, i.e. byte 1 bit 0 ("wireless notifications")
   (`0x140bb9c2f–0x140bb9c56`). When devices are configured the agent maintains `0x09` (bit 0 plus bit 3,
   "software present"), see §6A.3 step 7. **The extension sets `0x09`.**
2. **Count:** `read_receiver_connection_state` → `connectedDevices = r[5]`, `remainingSlots = r[6]`
   (log "there are %d devices connected to the Unifying receiver").
3. **Trigger arrival notifications:** after "===> Starting receiver enumeration...",
   `UnifyingBus::enumerate_devices_attempt` calls `set_receiver_connection_state(1)`, which sends
   `10 FF 80 02 02 00 00` (value × 2) (`0x140bb5934–0x140bb593f`, `0x140c1b589`). The receiver then sends a
   `0x41` notification for each paired device. These are handled exactly like live connections
   (§6A.3, `fake_device_arrival` in `perform_arrival`).
4. **Per-device data:** each `0x41` notification gives `index`, `pid`, `device_type`, `connected`. A
   `UnifyingDevice(index, pid)` child is created, and HID++ 2.0 requests to it use device index `index + 1`
   (§3.2.1). The device's name and battery are then read with HID++ 2.0 features (§4, §5) through that child.

Other receiver registers (pairing info `B5 20+n`, `B5 30+n`, names `B5 40+n` / `B5 60+n`) exist
(§3.6, `0x140bbb410`) but their reply layouts are unresolved. They are not needed: the name comes from
feature 0x0005 on the device itself.

### 6.4 Unresolved in §6

- The meaning of the value 2 of `protocol_type` (`byte3` of `0x41`/`0x40`). Its behaviour is established
  (§6A.3): a `0x41` with `byte3 == 2` is skipped (`0x140bbc130–0x140bbc145`), and a `0x40` is a disconnect only
  with `byte3 == 2` (`0x140bbc303–0x140bbc311`). The value is stored in `UnifyingDevice +0x1fc` (constructor
  `0x140be3c4e–0x140be3d53`) and never read again in devio.
- The name of receiver kind 2.

### 6.5 macOS

From the macOS agent (`MacOSBus` / `MacOSDevice`, over IOKit):
- Matching: vendor `0x046D` with usage page `0xFF00` usage 2, or usage page `0xFF43`.
- Open: `IOHIDDeviceOpen(device, 0)` (not seized), so other software keeps access.
- Input reports are delivered as received (no padding to 20 bytes); the reader pads as in §3.
- Writes are sized as on Windows (`0x10` up to 7 bytes, `0x11` up to 20, `0x12` up to 64) and sent as output
  reports with `IOHIDDeviceSetReport`, the report id byte included.
- Bluetooth devices and power (sleep/wake) callbacks have their own handling, which this extension does not need.

The extension reaches the same result through hidapi (`HIDAsync.open` with `nonExclusive: true`).

## 6A. Device lifecycle and connection changes

### 6A.1 OS hot-plug (`devio::Win32Bus`)

- A hidden window on its own thread (`Win32Bus::window_thread`, `0x140c04a90`) receives device
  notifications registered with `RegisterDeviceNotificationW` for the HID interface class GUID.
  `WindowProc` sends `WM_DEVICECHANGE` to `Win32Bus::processDeviceChange` (`0x140c01aa0`).
- Dispatch on `wParam` (`0x140c01b32–0x140c01b57`):

  | wParam | Name | Handling |
  |---|---|---|
  | `0x8000` | `DBT_DEVICEARRIVAL` | arrival |
  | `0x8002` | `DBT_DEVICEQUERYREMOVEFAILED` | arrival (same path) |
  | `0x8001` | `DBT_DEVICEQUERYREMOVE` | removal |
  | `0x8003` | `DBT_DEVICEREMOVEPENDING` | removal |
  | `0x8004` | `DBT_DEVICEREMOVECOMPLETE` | removal |

- **Arrival** (`0x140c022a0–0x140c0274d`): interface notifications only, with a matching class GUID.
  It logs "-hid- arrive HID interface, path=%s", runs a path filter (`0x140c01210`), then produces
  `Win32Bus::PlugUnplug::onPlug`. The filter ignores one class of paths (internal class 3) unless the
  path contains `_pid&b901_`; the meaning of class 3 is **unresolved**.
- **Removal** (`0x140c01baf–0x140c020ad`): a handle notification closes that handle; an interface
  notification with a matching GUID produces `Win32Bus::PlugUnplug::onUnplug` ("-hid- remove HID interface, path=%s").
- **Sleep and resume:** `WM_POWERBROADCAST` with `PBT_APMSUSPEND` (4) or `PBT_APMRESUMEAUTOMATIC` (0x12)
  produces `PlugUnplug::onPowerChange(standBy = (wParam == 4))`. It is consumed by
  `DeviceManager::onPowerChange` and `CombinerBus::onPowerChange`.

**Extension mapping (`HardwareBus`, §2.1 rule 5):** `node-hid` has no hot-plug events.
`HardwareBus` must produce the same `onPlug`/`onUnplug` events by re-enumerating interfaces and diffing
the paths. When to re-enumerate is a product decision (§7); the agent's own trigger is the OS notification.

### 6A.2 Combining the HID collections of one USB device (`devio::CombinerBus`, `CombinerDevice`)

On Windows one physical device shows up as several HID collections. The agent combines them before
announcing a device:

- Each `Win32Device` reports which piece it is (`0x140c3b7b0`), from the usage page and usage matched
  when it was opened (`Win32Device::open` log "matched page 0x%04x usage 0x%04x", `0x140c37732–0x140c37793`):

  | Usage page | Usage | Piece bit |
  |---|---|---|
  | `0xFF03` | `0x0002` | 4 |
  | `0xFF00` | `0x0001` | 2 |
  | any other | — | 1 |

  This only applies when two internal flags are set (`[+0x35C] == 2` and `[+0x58C] == 1`). Otherwise
  every collection is a complete device on its own.
- The expected mask is `7` (all three pieces) under the same flag, else `1` (`0x140c36230`).
- `CombinerBus` collects the pieces and produces `onPlug` once the mask is complete ("adding a piece
  finished a device to completion"). On unplug of any piece it produces `onUnplug` for the combined
  device ("producing unPlug event for combined device").
- What sets the two flags (`Win32Device::open`, `0x140c36fd6–0x140c377d1`):
  - `[+0x35C]` is 1 from the constructor (`0x140c2f210`). It becomes 2 only when the opened collection
    matches an entry of the **Centurion device table**. That table is held by the owning `Win32Bus`
    (`+0x270`), copied in the `Win32Bus` constructor from `DeviceManager` vtable slot `+0x78`
    (`0x140b107a0` → `0x140baa4b0`, a vector of 0x48-byte entries). An entry matches when
    `entry[+0] == 0`, `entry[+0xC]` (VID) is 0 or equal, `entry[+0x10]` (PID) is 0 or equal, and
    `entry[+0x14]`/`entry[+0x18]` equal the collection's usage page and usage. Logs: "centurion device
    can have pid 0x%04x", "matched page 0x%04x usage 0x%04x", "matches centurion device".
  - On a match the whole entry is copied to `[+0x548 … +0x58C]`, so `[+0x58C]` is `entry[+0x44]`. With
    `[+0x58C] == 1` the agent names the collections "Avnera AvServe collection" (`FF00`/`1`),
    "Avnera mac event collection" (`FF03`/`2`) and "Avnera Centurion collection" (`FF03`/`1` with input
    report length > 20) (`0x140c38297–0x140c38324`).
  - Entries are only added at run time by `DeviceManager::config_add_centurion_device` (vtable slot
    `+0x70`, `0x140b10500`, also exposed as `CDevio::config_add_centurion_device`, `0x1409968d0`). The caller
    found is `Feature0003CentPPBridge::announceDeviceChanges` ("Adding remote Centurion device of 0x%04x
    to manager", `0x140aaf96c`). There is no static PID list in the binary.

  Combining therefore only applies to Centurion (Avnera audio) devices that the agent has learned about.

**Extension behaviour (platform requirement, verified on hardware):** with hidapi on Windows, the short
(`0x10`, usage 1) and long (`0x11`, usage 2) HID++ reports of one receiver or device are separate collections
with separate paths (`…&col01#…&0000#{guid}`, `…&col02#…&0001#{guid}`). Replies to a short request arrive as long
reports on the other collection. The extension's `CombinerBus` therefore groups the HID++ collections of one
physical device (same path with the `&colNN` part and the collection suffix removed) into one
`CombinerDevice`: reads from all collections are merged, and each write goes out as the smallest output report
that fits (§3.2.2), on the collection that accepts that report id (learned by trying, since hidapi exposes no
report descriptor). On macOS all collections share one path, so the group has a single member.

### 6A.3 Wireless device turning on or off behind a receiver (`devio::UnifyingBus`, `UnifyingDevice`)

1. **Connection notification** (`UnifyingBus::onRead`, `0x140bbc130`): report with `byte2 == 0x41`,
   `byte3 != 2`, and `1 <= byte1 <= maxDevices` (bus field `+0x1050`):
   - `index = byte1 - 1`
   - `protocol_type = byte3`
   - `device_type = byte4 & 0x0F`
   - `connected = ((byte4 >> 6) & 1) == 0`
   - `pid = byte5 | (byte6 << 8)`

   It logs "connect(index = %d, pid=0x%04x, connected=%d)" and calls
   `perform_arrival(index, pid, device_type, protocol_type, connected, fake_device_arrival)`.
2. **Disconnection notification:** `byte2 == 0x40` with `byte3 == 2` logs "disconnect(index = %d)" and
   disconnects that index.
3. **`perform_arrival`** (`0x140bbe600`): if a child exists at `index` with a different pid ("pid changed
   from 0x%04x to 0x%04x"), it is disconnected and removed. If there is no child, a `UnifyingDevice(index, pid)`
   is created and added. Then `perform_connect` or `perform_disconnect` runs according to `connected`.
4. **Child state** (`UnifyingDevice`): `connected` (`+0x200`) and `disconnectedSinceLastWrite` (`+0x201`).
   - `onConnect` sets `connected = true` and produces `Connect::onConnect` (`0x140be6490`).
   - `processDisconnect` sets `connected = false` and `disconnectedSinceLastWrite = true`, then produces
     `FastDisconnect::onFastDisconnect` followed by `Connect::onDisconnect` (`0x140be66b0`).
   - A write while disconnected fails with "device not connected"; a successful write clears
     `disconnectedSinceLastWrite` (`0x140be7201–0x140be725a`).
   - After a request timeout, `verify_connection_following_timeout` returns false exactly when
     `disconnectedSinceLastWrite` is set, i.e. the device went away since the write (`0x140be7030`).
5. **Implicit reconnect:** if a child marked disconnected sends any report (`byte1 != 0xFF`, `byte2` not
   `0x40`/`0x41`), the report is delivered and the child is connected ("…was in disconnected state but is
   sending reports. Firing connected event."). An `0x8F` error from a disconnected child is ignored instead
   (`0x140bbdb6d–0x140bbdc95`).
6. **Unresponsive devices: quarantine** (`Device::wt_process_request_with_retry`, `0x140ba5761–0x140ba5948`):
   - After more than `unresponsive_retries` (2) silent tries ("device was silent for %d tries"), and if
     `quarantine_period != 0`:
     - produce `Device::Connect::onUnresponsive` once;
     - quarantine for the current period (start 60 s), then double it up to `quarantine_period` (3600 s);
     - while quarantined, requests fail immediately with `NoResponse`;
     - when the quarantine timer fires, produce `onUnresponsiveTimeout`.
   - `Device::send` also fails at once with `NotConnected` after a fast-disconnect for uncached
     requests (`m_fast_disconnected`, `0x140b9c99b`).
7. **Receiver register 0 guard:** if another program overwrites receiver register `0x00` (seen as a report
   `[1] == 0xFF, [2] == 0x80, [3] == 0x00`), the agent produces `IReceiver::RegisterZeroOverwritten` and
   restores the bits by read-modify-write (`short_register_bit_operation_async(reg = 0x00, set = (0x00, X, 0x00))`,
   handler `0x140bbdd80`):
   - `X = 0x09` when devices are configured ("restoring software present and wireless notifications bits");
   - `X = 0x01` otherwise ("restoring only wireless notifications bit").

   So register 0 byte 1 bit 0 is named "wireless notifications" and bit 3 "software present", from the
   agent's own log strings. The extension sets the same bits (`0x09`) when it starts using a receiver, and
   restores them the same way.

### 6A.4 Feature 0x1D4B WirelessStatus (`Feature1D4BWirelessStatus`)

- Event `Report::onWirelessStatusEvent` (`0x140a208e0`): payload of at least 3 bytes,
  `reconnect = (p[0] == 1)`, `config_needed = (p[1] == 1)`, `powerswitch = (p[2] == 1)`.
- `Device::onWirelessStatusEvent` (`0x140b95690–0x140b95c05`):
  - ignored if the device isn't connected;
  - if `!config_needed`, nothing happens;
  - otherwise the agent checks whether the device lost its settings, and if so produces `onDisconnect`
    followed by `onConnect`, i.e. it treats the device as freshly connected.
- The event number that 0x1D4B accepts is filtered in the base class: **unresolved**.

### 6A.5 Same physical device on several transports

Established names only:
- Feature 0x0003 `GetEntityCount(*count, *unitId, *transport, pid1, pid2, pid3, extendedModelId, capabilities)` provides a `unitId`.
- The device layer keeps one logical device with several interfaces
  (`device_base::add_interface`, "New Interface added to %s (%s %s) with id of %s"; `known_device_unitids`).

What is established:
- Each interface is described by a `Device.Interface.Data` message. Object offsets come from its parser
  (`0x141ece5f0`): `type` (Interface.Type) `+0x70`, `id` `+0x28`, `pid` `+0x74`, `model_id` `+0x78`,
  `extended_model` `+0x7C`, `serial_number` `+0x30`, `path` `+0x38`, `container_id` `+0x40`,
  `device_type` `+0x80`, `device_name` `+0x48`, `connection_type` `+0x88`, `host_channel` `+0x8C`,
  `has_onboard_mode` `+0x90`, `hashed_serial_number` `+0x60`, `udid` `+0x68`.
- `device_manager_impl::on_interface_arrival` (`0x140ea01c0`) walks **every existing device** (the map at
  `device_manager_impl +0xC0`) and calls `device_base::add_interface(interface, false)` (`0x140e00f50`) on
  each one (`0x140ea1113–0x140ea11d3`). The first device that returns true owns the interface. If none
  accepts it, a new device is created (`device_base::init`, `0x140ea2861`).
- Inside `add_interface` the key is `{Data.type, Data.id}` (`0x140e017e0–0x140e01801`). It is checked by
  `0x140df3350`; on false, `add_interface` takes the reject path (`0x140e01856` → `0x140e03384`).
  `0x140df3350` looks the key up in the device's map at `device_base +0x280`. If the key is known and both
  the device's stored string (`device_base +0x498`) and the incoming `Data.udid` are non-empty, they must
  be equal, otherwise the interface is rejected (`0x140df33c3–0x140df3428`).
- `devio_helper::unit_id` (`0x140e3ea50`) reads the unit id through `IFeature0003FirmwareInfo`
  (`dynamic_cast` at `0x140e3eace`) and is called while an interface is initialised
  (`devio_interface::_init_interface`, `0x140f8d11e`; log "Decoded unit id from unique id: %#x").

**Interface identity** (`devio_interface::_init_interface`, `0x140f8bab0`):
- `Data.id` = `"046d_"` + `%04x` of the devio pid (`0x140e3dea0`: pid from `devio::Device +0xdb0` via vtable `+0xa0`,
  `"%04x"` at `0x140e3df19`, prefix at `0x140e3df7a`); `Data.type` = 1 (DEVIO, `0x140f8c178`). For a device behind a
  receiver the devio pid is the wireless pid from the `0x41` notification, bytes 5–6 (`UnifyingBus::onRead`
  `0x140bbc197–0x140bbc1a2` → `UnifyingDevice +0x1f4`, `0x140be3c47` → `devio::Device +0xdb0`, `0x140b61773`).
- Feature 0x0003 function 0 (decoder `0x1409b7df0`, reply zero-padded to 16 bytes): `entityCount = [0]`,
  `unitId = BE32 [1..4]`, `transport = BE16 [5..6]`, `pid1/pid2/pid3 = BE16 [7..8] / [9..10] / [11..12]`,
  `extendedModelId = [13]`, `capabilities = [14]`; `unitId` is forced to 0 for pid `0xB342` and `0xB362` (`0x1409b7f54`).
  Function 2 (`0x1409aa5e0`) returns the serial number: at least 12 bytes, printable characters only (`0x1409bd900`).
- `Data.serial_number` = decimal `unitId` (`0x140f8cafa`). `Data.udid` = the serial number if it is non-empty
  (`0x140f8c9da`), else decimal `unitId` if non-zero, else empty (`0x140f8ca5d`). The device's udid (`device_base +0x498`) is
  set from the first interface that has one (`devio_helper::get_udid`, `0x140e3d8f0`; `0x140e006ef–0x140e0073c`).

**Accept rule** (`0x140df3350`; `add_interface` rejects on false):
1. `{type, id}` must be one of the device's supported interfaces (map `+0x280`), else reject (`0x140df33bd`). That map holds every
   interface of every mode of the device's `devices_support.Device.Support` entry (`0x140e047c0`), found by
   `0x140e56c70` in the supported-devices list (`device_manager_impl::read_supported_devices_file`, `0x140ea3a00`; JSON,
   `pipeline://logioptionsplus/data/devices.json`). Each mode lists one interface per transport, e.g. MX Master 3:
   `046d_4082` and `046d_b023`. An interface missing from the list gets a "fake supported device" with only its own key
   (`0x140ea1e60`, `0x140ea2152`).
2. If the device udid and the interface udid are both non-empty they must be equal (`0x140df3415–0x140df3421`).
3. If no interface is attached yet, accept (`0x140df342e`). Otherwise compare with each attached interface
   (`0x140e039b0`): same type and both `serial_number` non-empty → they must be equal; else `container_id`; else
   `device_name`; a difference rejects (`0x140df35ec`).
4. Accept.

`known_device_unitids` is only used for notifications (`0x140df7320`) and takes no part in matching.

**State and battery of a device with several interfaces** (`on_state_check`, `0x140e145e0`): each mode's state is the
minimum of its interfaces' states, a missing interface counting as PRESENT; the device state is the maximum over modes. So
one ACTIVE transport makes the device ACTIVE. Battery providers run only on started interfaces (§6A.7), so the live battery
comes from an active interface.

**The supported-devices list is Logitech's data.** Only `devices_initial.json` ships in plain text (118 models, none of them
Lightspeed/PRO devices); the current lists (`device(s)_*.json`, magic `0x20210521`) are encrypted like the depots of §5.6.3.

Feature 0x0003 `pid1..pid3` are the model's product ids on each transport, the same `046d_<pid>` keys the list holds.
Verified on hardware: PRO X 2 in a Lightspeed slot (`40a9`) reports `40a9, c09b` (`c09b` = its USB cable pid); PRO X TKL in a
slot (`40b0`) reports `b382, 40b0, c352` (`c352` = its USB pid). They could stand in for the encrypted list in rule 1.

**Extension design.** The extension does not merge interfaces: each (interface, device index) is its own entry. It lists
only ACTIVE devices (§7), and a device that moves to another transport drops the first one, so it is not shown twice.
Verified on hardware: plugging the cable into a G Pro Wireless in a Lightspeed slot (`4079`) reports the slot disconnected
(`0x41`, link not established) and the USB interface (`c088`) arrives 0.4 s later.

### 6A.6 Easy-switch (host change)

Names only (0x1814 `GetHostInfo(*nbHost, *currHost, *flags)`, `SetCurrentHost`, events `ChangeHost::onChangeHostRequested`,
`CookieChange::onCookieChange`; 0x1815 `GetFeatureInfos`, `GetHostInfos`, …). Byte layouts are unresolved.
For the status bar, a device that switches to another host is seen as a disconnect (§6A.3), which is enough.

### 6A.7 Battery after reconnect, polling and caching

- **Activation on connect:** `device_base::on_interface_state_update` / `add_interface` → `_request_state_check`
  (`0x140dfd470`) → `on_state_check` (`0x140e145e0`, "Starting interface…") → `device_interface::start`
  (`0x140e2cf20`) → `_start` (`0x140e27040`) → `devio_interface::_on_start` (`0x140f902e0`), which activates the
  battery providers (`0x140f90597`, vtable `+0x58` on each). Disconnect runs the reverse chain through
  `devio_base_interface::on_disconnect` → `_check_ready` (`0x140e40d90`) → `_stop` → `_on_stop` (`0x140f90840`),
  which deactivates them (vtable `+0x60`).
- **On activation:** 0x1000 and 0x1004 only subscribe (`0x141098c20`) and are read live when the UI asks
  (`/battery/%s/state`, §5.6.2; 0x1000 `_current_battery` `0x141123b10`). 0x1001 subscribes and **reads at once**
  (`0x140ef1720`); 0x1F20 reads at once (`0x140ef3000`). Deactivation only unsubscribes.
- **Polling:** 0x1000 and 0x1004 have no timer. For 0x1001/0x1F20 the `battery_helper` timer (`+0x98`) re-reads
  every **60 000 ms** (`0x140ecef20` returns `0xEA60`; started at `0x140ed6fd0`, wired at `0x140ed5331`). A sample
  identical to the previous one is ignored (`0x140ed7290–0x140ed72ce`); a change of the charging flag restarts
  the timer (`0x140ed72dc`).
- **Cache:** only for 0x1001/0x1F20. `BatteryCache {percentage, time, mV, is_charging}` lives under settings key
  `battery/%s/percentage` (`0x140ed4de1`, written by `0x140ed5f30`). On the first sample after start
  (`0x140ed62b0`) the cached percentage is used if not charging and the voltage is within the model threshold;
  a cache older than 300 s is dropped (`0x140ed6589`); afterwards the percentage only rises while charging and
  only falls while discharging (`0x140ed65f4`). It applies to the voltage model's percentage; the extension keeps
  the same record and rules for its G HUB power model percentage (§5.6.3, mapping 3).
- **Disconnected devices:** no "disconnected" battery state is published anywhere; deactivation only
  unsubscribes (`0x141098cd0`, `0x140ed7049`). The last published value stays.

**Extension mapping:** the status bar is the UI, so the extension reads every battery feature when a device
connects (the equivalent of the UI's live GET) and subscribes to their events. It re-reads 0x1001/0x1F20 every
60 s while connected. A disconnected device keeps its last value in the model; the status bar does not list it (§7).

## 7. Status bar behaviour

These follow the Options+ desktop UI (`logioptionsplus` Electron app, `app.asar`; English copy from
`data/strings/en-US.yaml`). The UI code is string-array obfuscated; offsets below are into the statically decoded bundle.

**What Options+ does**

- **Startup:** one `fetchDevicesInfo` saga sets `showLoadingScreen`, GETs `/devices/list`, and clears the flag 250 ms
  after it finishes, error or not. While loading, the list renders an empty `div#device-not-connected` (no spinner, no
  text). No cached list from a previous session was found.
- **Refresh:** no user-triggered battery refresh. Battery comes from `/battery/state/changed` events and from a GET of
  `/battery/<id>/state`, made for every device at startup and again on every `/devices/state/changed`. No polling.
- **No devices:** `figure#no-device` with `DEVICE_LIST_CONNECT_YOUR_DEVICES` = "CONNECT YOUR DEVICE(S)".
- **Disconnected devices:** the list keeps every device except `state == ABSENT` (`Device.State`: ABSENT 1, PRESENT 2,
  NOT_CONNECTED 3, …, INACTIVE 7, …, ACTIVE 11). A device that is not ACTIVE shows a disabled "INACTIVE"
  (`DEVICE_LIST_DISCONNECTED`) and **no battery**, not even the last value. Virtual devices are not listed.
- **Battery:** thresholds 90 FULL, 66 ALMOST_FULL, 34 GOOD (green), 11 LOW (orange), below CRITICAL (red); charging is
  orange. Tooltip copy: "Battery level {N}%", "Charging {N}%", "Charging", "Battery is full", "Battery level is good",
  "Battery level is low", "Battery level is critical".
- **Order:** by type: DIAL 1, CONTEXTUAL_KEYS 2, MOUSE 3, TOUCHPAD 4, TRACKBALL 5, CAMERA 6, ILLUMINATION_LIGHT 7,
  HEADSET 8, PRESENTER 9, RECEIVER 10, others 99, KEYBOARD 100; ties by id.

**Extension mapping**

1. **One status bar item** (right side, priority 50), named "Logi Status". It lists the **connected** devices known to
   have a battery feature (0x1000, 0x1004, 0x1001 or 0x1F20; known once the device's features have been read), except
   virtual devices, in the Options+ order, two spaces apart. Unlike Options+, which manages devices and lists them
   while they are off, the extension is a view of what is in use now: an inactive device is not listed, and neither is
   one without a battery or whose features could not be read (e.g. a webcam's vendor interface that accepts no HID++
   write; Options+ rejects such an interface at open for its mismatched report sizes, §6.1); those are in the tooltip:
   - `<icon>` is the device type (§4.2.1): codicon `keyboard` for keyboards and numpads; Lucide `mouse` for mice,
     `joystick` for trackballs, `touchpad` for touchpads, `headset` for headsets, `mic` for microphones, `speaker` for
     speakers; codicon `device-camera` for cameras; codicon `circuit-board` otherwise. A directly connected device
     whose type is not read yet, or cannot be, is a camera if its USB product id is 0x0800–0x09ff (Logitech's video
     devices: C920 `082d`, Brio `085e`, MX Brio `0944`). The Lucide glyphs (ISC licence) ship as a twelve-glyph font,
     `media/lucide.woff` (each glyph's `hmtx` left side bearing set to its outline's `xMin`: generated as 0, it drew every
     glyph flush left, with the margin on the right), contributed as `lucide-mouse`, `lucide-joystick`, `lucide-touchpad`,
     `lucide-headset`, `lucide-mic`, `lucide-speaker`, and for the tooltip `lucide-wifi`,
     `lucide-battery`, `-low`, `-medium`, `-full`, `-warning` (copied from lucide-static 1.86.0's
     `lucide.ttf` at its code points; that font stores every glyph box as 0..max, so boxes and side bearings come
     from the outlines) (VS Code requires icon ids of the form `component-iconname`; a one-segment id is rejected)
   - with a percentage (0x1000, 0x1004): `<icon> <percentage>%`; with a level only: `<icon> <LEVEL>`;
     with a voltage only (0x1001, 0x1F20, §5.6.3): `<icon> <percentage>%` from the device's power model, or
     `<icon> <volts>V` without one; `$(zap)` after the value when charging;
     `<icon>` alone until the first battery value is read
   - background: `statusBarItem.errorBackground` if any not charging device is CRITICAL (below 11 %, or
     level CRITICAL), else `statusBarItem.warningBackground` if any is LOW (11–33 %, or level LOW)
2. **Tooltip:** every connected device except virtual ones, with or without a battery, in the same order, as G HUB's
   device list shows them (G HUB 2026.8 lists a mouse, a wired keyboard and an MX Brio, each with its connection and
   whether it is charging), laid out as G HUB's list (picture, name, then the connection, an icon and its name, and the
   battery, an icon and `68%`), with VS Code's own hover elements: per device a block of `<icon> **name**`, a line
   break, and `[$(zap)] <connection icon> <CONNECTION>`, an em space, `<battery icon> <value>`; a Markdown rule (the
   hover's divider) between blocks. No table, no column headers, no HTML.
   - Connection, as G HUB (a plug for USB, waves for LIGHTSPEED, its name in capitals beside it): codicon `plug` and
     `USB` for a direct device (Lucide `usb-c-port` was tried and found less clear); Lucide `wifi` and the receiver's
     technology behind a receiver: `LIGHTSPEED` (receiver PIDs `C539 C53A C53D C53F C541 C545 C547 C54D`, as Solaar
     lists them), `BOLT` (the Bolt PIDs of §6.2), `UNIFYING` (`C52B`, `C532`), otherwise `RECEIVER` (Nano receivers).
     Receivers themselves are not listed (G HUB does not list them either).
   - Charging: `$(zap)` just left of the connection icon, as G HUB shows it (not a charging battery icon, which would
     show the bolt twice).
   - Battery icon (Lucide): the level, charging or not, by the status bar's tiers (ignoring that a charging battery
     is not flagged): `battery-warning` critical, `battery-low` low, `battery-medium` from 34 % (level GOOD),
     `battery-full` from 67 % (GREAT, FULL); `battery` with a voltage only.
   - Value: `73%`, `GOOD`, or `3.91V` for a voltage-only device without a power model; not Options+'s sentences
     and not the voltage behind a percentage. It is the percentage on screen (§5.6.3 mapping 3), as the status bar.
   - No battery feature, or features that could not be read: the connection alone (alike, as G HUB shows neither);
     `…` until the first battery value.
   - Device names are escaped, so they cannot add formatting, dividers or icons.
3. **Startup:** nothing is shown until the first enumeration finishes (Options+ shows an empty view while loading).
4. **No battery devices:** the text `Logi`; the tooltip lists the connected devices, or says "CONNECT YOUR DEVICE(S)"
   when there are none.
5. **Refresh:** none by the user, as in Options+. Values update from battery events (§5) and connection changes (§6A),
   and voltage-only devices are re-read every 60 s (§6A.7). Clicking the item opens the log (`Logi: Show Log`).
   **Commands:** `Logi: Show Log` (an output channel that logs requests and replies in the agent's log
   style, e.g. "-hid- … [W]: … len=…").

## 8. Packaging

- `node-hid` is a native module, so one VSIX is built per target, matching R5: `win32-x64`,
  `win32-arm64`, `darwin-x64`, `darwin-arm64`. (`vsce --ignore-other-target-folders` does not strip `node-hid`'s
  `prebuilds/HID-<platform>-<arch>` folders, so each VSIX currently carries every prebuild; `node-hid` loads the
  one that matches at run time.)
- `engines.vscode`: **the technically lowest version that works** (owner decision). Determine it mechanically, not from memory:
  1. compile the extension against successively older `@types/vscode` versions; the lowest that type-checks gives the API floor;
  2. check `node-hid`'s `engines.node` against the Node version bundled with VS Code at that floor (from that release's Electron), and raise the floor if needed;
  3. set `engines.vscode` and `@types/vscode` to that floor, and record the result in this section.

  **Result: `^1.61.0`.** `@types/vscode` 1.58 fails to type-check (`StatusBarItem.tooltip` accepts `MarkdownString`
  only from 1.59), and `vsce` refuses platform-specific packages below 1.61 ("Platform specific extension is
  supported by VS Code >=1.61"), so 1.61 is the floor. VS Code 1.59–1.61 ship Electron 13 with Node 14.16, which meets `node-hid`
  (`>=10.16`) and `pkg-prebuilds` (`>=14.15.0`); `node-hid` 3 uses N-API, which Electron 13 provides. The bundle is
  built with esbuild target `node14.16`.
- `extensionKind: ["ui"]`, activation `onStartupFinished`.

## 9. Open items and owner decisions

The implementer must not resolve these by guessing. Each needs more disassembly or an owner decision.

| Id | Item | Where it matters | Status |
|---|---|---|---|
| O-1 | How a `GetFeature` reply signals "feature not present" | §4.1 | **resolved**: `index == 0` means absent (§4.1) |
| O-2 | Which interfaces the agent treats as receivers (`DeviceManager::makeDevice` PID list) | §6.2 | **resolved**: ConfigItem "Unifying" + PID table (§6.2) |
| O-3 | `maxDevices` for a receiver (`UnifyingBus +0x1050`) | §6.3, §6A.3 | **resolved**: from the PID table (§6.2) |
| O-4 | 0x1004 → `percentage`; why `arg1 == 4` suppresses publishing | §5.6.2 | **resolved**: `percentage = stateOfCharge`; drop rules per path (§5.6.2) |
| O-5 | 0x1001 voltage curves (per-device XML in Logitech's device depots) | §5.6.3 | **blocked**: curves are in AES-GCM-encrypted depots with server-delivered keys (§5.6.3); voltage shown |
| O-6 | 0x1F20 → `Battery`; feature priority when a device has several battery features | §5.6.4, §5.6.5 | **resolved**: 0x1F20 is a voltage source; no priority (§5.6.4, §5.6.5) |
| O-7 | Agent battery poll interval (if any) | §7 | **resolved**: 60 s for 0x1001/0x1F20 only (§6A.7) |
| O-8 | Battery re-read trigger after reconnect; caching across disconnects | §6A.7 | **resolved**: activation chain; cache only for the voltage model (§6A.7) |
| O-9 | 0x0005 `type` → `Device.Type` mapping (device icon) | §4.2.1 | **resolved**: two tables (0x0005 type; receiver pairing kind) |
| O-10 | Identity across transports (same device over receiver, Bluetooth, USB) | §6A.5 | **resolved** (§6A.5): Options+ merges by its support list + udid/serial; the extension does not merge and lists only active devices, so a device on its cable shows once |
| O-11 | When the agent combines HID collections (`CombinerBus` flags) | §6A.2 | **resolved**: the agent combines only Centurion (Avnera audio) devices; the extension combines Windows collections of one device (§6A.2) |
| O-12 | `byte3 == 2` meaning in `0x40`/`0x41` notifications | §6A.3 | **behaviour resolved** (§6.4); the meaning of value 2 is not named in the binary |
| O-13 | macOS behaviour (only the Windows agent was analysed) | R5 | **resolved** (§6.5) |
| O-14 | Field names of 0x1004 fn0/fn1 outputs and 0x1001 flag bits (the agent logs none) | §5 | **closed**: the binary has no further names (§5 intro); use neutral raw-field names and the protobuf names for the published shape |
| O-15 | `engines.vscode` minimum version | §8 | **resolved**: `^1.61.0` (§8) |
| O-16 | Fallback polling; showing disconnected devices greyed out | §7 | **resolved**: 60 s voltage poll; last value kept for disconnected devices (§6A.7, §7) |

---

## Appendix A. Reproducing the analysis

1. Download `https://download01.logi.com/web/ftp/pub/techsupport/optionsplus/logioptionsplus_installer_offline.exe`
   (775 159 448 bytes, Last-Modified 2026-11-10). Check the Authenticode signer is "Logitech Inc".
2. The installer has a ZIP appended (the EOCD is at the end of the file; entries are relative to base `0x2f8a054`). Extract `logioptionsplus.depot`.
3. Depot format: `u32le magic 0x20170110`, `u32le headerLen`, JSON header `{"files":[{"name","mode"}…]}`,
   then for each file in order: `u32le length` + bytes.
4. Load `logioptionsplus_agent.exe` with pefile and disassemble with Capstone (x86-64).
   RTTI walk: type-descriptor name `.?AV<Class>@devio@@` → TD RVA = name RVA − 16 → CompleteObjectLocator
   (`sig=1`, `pSelf` = its own RVA) → the qword `imagebase+COL` in `.rdata` → vtable = that address + 8.
5. Lambdas and `std::function` bodies: find the RTTI name that contains the enclosing function's name
   (for example `.?AV?$_Func_impl_no_alloc@V<lambda_1>@…read_pairing_info@HPP10Command@devio@@…`),
   resolve its vtable the same way, and follow slot 2 (`_Do_call`). That is a thunk to the `then_impl`
   wrapper, which calls the user lambda.
6. Protobuf message layout: the generated parser for a message references the full field names
   (`logi.protocol.devices.Device.Interface.Data.<field>`) next to the `this + offset` it writes.
