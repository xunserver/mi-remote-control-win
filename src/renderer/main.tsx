import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import App from "./App.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { hardwareRuntime } from "@/lib/hardware-runtime"

void hardwareRuntime.start()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider storageKey="miremote-theme">
      <TooltipProvider>
        <App />
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)
