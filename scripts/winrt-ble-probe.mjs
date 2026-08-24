import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { roInitialize } = require("@microsoft/dynwinrt")
const {
  BluetoothLEDevice, BluetoothCacheMode, GattClientCharacteristicConfigurationDescriptorValue,
  GattWriteOption,
} = require("../src/main/platform/windows/generated/winrt-bluetooth")
const { DataWriter } = require("../src/main/platform/windows/generated/winrt-storage")
const { DataReader } = require("../src/main/platform/windows/generated/winrt-storage-reader")

roInitialize(1)
const address = BigInt(`0x${(process.argv[2] ?? "C05D39C35EF2").replace(/[^0-9a-f]/gi, "")}`)
const device = await BluetoothLEDevice.fromBluetoothAddressAsync(address)
if (!device) throw new Error(`BluetoothLEDevice not found: ${address.toString(16)}`)
const result = await device.getGattServicesAsync(BluetoothCacheMode.uncached)
const services = []
for (let index = 0; index < result.services.size; index += 1) {
  const service = result.services.getAt(index)
  services.push({ uuid: service.uuid, deviceId: service.deviceId })
}
console.log(JSON.stringify({ name: device.name, address: device.bluetoothAddress.toString(16), connectionStatus: device.connectionStatus, status: result.status, services }, null, 2))

const atvv = result.services.toArray().find((service) => service.uuid.toLowerCase() === "ab5e0001-5a21-4f05-bc7d-af01f617b664")
if (!atvv) throw new Error("ATVV service missing")
let characteristicResult = await atvv.getCharacteristicsAsync(BluetoothCacheMode.Uncached)
if (characteristicResult.status !== 0 || characteristicResult.characteristics.size === 0)
  characteristicResult = await atvv.getCharacteristicsAsync(BluetoothCacheMode.Cached)
const characteristics = characteristicResult.characteristics.toArray()
console.log("ATVV characteristics", characteristicResult.status, characteristics.map((value) => ({ uuid: value.uuid, properties: value.characteristicProperties })))
const tx = characteristics.find((value) => value.uuid.toLowerCase().startsWith("ab5e0002"))
const audio = characteristics.find((value) => value.uuid.toLowerCase().startsWith("ab5e0003"))
const control = characteristics.find((value) => value.uuid.toLowerCase().startsWith("ab5e0004"))
if (!tx || !audio || !control) throw new Error("ATVV characteristics incomplete")
const read = (buffer) => {
  const reader = DataReader.fromBuffer(buffer)
  const output = new Uint8Array(reader.unconsumedBufferLength)
  reader.readBytes(output)
  reader.close()
  return output
}
const offControl = control.onValueChanged((_sender, args) => console.log("CONTROL", Buffer.from(read(args.characteristicValue)).toString("hex")))
const offAudio = audio.onValueChanged((_sender, args) => console.log("AUDIO", read(args.characteristicValue).byteLength))
console.log("WAKE: press and hold the remote voice button now (30 seconds)")
await new Promise((resolve) => setTimeout(resolve, 30_000))
console.log("notify", await control.writeClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify), await audio.writeClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify))
const writer = new DataWriter()
writer.writeBytes(Uint8Array.from([0x0a, 0x01, 0x00, 0x00, 0x03, 0x03]))
const payload = writer.detachBuffer()
writer.close()
console.log("write", await tx.writeValueAsync(payload, GattWriteOption.WriteWithResponse))
await new Promise((resolve) => setTimeout(resolve, 3000))
offControl(); offAudio(); atvv.close()
device.close()
