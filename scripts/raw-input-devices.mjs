import koffi from "koffi"

if (process.platform !== "win32") process.exit(0)

const user32 = koffi.load("user32.dll")
const getList = user32.func("uint32_t GetRawInputDeviceList(void *, uint32_t *, uint32_t)")
const getInfo = user32.func("uint32_t GetRawInputDeviceInfoW(void *, uint32_t, void *, uint32_t *)")
const kernel32 = koffi.load("kernel32.dll")
const getLastError = kernel32.func("uint32_t GetLastError()")
const countBuffer = Buffer.alloc(4)

if (getList(null, countBuffer, 16) === 0xffffffff) throw new Error("GetRawInputDeviceList count failed")
const count = countBuffer.readUInt32LE(0)
const list = Buffer.alloc(count * 16)
if (getList(list, countBuffer, 16) === 0xffffffff) throw new Error("GetRawInputDeviceList failed")

const devices = []
for (let index = 0; index < countBuffer.readUInt32LE(0); index += 1) {
  const offset = index * 16
  const handle = list.readBigUInt64LE(offset)
  const type = list.readUInt32LE(offset + 8)
  const nameLength = Buffer.alloc(4)
  const nameQuery = getInfo(handle, 0x20000007, null, nameLength)
  const queriedLength = nameLength.readUInt32LE(0)
  const queryError = getLastError()
  const nameBuffer = Buffer.alloc((queriedLength + 1) * 2)
  nameLength.writeUInt32LE(queriedLength + 1)
  const nameResult = getInfo(handle, 0x20000007, nameBuffer, nameLength)
  const nameError = getLastError()
  const name = nameBuffer.toString("utf16le").replace(/\0.*$/s, "")

  const info = Buffer.alloc(32)
  info.writeUInt32LE(32, 0)
  const infoSize = Buffer.alloc(4)
  infoSize.writeUInt32LE(32, 0)
  getInfo(handle, 0x2000000b, info, infoSize)
  devices.push({
    handle: `0x${handle.toString(16)}`,
    type,
    name,
    nameQuery,
    queriedLength,
    queryError,
    nameResult,
    nameError,
    nameLength: nameLength.readUInt32LE(0),
    vendorId: type === 2 ? info.readUInt32LE(8) : undefined,
    productId: type === 2 ? info.readUInt32LE(12) : undefined,
    usagePage: type === 2 ? info.readUInt32LE(24) : undefined,
    usage: type === 2 ? info.readUInt32LE(28) : undefined,
  })
}

console.log(JSON.stringify(devices, null, 2))
