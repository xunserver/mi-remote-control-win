# mi-remote-control-win

MiRemote 是面向 Windows 的 Electron 桌面应用，用小米蓝牙遥控器 2 Pro 控制系统操作，并通过 ATVV 蓝牙通道接收和解码语音。

## 环境要求

- Windows 10/11
- Node.js 24
- 已在系统蓝牙设置中配对的小米蓝牙遥控器 2 Pro

## 开发

```powershell
npm ci
npm run dev
```

也可以运行 `./scripts/setup.ps1` 完成依赖安装和首次构建，再用 `./scripts/start.ps1` 启动已构建版本。

## 常用命令

```powershell
npm run lint          # 代码检查
npm run typecheck     # 主进程与渲染进程类型检查
npm test              # 单元测试
npm run build         # 构建 Electron 应用
npm run test:smoke    # 启动应用并执行冒烟检查
npm run verify        # 完整验证
npm run package       # 生成 Windows NSIS 安装包
```

## 项目结构

```text
src/
├── main/                       Electron 主进程
│   ├── services/               配置、映射与运行时服务
│   └── platform/windows/       Windows 原生输入、蓝牙和 WinRT 适配
├── preload/                    安全的 IPC 桥
├── renderer/                   React 渲染进程
└── shared/                     跨进程类型与纯逻辑
resources/                      打包资源
scripts/                        开发、诊断与冒烟脚本
```

渲染进程启用 `contextIsolation` 和沙箱，不直接访问 Node.js；跨进程能力统一通过 preload 暴露的类型化桥接调用。

## 配置与诊断

应用配置和日志保存在 Electron 的用户数据目录中。Windows 原生输入与蓝牙诊断脚本位于 `scripts/`：

```powershell
node ./scripts/raw-input-devices.mjs
node ./scripts/winrt-ble-probe.mjs
```

## 许可

[MIT](LICENSE)
