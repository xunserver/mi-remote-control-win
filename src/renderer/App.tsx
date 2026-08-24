import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  ActivityIcon,
  AudioLinesIcon,
  BluetoothIcon,
  BookOpenIcon,
  CableIcon,
  CirclePauseIcon,
  CirclePlayIcon,
  DownloadIcon,
  ExternalLinkIcon,
  Gamepad2Icon,
  KeyboardIcon,
  LayoutDashboardIcon,
  LoaderCircleIcon,
  LogOutIcon,
  RefreshCwIcon,
  SaveIcon,
  Settings2Icon,
  ShieldAlertIcon,
  SparklesIcon,
  TestTube2Icon,
  Volume2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

const BLUETOOTH_TOAST_ID = "bluetooth-connection-status"
import { hardwareRuntime } from "@/lib/hardware-runtime"
import {
  accessToken,
  actionKindLabels,
  api,
  buttonLabels,
  createEventSocket,
  type EventSocket,
  mediaActions,
  systemActions,
  type ActionKind,
  type AppConfig,
  type ButtonBinding,
  type RuntimeStatus,
} from "@/lib/miremote"
import type { RemoteButton } from "../shared/types"

type Page = "overview" | "buttons" | "voice" | "logs"
const navigation = [
  { id: "overview" as const, label: "运行状态", icon: LayoutDashboardIcon },
  { id: "buttons" as const, label: "按键映射", icon: Gamepad2Icon },
  { id: "voice" as const, label: "语音输入", icon: AudioLinesIcon },
  { id: "logs" as const, label: "运行日志", icon: BookOpenIcon },
]

function StateBadge({
  ok,
  good = "正常",
  waiting = "等待中",
}: {
  ok: boolean
  good?: string
  waiting?: string
}) {
  return (
    <Badge variant={ok ? "default" : "secondary"}>{ok ? good : waiting}</Badge>
  )
}

