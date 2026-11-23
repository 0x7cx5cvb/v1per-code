import { createSignal, onMount, Show } from "solid-js"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { usePlatform } from "@/runtime/platform/platform"

const field =
  "w-full px-3.5 py-2.5 rounded-xl text-13-regular bg-v2-background-bg-layer-02 text-v2-text-text-base border border-v2-border-border-muted focus:outline-none focus:border-v2-background-bg-accent"
const primary =
  "px-4 py-2 rounded-xl text-13-regular transition-colors disabled:opacity-50 bg-v2-background-bg-accent text-v2-text-text-base"

/**
 * DeepAI and OmniRoute are shipped as provider definitions with the desktop app, but their accounts cannot be:
 * each computer needs its own key. This window writes those keys to the normal opencode.json, so the official CLI
 * (the one the free tier accepts) can show both providers without installing or editing files by hand.
 */
export function ProviderDialog() {
  const infinite = usePlatform().infinite
  const [deepaiKey, setDeepaiKey] = createSignal("")
  const [omnirouteUrl, setOmnirouteUrl] = createSignal("https://omniroute.jekooo.dpdns.org/v1")
  const [omnirouteKey, setOmnirouteKey] = createSignal("")
  const [state, setState] = createSignal<{ deepai: boolean; deepaiKey: boolean; omniroute: boolean; omnirouteKey: boolean }>({
    deepai: false,
    deepaiKey: false,
    omniroute: false,
    omnirouteKey: false,
  })
  const [busy, setBusy] = createSignal(false)
  const [note, setNote] = createSignal<{ ok: boolean; text: string }>()

  onMount(() => {
    void infinite?.providersStatus().then((status) => {
      if (!status) return
      setState({ deepai: status.deepai, deepaiKey: status.deepaiKey, omniroute: status.omniroute, omnirouteKey: status.omnirouteKey })
      if (status.omnirouteUrl) setOmnirouteUrl(status.omnirouteUrl)
    })
  })

  const save = async () => {
    if (!infinite || busy()) return
    setBusy(true)
    setNote({ ok: true, text: "Saving and restarting the service…" })
    try {
      const saved = await infinite.providersSave({
        deepaiKey: deepaiKey(),
        omnirouteUrl: omnirouteUrl(),
        omnirouteKey: omnirouteKey(),
      })
      setNote({ ok: saved.ok, text: saved.message })
      if (saved.ok) {
        setDeepaiKey("")
        setOmnirouteKey("")
        const status = await infinite.providersStatus()
        if (status) setState({ deepai: status.deepai, deepaiKey: status.deepaiKey, omniroute: status.omniroute, omnirouteKey: status.omnirouteKey })
        window.dispatchEvent(new Event("infinite-connection"))
      }
    } catch (error) {
      setNote({ ok: false, text: error instanceof Error ? error.message : String(error) })
    }
    setBusy(false)
  }

  return (
    <Show when={infinite}>
      <Dialog size="wide">
        <DialogHeader>
          <DialogTitleGroup
            title="Providers"
            description="DeepAI and OmniRoute are included with the desktop app. Enter your account keys once on this computer; they stay in your local opencode.json."
          />
        </DialogHeader>
        <DialogBody class="min-h-0">
          <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-5 px-6 pb-6 pt-2">
            <section class="flex flex-col gap-3 rounded-2xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-5">
              <div class="flex flex-col gap-1">
                <h3 class="text-13-medium text-v2-text-text-base">
                  DeepAI
                  <span class="ms-2 text-12-regular text-v2-text-text-faint">{state().deepai ? (state().deepaiKey ? "configured" : "listed — add a key") : "not listed"}</span>
                </h3>
                <p class="text-12-regular text-v2-text-text-faint">
                  API key from your DeepAI account. Leave it empty to keep the key already saved. DeepAI may tie the key
                  to the account that created it.
                </p>
              </div>
              <input
                class={field}
                type="password"
                autocomplete="off"
                placeholder={state().deepai ? "Leave empty to keep the saved key" : "DeepAI API key"}
                value={deepaiKey()}
                onInput={(event) => setDeepaiKey(event.currentTarget.value)}
              />
            </section>

            <section class="flex flex-col gap-3 rounded-2xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-5">
              <div class="flex flex-col gap-1">
                <h3 class="text-13-medium text-v2-text-text-base">
                  OmniRoute
                  <span class="ms-2 text-12-regular text-v2-text-text-faint">{state().omniroute ? (state().omnirouteKey ? "configured" : "listed — add a key") : "not listed"}</span>
                </h3>
                <p class="text-12-regular text-v2-text-text-faint">
                  Your OpenAI-compatible gateway. Its models are included in the app profile; the service reads the
                  address and key from your local configuration.
                </p>
              </div>
              <input
                class={field}
                type="url"
                placeholder="https://omniroute.example.com/v1"
                value={omnirouteUrl()}
                onInput={(event) => setOmnirouteUrl(event.currentTarget.value)}
              />
              <input
                class={field}
                type="password"
                autocomplete="off"
                placeholder={state().omniroute ? "Leave empty to keep the saved key" : "OmniRoute API key"}
                value={omnirouteKey()}
                onInput={(event) => setOmnirouteKey(event.currentTarget.value)}
              />
            </section>

            <div class="flex flex-wrap items-center gap-3">
              <button type="button" class={primary} disabled={busy()} onClick={() => void save()}>
                {busy() ? "Saving…" : "Save providers"}
              </button>
              <Show when={note()}>
                <span
                  class="text-13-regular"
                  classList={{ "text-v2-text-text-muted": note()?.ok, "text-v2-state-fg-danger": note()?.ok === false }}
                  role="status"
                >
                  {note()?.text}
                </span>
              </Show>
            </div>
          </div>
        </DialogBody>
      </Dialog>
    </Show>
  )
}
