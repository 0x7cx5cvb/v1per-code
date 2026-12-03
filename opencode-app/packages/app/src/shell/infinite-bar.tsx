import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import { autoRotate as auto, setAutoRotate as setAuto, verboseStatus, recovering } from "@/shell/infinite-state"
import { initLook } from "@/shell/infinite-look"
import { SettingsDialog } from "@/shell/settings-dialog"
import { addHistory } from "@/shell/infinite-history"
import { ConnectionDialog } from "@/shell/connection-dialog"
import { AgentsMdDialog } from "@/shell/agents-md-dialog"
import { fixConnection } from "@/shell/infinite-doctor"

type Mode = "WARP" | "TOR" | "PROXY" | "SOCKS" | "ROUTE64" | "MULLVAD" | "WINDSCRIBE" | "NONE"
// Auto is not a mode of its own: it picks WARP when it works, otherwise None, and the bar then shows that mode.
type Choice = Mode | "AUTO"
type Result = { ok: boolean; message: string; ip?: string }

const modes: { id: Choice; label: string; title: string }[] = [
  { id: "AUTO", label: "Auto", title: "WARP when it works, otherwise a direct connection. Installs nothing." },
  { id: "WARP", label: "WARP", title: "Cloudflare WARP, built into OpenCode. Nothing to install." },
  { id: "TOR", label: "Tor", title: "Tor network. Changes exit node on rotation." },
  { id: "PROXY", label: "Proxy", title: "Your proxy list, or the free list when it is empty." },
  { id: "SOCKS", label: "SOCKS5", title: "Your SOCKS5 servers, reached through a local bridge. Needs a list in Settings." },
  { id: "ROUTE64", label: "Route64", title: "route64 WireGuard tunnel. Needs your .conf and administrator permission." },
  { id: "MULLVAD", label: "Mullvad", title: "Mullvad app: switches server. Needs Mullvad installed and logged in." },
  { id: "WINDSCRIBE", label: "Windscribe", title: "Windscribe app: switches server. Needs Windscribe installed and logged in." },
  { id: "NONE", label: "None", title: "Direct connection, no proxy." },
]

// The bar keeps two modes: Auto and None. Advanced shows every mode here without leaving the chat, the same list
// Status carries, and the choice is remembered per computer.
const SHOW_ALL_KEY = "opencode.infinite.show-all-modes"
const visibleModes = (all: boolean) => (all ? modes : modes.filter((item) => item.id === "AUTO" || item.id === "NONE"))

const button =
  "inline-flex h-7 items-center gap-1.5 px-3 rounded-md text-v2-text-text-base bg-v2-background-bg-layer-02 hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus disabled:opacity-50 disabled:pointer-events-none"

const names: Record<string, string> = {
  AUTO: "Auto",
  WARP: "WARP",
  TOR: "Tor",
  PROXY: "Proxy",
  SOCKS: "SOCKS5",
  ROUTE64: "Route64",
  MULLVAD: "Mullvad",
  WINDSCRIBE: "Windscribe",
  NONE: "None",
}
const modeLabel = (mode: string) => names[mode] ?? mode

// First-run marker: kept in this app's local storage, like the other per-computer preferences.
const SETUP_KEY = "opencode.infinite.setup"
const readFlag = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return "1"
  }
}
const writeFlag = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Without storage the setup would repeat; readFlag answers "done" then, so it never loops.
  }
}

