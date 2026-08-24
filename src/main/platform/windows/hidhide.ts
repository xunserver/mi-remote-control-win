import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

import { matchesRemoteDevicePath } from "./raw-input"

export interface HidHideStatus { installed: boolean; running: boolean; configured: boolean; message: string }

function command(executable: string, args: string[]): string {
  const result = spawnSync(executable, args, { encoding: "utf8", windowsHide: true })
  return result.status === 0 ? result.stdout : ""
}

export function detectHidHide(vendorId = 0x2717, productId = 0x32b8): HidHideStatus {
  if (process.platform !== "win32") return { installed: false, running: false, configured: false, message: "HidHide detection is only available on Windows" }
  const registry = command("reg.exe", ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Services\\HidHide"])
  if (!registry) return { installed: false, running: false, configured: false, message: "未安装 HidHide；当前只能识别按键，不能保证设备级抑制" }
  const running = /RUNNING/i.test(command("sc.exe", ["query", "HidHide"]))
  const root = join(process.env.ProgramFiles ?? "C:\\Program Files", "Nefarius Software Solutions", "HidHide")
  const cli = [join(root, "x64", "HidHideCLI.exe"), join(root, "HidHideCLI.exe")].find(existsSync)
  if (!running || !cli) return { installed: true, running, configured: false, message: "HidHide 已安装但驱动或查询工具尚未就绪；请重启后检查" }
  const cloakOn = command(cli, ["--cloak-state"]).includes("--cloak-on")
  const inverseOff = command(cli, ["--inv-state"]).includes("--inv-off")
  const devices = command(cli, ["--dev-list"]).toLowerCase()
  const applications = command(cli, ["--app-list"]).toLowerCase()
  const deviceHidden = devices.split(/\r?\n/).some((device) => matchesRemoteDevicePath(device, vendorId, productId))
  const applicationAllowed = applications.includes(resolve(process.execPath).toLowerCase())
  const configured = cloakOn && inverseOff && deviceHidden && applicationAllowed
  const missing = [!cloakOn && "未启用隐藏", !inverseOff && "应用列表处于反向模式", !deviceHidden && "遥控器未加入隐藏设备", !applicationAllowed && "Electron 程序未加入允许列表"].filter(Boolean)
  return { installed: true, running, configured, message: configured ? "HidHide 已启用，遥控器已隐藏且当前程序位于允许列表" : `HidHide 尚未安全配置：${missing.join("、")}` }
}