function LoadingPage() {
  return (
    <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
      {Array.from({ length: 4 }).map((_, index) => (
        <Card key={index}>
          <CardHeader>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-7 w-36" />
          </CardHeader>
          <CardContent>
            <Skeleton className="h-4 w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function StatusCard({
  title,
  value,
  detail,
  icon: Icon,
  connected,
  footer,
}: {
  title: string
  value: string
  detail: string
  icon: typeof BluetoothIcon
  connected: boolean
  footer?: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <CardDescription>{title}</CardDescription>
            <CardTitle>{value}</CardTitle>
          </div>
          <div className="flex size-9 items-center justify-center rounded-lg bg-muted">
            <Icon className="size-5" aria-hidden="true" />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <p className="truncate text-sm text-muted-foreground" title={detail}>
          {detail}
        </p>
      </CardContent>
      <CardFooter className="justify-between">
        <StateBadge ok={connected} />
        {footer}
      </CardFooter>
    </Card>
  )
}

function OverviewPage({
  status,
  config,
  onPause,
  onConnect,
  connecting,
}: {
  status: RuntimeStatus
  config: AppConfig
  onPause: () => Promise<void>
  onConnect: () => Promise<void>
  connecting: boolean
}) {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
        <StatusCard
          title="蓝牙遥控器"
          value={status.ble.connected ? "已连接" : "未连接"}
          detail={status.ble.device || status.ble.error || "正在搜索 ATVV 服务"}
          icon={BluetoothIcon}
          connected={status.ble.connected}
          footer={
            status.ble.battery !== null ? (
              <span className="text-xs text-muted-foreground">
                电量 {status.ble.battery}%
              </span>
            ) : !status.ble.connected ? (
              <Button size="xs" variant="outline" disabled={connecting} onClick={() => void onConnect()}>
                {connecting && <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />}
                {connecting ? "正在搜索" : "连接遥控器"}
              </Button>
            ) : null
          }
        />
        <StatusCard
          title="HID 按键通道"
          value={status.hid.connected ? "已检测" : "等待输入"}
          detail={
            status.hid.safe
              ? "HidHide 设备隔离已生效"
              : status.hid.error || "Raw Input 正在监听"
          }
          icon={KeyboardIcon}
          connected={status.hid.connected && status.hid.safe}
          footer={
            <span className="text-xs text-muted-foreground">
              {status.hid.hidHideRunning ? "HidHide 运行中" : "未隔离"}
            </span>
          }
        />
        <StatusCard
          title="虚拟音频链路"
          value={status.cable.available ? "可用" : "未找到"}
          detail={status.cable.device || config.voice.outputDevicePrefix}
          icon={CableIcon}
          connected={status.cable.available}
        />
        <StatusCard
          title="语音输入"
          value={status.voice.active ? "正在听取" : "空闲"}
          detail={
            status.voice.error ||
            (config.voice.enabled ? "按下遥控器语音键开始" : "语音功能已停用")
          }
          icon={Volume2Icon}
          connected={config.voice.enabled && !status.voice.error}
          footer={
            <Progress
              value={Math.min(100, status.voice.level * 180)}
              className="max-w-28"
              aria-label="语音音量"
            />
          }
        />
      </div>
      {!status.hid.safe && (
        <Alert variant="destructive">
          <ShieldAlertIcon />
          <AlertTitle>按键设备尚未安全隔离</AlertTitle>
          <AlertDescription>
            当前可以学习和诊断，但正式使用前应配置
            HidHide，避免遥控器原始按键与映射动作同时触发。
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>快速操作</CardTitle>
          <CardDescription>
            管理核心服务，或补齐 Windows 端所需的驱动依赖。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => void onPause()}>
            {status.paused ? (
              <CirclePlayIcon data-icon="inline-start" />
            ) : (
              <CirclePauseIcon data-icon="inline-start" />
            )}
            {status.paused ? "恢复遥控" : "暂停遥控"}
          </Button>
          <Button
            variant="outline"
            onClick={() => window.open("https://vb-audio.com/Cable/", "_blank")}
          >
            <DownloadIcon data-icon="inline-start" />
            获取 VB-CABLE
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              window.open(
                "https://github.com/nefarius/HidHide/releases",
                "_blank"
              )
            }
          >
            <DownloadIcon data-icon="inline-start" />
            获取 HidHide
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}

function bindingDefault(kind: ActionKind): ButtonBinding {
  if (kind === "key_chord") return { kind, value: ["ENTER"], repeat: false }
  if (kind === "media") return { kind, value: "play_pause", repeat: false }
  if (kind === "system") return { kind, value: "task_view", repeat: false }
  return { kind, value: null, repeat: false }
}
function canRepeat(binding: ButtonBinding) {
  if (binding.kind === "media") return true
  return (
    binding.kind === "key_chord" &&
    Array.isArray(binding.value) &&
    binding.value.length === 1 &&
    [
      "UP",
      "DOWN",
      "LEFT",
      "RIGHT",
      "PAGEUP",
      "PAGEDOWN",
      "BACKSPACE",
      "DELETE",
    ].includes(binding.value[0])
  )
}

function ActionValueEditor({
  binding,
  onChange,
}: {
  binding: ButtonBinding
  onChange: (value: ButtonBinding) => void
}) {
  if (binding.kind === "none")
    return (
      <Input value="" disabled aria-label="动作参数" placeholder="无需参数" />
    )
  if (binding.kind === "key_chord")
    return (
      <Input
        value={Array.isArray(binding.value) ? binding.value.join(" + ") : ""}
        onChange={(event) =>
          onChange({
            ...binding,
            value: event.target.value
              .split("+")
              .map((key) => key.trim().toUpperCase())
              .filter(Boolean),
          })
        }
        aria-label="键盘组合"
        placeholder="例如 CTRL + C"
      />
    )
  const options = binding.kind === "media" ? mediaActions : systemActions
  return (
    <Select
      value={typeof binding.value === "string" ? binding.value : undefined}
      onValueChange={(value) => onChange({ ...binding, value: String(value) })}
    >
      <SelectTrigger className="w-full" aria-label="动作参数">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function ButtonsPage({
  config,
  setConfig,
  onSave,
}: {
  config: AppConfig
  setConfig: (config: AppConfig) => void
  onSave: () => Promise<void>
}) {
  const [learning, setLearning] = useState(false)
  const [saving, setSaving] = useState(false)
  const updateBinding = (button: string, binding: ButtonBinding) =>
    setConfig({ ...config, buttons: { ...config.buttons, [button]: binding } })
  const learn = async () => {
    await api("/api/buttons/learn", { method: "POST" })
    setLearning(true)
    toast.info("学习模式已开启，请按一下遥控器按键")
  }
  const save = async () => {
    setSaving(true)
    try {
      await onSave()
    } finally {
      setSaving(false)
    }
  }
  const test = async (binding: ButtonBinding) => {
    const result = await api<{ ok: boolean; error: string | null }>(
      "/api/actions/test",
      { method: "POST", body: JSON.stringify({ binding }) }
    )
    if (result.ok) toast.success("测试动作已发送")
    else toast.error(result.error || "动作测试失败")
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-semibold">按键映射</h2>
          <p className="text-sm text-muted-foreground">
            配置 13 个遥控器按键。支持键盘组合、媒体控制和 Windows 系统动作。
          </p>
        </div>
        <Button variant="outline" onClick={() => void learn()}>
          <SparklesIcon data-icon="inline-start" />
          {learning ? "等待按键…" : "学习按键"}
        </Button>
      </div>
      <Card>
        <CardHeader className="border-b">
          <CardTitle>映射列表</CardTitle>
          <CardDescription>
            组合键用 + 分隔，例如 CTRL + C。微软表中的 VK_RETURN 在这里填写
            ENTER；按住重复会在 400ms 后开始，并以 60ms 的间隔触发。
          </CardDescription>
          <CardAction>
            <a
              href="https://learn.microsoft.com/windows/win32/inputdev/virtual-key-codes"
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              查询 Windows 键码
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </CardAction>
        </CardHeader>
        <CardContent className="p-0">
          <div className="hidden grid-cols-[10rem_12rem_1fr_7rem_3rem] gap-3 px-6 py-3 text-xs font-medium text-muted-foreground lg:grid">
            <span>遥控器按键</span>
            <span>动作类型</span>
            <span>动作参数</span>
            <span>按住重复</span>
            <span className="sr-only">测试</span>
          </div>
          <Separator />
          <div className="divide-y">
            {Object.entries(buttonLabels).map(([button, label]) => {
              const binding = config.buttons[button as RemoteButton]
              const reserved = button === "voice" && config.voice.enabled
              return (
                <div
                  key={button}
                  className="grid gap-3 px-6 py-4 lg:grid-cols-[10rem_12rem_1fr_7rem_3rem] lg:items-center"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">{label}</span>
                    {reserved && <Badge variant="secondary">语音保留</Badge>}
                  </div>
                  <Select
                    value={binding.kind}
                    disabled={reserved}
                    onValueChange={(value) =>
                      updateBinding(button, bindingDefault(value as ActionKind))
                    }
                  >
                    <SelectTrigger
                      className="w-full"
                      aria-label={`${label}动作类型`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {Object.entries(actionKindLabels).map(
                          ([value, text]) => (
                            <SelectItem key={value} value={value}>
                              {text}
                            </SelectItem>
                          )
                        )}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <ActionValueEditor
                    binding={binding}
                    onChange={(next) => updateBinding(button, next)}
                  />
                  <Field
                    orientation="horizontal"
                    data-disabled={reserved || !canRepeat(binding)}
                  >
                    <Switch
                      checked={binding.repeat}
                      disabled={reserved || !canRepeat(binding)}
                      onCheckedChange={(checked) =>
                        updateBinding(button, { ...binding, repeat: checked })
                      }
                      aria-label={`${label}按住重复`}
                    />
                    <FieldLabel className="lg:sr-only">按住重复</FieldLabel>
                  </Field>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={binding.kind === "none" || reserved}
                    onClick={() => void test(binding)}
                    aria-label={`测试${label}`}
                  >
                    <TestTube2Icon />
                  </Button>
                </div>
              )
            })}
          </div>
        </CardContent>
        <CardFooter className="justify-between border-t">
          <p className="text-xs text-muted-foreground">
            修改只会在保存后热加载到核心服务。
          </p>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? (
              <LoaderCircleIcon
                className="animate-spin"
                data-icon="inline-start"
              />
            ) : (
              <SaveIcon data-icon="inline-start" />
            )}
            {saving ? "正在保存" : "保存并应用"}
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}

function VoicePage({
  config,
  setConfig,
  status,
  onSave,
}: {
  config: AppConfig
  setConfig: (config: AppConfig) => void
  status: RuntimeStatus
  onSave: () => Promise<void>
}) {
  const [testing, setTesting] = useState(false)
  const patchVoice = (patch: Partial<AppConfig["voice"]>) =>
    setConfig({ ...config, voice: { ...config.voice, ...patch } })
  const testVoice = async () => {
    setTesting(true)
    try {
      const result = await api<{ ok: boolean; error: string | null }>(
        "/api/voice/test",
        { method: "POST" }
      )
      if (result.ok) toast.success("测试音已发送到虚拟音频设备")
      else toast.error(result.error || "语音链路测试失败")
    } finally {
      setTesting(false)
    }
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <Card>
        <CardHeader>
          <CardTitle>语音输入设置</CardTitle>
          <CardDescription>
            将遥控器 ATVV 音频送入 VB-CABLE，再由 Windows 语音输入完成转写。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>启用遥控器语音</FieldTitle>
                <FieldDescription>
                  启用后，语音键会被核心保留；音频送入虚拟设备时同步触发下方按键。
                </FieldDescription>
              </FieldContent>
              <Switch
                checked={config.voice.enabled}
                onCheckedChange={(enabled) => patchVoice({ enabled })}
                aria-label="启用遥控器语音"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="voice-trigger">语音输入法触发键</FieldLabel>
              <Select
                value={config.voice.trigger}
                onValueChange={(trigger) =>
                  patchVoice({
                    trigger: trigger as AppConfig["voice"]["trigger"],
                  })
                }
              >
                <SelectTrigger id="voice-trigger" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="right_ctrl">
                      右 Ctrl（闪电说推荐）
                    </SelectItem>
                    <SelectItem value="left_ctrl">左 Ctrl</SelectItem>
                    <SelectItem value="right_alt">右 Alt</SelectItem>
                    <SelectItem value="left_alt">左 Alt</SelectItem>
                    <SelectItem value="right_shift">右 Shift</SelectItem>
                    <SelectItem value="left_shift">左 Shift</SelectItem>
                    <SelectItem value="win_h">
                      Win + H（Windows 语音输入）
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                单修饰键会在遥控器语音期间保持按下，结束时自动释放；请与闪电说等语音工具中的快捷键保持一致。
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="voice-device">虚拟输出设备前缀</FieldLabel>
              <Input
                id="voice-device"
                value={config.voice.outputDevicePrefix}
                onChange={(event) =>
                  patchVoice({ outputDevicePrefix: event.target.value })
                }
              />
              <FieldDescription>
                默认匹配 Electron 音频设备中以 CABLE Input 开头的播放端点。
              </FieldDescription>
            </Field>
            <Field>
              <div className="flex items-center justify-between gap-4">
                <FieldLabel htmlFor="voice-gain">输入增益</FieldLabel>
                <Badge variant="secondary">{config.voice.gainDb} dB</Badge>
              </div>
              <Slider
                id="voice-gain"
                min={-24}
                max={24}
                step={1}
                value={[config.voice.gainDb]}
                onValueChange={(value) =>
                  patchVoice({
                    gainDb: Array.isArray(value) ? value[0] : value,
                  })
                }
                aria-label="输入增益"
              />
              <FieldDescription>
                建议从 0 dB 开始；声音过轻时逐步增加，失真时降低。
              </FieldDescription>
            </Field>
          </FieldGroup>
        </CardContent>
        <CardFooter className="justify-end gap-3 border-t">
          <Button
            variant="outline"
            onClick={() => void testVoice()}
            disabled={testing}
          >
            {testing ? (
              <LoaderCircleIcon
                className="animate-spin"
                data-icon="inline-start"
              />
            ) : (
              <TestTube2Icon data-icon="inline-start" />
            )}
            测试链路
          </Button>
          <Button onClick={() => void onSave()}>
            <SaveIcon data-icon="inline-start" />
            保存语音设置
          </Button>
        </CardFooter>
      </Card>
      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>实时输入</CardTitle>
            <CardDescription>
              {status.voice.active ? "正在接收遥控器音频" : "等待语音键"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Progress
              value={Math.min(100, status.voice.level * 180)}
              aria-label="实时输入音量"
            />
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>静音</span>
              <span>峰值</span>
            </div>
          </CardContent>
          <CardFooter>
            <StateBadge
              ok={status.voice.active}
              good="正在听取"
              waiting="当前空闲"
            />
          </CardFooter>
        </Card>
        <Alert>
          <ActivityIcon />
          <AlertTitle>Windows 输入设备</AlertTitle>
          <AlertDescription>
            请在 Windows 声音设置中把麦克风输入选择为 VB-CABLE 的 CABLE Output。
          </AlertDescription>
        </Alert>
      </div>
    </div>
  )
}

function LogsPage() {
  const [lines, setLines] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api<{ lines: string[] }>("/api/logs?lines=500")
      setLines(result.lines)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "读取日志失败")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    api<{ lines: string[] }>("/api/logs?lines=500")
      .then((result) => setLines(result.lines))
      .catch((error: Error) => toast.error(error.message))
      .finally(() => setLoading(false))
  }, [])
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>运行日志</CardTitle>
          <CardDescription>
            显示核心服务最近 500 行日志，用于连接与驱动诊断。
          </CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void refresh()}
          disabled={loading}
        >
          <RefreshCwIcon
            className={cn(loading && "animate-spin")}
            data-icon="inline-start"
          />
          刷新
        </Button>
      </CardHeader>
      <CardContent>
        <ScrollArea className="h-[calc(100vh-15rem)] min-h-96 rounded-lg bg-muted p-4">
          <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap">
            {lines.length
              ? lines.join("\n")
              : loading
                ? "正在加载日志…"
                : "暂无日志"}
          </pre>
        </ScrollArea>
      </CardContent>
    </Card>
  )
}

function App() {
  const [page, setPage] = useState<Page>("overview")
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [status, setStatus] = useState<RuntimeStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const previousBleConnected = useRef<boolean | null>(null)
  const bleConnected = status?.ble.connected
  const bleError = status?.ble.error
  useEffect(() => {
    if (!accessToken) return
    Promise.all([
      api<AppConfig>("/api/config"),
      api<RuntimeStatus>("/api/status"),
    ])
      .then(([nextConfig, nextStatus]) => {
        setConfig(nextConfig)
        setStatus(nextStatus)
      })
      .catch((reason: Error) => setError(reason.message))
  }, [])
  useEffect(() => {
    if (bleConnected === undefined) return
    const previous = previousBleConnected.current
    if (previous === false && bleConnected) {
      toast.success("蓝牙遥控器已连接", { id: BLUETOOTH_TOAST_ID })
    } else if (previous === true && !bleConnected) {
      toast.warning(bleError || "蓝牙遥控器连接已断开", { id: BLUETOOTH_TOAST_ID })
    }
    previousBleConnected.current = bleConnected
  }, [bleConnected, bleError])
  useEffect(() => {
    if (!accessToken) return
    let socket: EventSocket | null = null
    let reconnect: number | undefined
    let closed = false
    const connect = () => {
      socket = createEventSocket()
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data)
        if (message.type === "status") setStatus(message.value)
        if (message.type === "voiceLevel")
          setStatus((current) =>
            current
              ? {
                  ...current,
                  voice: { ...current.voice, level: message.value },
                }
              : current
          )
        if (message.type === "learned")
          toast.success(
            `已识别：${buttonLabels[message.button] || message.button}`
          )
      }
      socket.onclose = () => {
        if (!closed) reconnect = window.setTimeout(connect, 2000)
      }
    }
    connect()
    return () => {
      closed = true
      window.clearTimeout(reconnect)
      socket?.close()
    }
  }, [])
  const saveConfig = async () => {
    if (!config) return
    try {
      const saved = await api<AppConfig>("/api/config", {
        method: "PUT",
        body: JSON.stringify(config),
      })
      setConfig(saved)
      toast.success("配置已保存并热加载")
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "保存失败")
      throw reason
    }
  }
  const pause = async () => {
    if (status)
      await api(status.paused ? "/api/service/resume" : "/api/service/pause", {
        method: "POST",
      })
  }
  const connect = async () => {
    if (connecting) return
    setConnecting(true)
    try {
      const result = await hardwareRuntime.requestConnection()
      if (result === "connected") toast.success("蓝牙遥控器已连接", { id: BLUETOOTH_TOAST_ID })
      else if (result === "waiting") toast.info("已找到遥控器，请按语音键唤醒连接", { id: BLUETOOTH_TOAST_ID })
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "连接遥控器失败")
    } finally {
      setConnecting(false)
    }
  }
  const pageMeta = useMemo(
    () => navigation.find((item) => item.id === page)!,
    [page]
  )
  if (!accessToken)
    return (
      <div className="mx-auto flex min-h-svh max-w-xl items-center p-6">
        <Alert variant="destructive">
          <ShieldAlertIcon />
          <AlertTitle>Electron 桥接不可用</AlertTitle>
          <AlertDescription>
            预加载安全桥接没有初始化，请完全退出 MiRemote 后重新启动。
          </AlertDescription>
        </Alert>
      </div>
    )
  if (error)
    return (
      <div className="mx-auto flex min-h-svh max-w-xl items-center p-6">
        <Alert variant="destructive">
          <ShieldAlertIcon />
          <AlertTitle>无法连接核心服务</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </div>
    )
  return (
    <SidebarProvider>
      <Sidebar variant="inset" collapsible="icon">
        <SidebarHeader>
          <div className="flex items-center gap-3 px-2 py-1">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
              MI
            </div>
            <div className="min-w-0 group-data-[collapsible=icon]:hidden">
              <p className="truncate font-semibold">MiRemote</p>
              <p className="truncate text-xs text-muted-foreground">
                Windows 控制台
              </p>
            </div>
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>工作台</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {navigation.map((item) => (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      render={<button type="button" />}
                      isActive={page === item.id}
                      tooltip={item.label}
                      onClick={() => setPage(item.id)}
                    >
                      <item.icon />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <div className="flex items-center gap-3 px-2 py-2">
            <div className="relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted">
              <Settings2Icon className="size-4" />
              <span
                className={cn(
                  "absolute right-0 bottom-0 size-2 rounded-full ring-2 ring-sidebar",
                  status && !status.paused
                    ? "bg-primary"
                    : "bg-muted-foreground"
                )}
              />
            </div>
            <div className="min-w-0 group-data-[collapsible=icon]:hidden">
              <p className="text-sm font-medium">核心服务</p>
              <p className="truncate text-xs text-muted-foreground">
                {status?.paused
                  ? "已暂停"
                  : status?.ble.connected
                    ? "设备已连接"
                    : "正在等待设备"}
              </p>
            </div>
          </div>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset>
        <header className="sticky top-0 flex h-16 items-center justify-between gap-4 border-b bg-background/90 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <SidebarTrigger />
            <Separator orientation="vertical" className="h-5" />
            <div className="min-w-0">
              <h1 className="truncate font-semibold">{pageMeta.label}</h1>
              <p className="hidden text-xs text-muted-foreground sm:block">
                本机进程通信 · Electron 安全 IPC
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {status && (
              <Badge variant={status.paused ? "secondary" : "default"}>
                {status.paused ? "已暂停" : "运行中"}
              </Badge>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void pause()}
              disabled={!status}
            >
              {status?.paused ? (
                <CirclePlayIcon data-icon="inline-start" />
              ) : (
                <CirclePauseIcon data-icon="inline-start" />
              )}
              <span className="hidden sm:inline">
                {status?.paused ? "恢复" : "暂停"}
              </span>
            </Button>
            <AlertDialog>
              <AlertDialogTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="退出 MiRemote"
                  />
                }
              >
                <LogOutIcon />
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogMedia>
                    <LogOutIcon />
                  </AlertDialogMedia>
                  <AlertDialogTitle>退出 MiRemote？</AlertDialogTitle>
                  <AlertDialogDescription>
                    核心服务将停止，遥控器映射和语音输入会立即失效。保存的配置不会被删除。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() =>
                      void api("/api/service/stop", { method: "POST" })
                    }
                  >
                    退出程序
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </header>
        <main className="flex flex-1 flex-col p-4 sm:p-6 lg:p-8">
          {!config || !status ? (
            <LoadingPage />
          ) : page === "overview" ? (
            <OverviewPage
              status={status}
              config={config}
              onPause={pause}
              onConnect={connect}
              connecting={connecting}
            />
          ) : page === "buttons" ? (
            <ButtonsPage
              config={config}
              setConfig={setConfig}
              onSave={saveConfig}
            />
          ) : page === "voice" ? (
            <VoicePage
              config={config}
              setConfig={setConfig}
              status={status}
              onSave={saveConfig}
            />
          ) : (
            <LogsPage />
          )}
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}

export default App
