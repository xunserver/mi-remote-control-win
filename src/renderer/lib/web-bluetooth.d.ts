interface BluetoothRequestDeviceFilter { services?: BluetoothServiceUUID[]; name?: string; namePrefix?: string }
type BluetoothServiceUUID = string | number
type BluetoothCharacteristicUUID = string | number
interface RequestDeviceOptions { filters?: BluetoothRequestDeviceFilter[]; acceptAllDevices?: boolean; optionalServices?: BluetoothServiceUUID[] }
interface Bluetooth extends EventTarget { requestDevice(options: RequestDeviceOptions): Promise<BluetoothDevice>; getDevices?(): Promise<BluetoothDevice[]> }
interface BluetoothDevice extends EventTarget { id: string; name?: string; gatt?: BluetoothRemoteGATTServer }
interface BluetoothRemoteGATTServer { connected: boolean; connect(): Promise<BluetoothRemoteGATTServer>; disconnect(): void; getPrimaryService(service: BluetoothServiceUUID): Promise<BluetoothRemoteGATTService> }
interface BluetoothRemoteGATTService { getCharacteristic(characteristic: BluetoothCharacteristicUUID): Promise<BluetoothRemoteGATTCharacteristic> }
interface BluetoothRemoteGATTCharacteristic extends EventTarget {
  value?: DataView
  startNotifications(): Promise<BluetoothRemoteGATTCharacteristic>
  readValue(): Promise<DataView>
  writeValueWithResponse(value: BufferSource): Promise<void>
}
interface Navigator { bluetooth: Bluetooth }
interface AudioContext { setSinkId?(sinkId: string): Promise<void> }