// Bottom bar with the OpenCode Infinite controls: connection choice, limit reset, IP check, auto-rotate and settings.
export function InfiniteBar() {
  const platform = usePlatform()
  const dialog = useDialog()
  const infinite = platform.infinite
  const [mode, setMode] = createSignal<Mode>("NONE")
  const [selected, setSelected] = createSignal<Choice>("NONE")
  const [busy, setBusy] = createSignal(false)
  const [result, setResult] = createSignal<Result | undefined>()
  // Advanced in the bar: every mode, the same list Status carries. Off by default so the bar stays two buttons wide.
  const [allModes, setAllModes] = createSignal(readFlag(SHOW_ALL_KEY) === "1")
  const toggleAll = () => {
    const next = !allModes()
    setAllModes(next)
    writeFlag(SHOW_ALL_KEY, next ? "1" : "0")
  }

  // The window can load before the main-process handlers finish wiring on a first launch. A first call that fails for
  // that reason is retried instead of surfacing "Desktop IPC handler failed" over the chat.
  const initial = async <T,>(work: () => Promise<T>, tries = 3): Promise<T | undefined> => {
    try {
      return await work()
    } catch (error) {
      if (tries <= 1) {
        console.warn("[infinite] a startup call did not answer", error)
        return undefined
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
      return initial(work, tries - 1)
    }
  }

  onMount(() => {
    initLook()
    if (!infinite) return
    const refresh = () => {
      void initial(() => infinite.getMode()).then((current) => {
        if (!current) return
        setMode(current)
        setSelected(current)
      })
      void initial(() => infinite.checkIp()).then((checked) => checked && setResult(checked))
    }
    refresh()
    void initial(() => infinite.getOptions()).then((options) => options && setAuto(options.auto))
    window.addEventListener("infinite-connection", refresh)
    // First run: set the connection up on its own and show what was found. Never again after that.
    if (readFlag(SETUP_KEY) !== "1") {
      writeFlag(SETUP_KEY, "1")
      dialog.show(() => <ConnectionDialog autostart />)
    }
    // Keeps the dot honest between clicks, and heals a dead connection: a mode other than Direct whose proxy stopped
    // answering is repaired (at most every two minutes), so the chats keep working without anyone clicking.
    let lastHeal = 0
    const timer = setInterval(() => {
      if (busy()) return
      void initial(() => infinite.checkIp()).then((checked) => {
        if (busy() || !checked) return
        setResult(checked)
        // Auto-rotate owns the chosen mode: the doctor switching to Tor in the middle of a limit recovery is what
        // used to leave WARP "connected" but never answering. Only heal when the user runs without Auto-rotate.
        if (checked.ok || mode() === "NONE" || auto() || recovering() || Date.now() - lastHeal < 120_000) return
        lastHeal = Date.now()
        void run("Connection lost — checking the route…", async () => {
          const outcome = await fixConnection(infinite!, (message) => setResult({ ok: true, message }), false, true)
          setMode(outcome.mode)
          setSelected(outcome.mode)
          return { ok: outcome.ok, message: outcome.message, ip: outcome.ip }
        })
      })
    }, 20_000)
    onCleanup(() => {
      clearInterval(timer)
      window.removeEventListener("infinite-connection", refresh)
    })
  })

  const saveOptions = (next: boolean) => {
    setAuto(next)
    void infinite?.getOptions().then((options) => infinite.setOptions({ ...options, auto: next }))
  }

  // Every action is single-flight, and the service restart behind it can take a while.
  const run = async (label: string, work: () => Promise<Result>) => {
    if (busy()) return
    setBusy(true)
    setResult({ ok: true, message: label })
    try {
      setResult(await work())
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  // Switches the connection and remembers it in the history. The mode only changes when the switch worked.
  const apply = (next: Mode, label: string) =>
    run(`Changing the IP (${label})…`, async () => {
      const applied = await infinite!.setMode(next)
      addHistory({ mode: next, ok: applied.ok, ip: applied.ip })
      if (applied.ok) setMode(next)
      else setSelected(mode()) // the highlight goes back to the mode that is still in place
      return applied
    })

  // WARP never asks to install: the tunnel ships inside the app and the Cloudflare app is only used when it is already
  // there. WireGuard is the one tool Route64 may need, so it keeps its confirmation.
  const ensureInstalled = async (tool: "WIREGUARD", name: string): Promise<boolean> => {
    const plan = await infinite!.toolPlan(tool)
    if (plan.installed) return true
    const yes = window.confirm(
      `${name} is not installed.\n\nInstall it now from ${plan.url} (signed by ${plan.publisher})? Windows will ask for administrator permission.`,
    )
    if (!yes) {
      setResult({ ok: false, message: `Cancelled: ${name} was not installed.` })
      return false
    }
    setResult({ ok: true, message: `Installing ${name}…` })
    const installed = await infinite!.toolInstall(tool, true)
    setResult(installed)
    return installed.ok
  }

  // Auto: WARP when it connects, otherwise a direct connection. WARP is built in, so there is nothing to install and
  // a missing Cloudflare app simply means the bundled tunnel is used.
  const autoConnect = async () => {
    if (busy()) return
    setSelected("AUTO")
    setBusy(true)
    setResult({ ok: true, message: "Checking the connection (Auto)…" })
    try {
      // A WARP that is still coming up often fails its first connect; Direct is only the answer after three.
      for (let attempt = 1; attempt <= 3; attempt++) {
        const applied = await infinite!.setMode("WARP")
        addHistory({ mode: "WARP", ok: applied.ok, ip: applied.ip })
        if (applied.ok) {
          setMode("WARP")
          return setResult({ ok: true, message: `Auto: connected through WARP. ${applied.message}`, ip: applied.ip })
        }
        if (attempt < 3) setResult({ ok: true, message: `WARP did not connect, trying again (${attempt + 1}/3)…` })
      }
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
    await apply("NONE", "None (WARP did not connect)")
  }

  const pick = async (item: { id: Choice; label: string }) => {
    if (busy()) return
    try {
      if (item.id === "AUTO") return await autoConnect()
      if (item.id === "ROUTE64") {
        if (!(await ensureInstalled("WIREGUARD", "WireGuard"))) return
        // Without a config the tunnel cannot start; say so here instead of failing inside the service.
        if (!(await infinite!.route64Status()).imported)
          return setResult({ ok: false, message: "No route64 config yet: import the .conf in Settings, Advanced." })
      }
      setSelected(item.id)
      await apply(item.id as Mode, item.label)
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <Show when={infinite}>
      <div
        data-slot="infinite-bar"
        class="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5 text-12-regular bg-v2-background-bg-deep border-t border-v2-border-border-muted text-v2-text-text-muted"
      >
        <div class="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-v2-background-bg-layer-02" role="radiogroup" aria-label="Connection">
          <For each={visibleModes(allModes())}>
            {(item) => (
              <button
                type="button"
                role="radio"
                title={item.title}
                aria-checked={selected() === item.id}
                disabled={busy()}
                class="h-6 px-3 rounded-md disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus"
                classList={{
                  "bg-v2-background-bg-accent text-v2-text-text-base": selected() === item.id,
                  "hover:bg-v2-overlay-simple-overlay-hover": selected() !== item.id,
                }}
                onClick={() => void pick(item)}
              >
                {item.label}
              </button>
            )}
          </For>
        </div>

        <button
          type="button"
          class={button}
          title={allModes() ? "Show only Auto and None" : "Show every connection mode here, not only in Status"}
          aria-pressed={allModes()}
          onClick={toggleAll}
        >
          {allModes() ? "Fewer" : "Advanced"}
        </button>
        <button type="button" class={button} title="What works on this computer, and the fix if something does not." onClick={() => void dialog.show(() => <ConnectionDialog />)}>
          Status
        </button>
        <button
          type="button"
          class={button}
          disabled={busy()}
          title="New exit address on the route in use. Keeps your session and the chat, and connects Auto first when nothing is connected."
          onClick={() => void run("Getting a new IP…", () => infinite!.newIp?.() ?? infinite!.resetLimit())}
        >
          New IP
        </button>
        <button
          type="button"
          class={button}
          disabled={busy()}
          title="Free limit already hit? Saves the session aside and renews the IP. Asks before doing it."
          onClick={() => {
            // Same as Rune: it restarts the background service, so a slip of the mouse must not do it.
            if (!window.confirm("Reset the limit?\n\nThe session is saved aside and the background service restarts with a new IP.")) return
            void run("Limit reached — resetting the connection…", () => infinite!.resetLimit())
          }}
        >
          Reset limit
        </button>
        <button
          type="button"
          class={button}
          role="switch"
          aria-checked={auto()}
          title="Rotates the IP when a limit error shows up or the connection drops. Keeps your session."
          onClick={() => saveOptions(!auto())}
        >
          <span class="size-2 shrink-0 rounded-full" classList={{ "bg-green-500": auto(), "bg-v2-text-text-faint": !auto() }} />
          Auto-rotate
        </button>
        <button
          type="button"
          class={button}
          title="Auto JB: a custom project instruction set every request carries, with bundled and saved presets."
          onClick={() => void dialog.show(() => <AgentsMdDialog />)}
        >
          Auto JB
        </button>
        <button type="button" class={button} title="Connection options, appearance and window size." onClick={() => void dialog.show(() => <SettingsDialog />)}>
          Settings
        </button>

        <span class="ms-auto flex items-center gap-1.5 min-w-0" role="status" aria-live="polite">
          <span
            class="size-2 shrink-0 rounded-full"
            classList={{
              "bg-v2-state-fg-warning animate-pulse": busy(),
              "bg-v2-state-fg-danger": !busy() && result()?.ok === false,
              "bg-green-500": !busy() && result()?.ok !== false,
            }}
          />
          <span class="truncate text-v2-text-text-faint">
            {verboseStatus()
              ? [modeLabel(mode()), result()?.ip && `IP ${result()?.ip}`, result()?.message].filter(Boolean).join(" · ")
              : `${modeLabel(mode())} · ${busy() ? "Changing IP…" : result()?.ok === false ? "Not connected" : "Working"}`}
          </span>
        </span>
      </div>
    </Show>
  )
}
