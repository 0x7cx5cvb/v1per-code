import { Effect, Exit, Fiber } from "effect"
import { InfiniteRpcs } from "../../shared/ipc-rpc/infinite"
import {
  applyMode,
  archiveAuth,
  autoConnect,
  setAutoRoute,
  checkIp,
  clearBurned,
  fetchList,
  getMode,
  getOptions,
  getTokenStats,
  autoStatus,
  huntIp,
  agentsMdDeletePreset,
  agentsMdReset,
  agentsMdSavePreset,
  agentsMdSelectPreset,
  agentsMdSetContent,
  agentsMdSetEnabled,
  agentsMdState,
  leaveMode,
  forceUnlock,
  lock,
  lockHolder,
  restoreSession,
  pending,
  resumeSession,
  sessionModel,
  setMode,
  setOptions,
  startWatch,
  type Result,
} from "../infinite/infinite"
import { voiceTyping } from "../infinite/dictate"
import { install, plan } from "../infinite/install"
import { wireResult } from "../infinite/ipc-result"
import { deepaiLogin, providerStatus, saveProviders } from "../infinite/providers"
import { BackgroundService, customChannelFile, registrationFile } from "../service/background-service"
import { DesktopCli } from "../service/desktop-cli"

// The RPC schema carries the engine as a string; only the three real values reach the saved settings.
const warpEngineOf = (value: string): "auto" | "client" | "builtin" =>
  value === "client" || value === "builtin" ? value : "auto"

export const infiniteHandlers = InfiniteRpcs.toLayer(
  Effect.gen(function* () {
    const background = yield* BackgroundService.Service
    const desktopCli = yield* DesktopCli.Service
    const runFork = Effect.runForkWith(yield* Effect.context())

    // This CLI registers under its own channel name, so stopping must look in that file, not the default one.
    const stopService = Effect.gen(function* () {
      const cli = yield* desktopCli.resolve
      yield* Effect.tryPromise(async () => {
        const client = await import("@opencode/client/service")
        await client.Service.stop({ file: registrationFile() ?? customChannelFile(cli.version) })
      })
    })
    const startService = Effect.asVoid(background.reconnect)

    // The service reads its proxy environment only when it starts. Where the proxy URL is already known (WARP, Tor,
    // None) it starts while the network work runs, instead of after it.
    const withService = (network: () => Promise<Result>) =>
      Effect.gen(function* () {
        // The service only ever sees a local address (the door or a bridge), so it starts while the network work runs.
        const [result] = yield* Effect.all([Effect.tryPromise(network), startService], { concurrency: 2 })
        return result
      })

    // One action at a time: the lock is taken before anything is stopped. The name goes into the message, so a busy
    // answer says what is busy, and the timeout guarantees the lock is released even if the body never settles.
    // The action currently owning the lock, so Stop can interrupt it instead of only waiting for the four-minute
    // timeout. Interruption runs the finalizers, including the lock release.
    let active: Fiber.Fiber<Result, unknown> | undefined
    const guarded = (name: string, body: Effect.Effect<Result, unknown>): Effect.Effect<Result> => {
      const release = lock(name)
      if (!release) return Effect.succeed({ ok: false, message: `Another action is still running: ${lockHolder()}.` })
      const run = body.pipe(
        Effect.timeoutOrElse({
          duration: "4 minutes",
          orElse: () =>
            Effect.succeed<Result>({ ok: false, message: `${name} took too long and was released. Try again.` }),
        }),
        Effect.catch((error) =>
          Effect.succeed<Result>({ ok: false, message: error instanceof Error ? error.message : String(error) }),
        ),
        Effect.ensuring(Effect.sync(release)),
      )
      return Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(run, { startImmediately: true })
        active = fiber
        const exit = yield* Fiber.await(fiber)
        if (active === fiber) active = undefined
        return Exit.isSuccess(exit) ? exit.value : { ok: false, message: `${name} stopped.` }
      })
    }

    // "AUTO" is the engine's ordered search (WARP, Psiphon, Lantern, URnetwork, Tor, Proxy, then Direct), shared with Rune.
    // Any other mode is picked by name, and turns Auto's fallback off.
    const setModeFlow = (mode: Parameters<typeof applyMode>[0] | "AUTO") =>
      guarded(`switching to ${mode}`,
        Effect.gen(function* () {
          if (mode === "AUTO") {
            yield* stopService
            return yield* withService(() => autoConnect())
          }
          setAutoRoute(false)
          const previous = getMode()
          yield* stopService
          yield* Effect.tryPromise(() => setMode(mode))
          // Leaving Mullvad or Windscribe disconnects that client.
          yield* Effect.tryPromise(() => leaveMode(previous, mode))
          return yield* withService(() => applyMode(mode))
        }),
      )

    // "New IP": rotates the route in use and tests the new address on a throwaway probe session, so a press
    // reports an address that really answers instead of one that is already spent. With nothing connected it
    // connects the same route the Auto button takes first.
    const newIpFlow = () =>
      guarded("getting a new IP",
        Effect.gen(function* () {
          const cli = yield* desktopCli.resolve
          const mode = getMode()
          if (!mode || mode === "NONE") {
            // Direct has no IP to change. Auto searches for a route again; a picked Direct stays Direct.
            if (!getOptions().autoRoute)
              return { ok: false, message: "None is a direct connection: it has no IP to change. Pick a route first." } satisfies Result
            yield* stopService
            return yield* withService(() => autoConnect())
          }
          return yield* withService(() => huntIp(cli.command, true))
        }),
      )

    // "Reset limit": the session is archived while the service is stopped, then the IP is renewed and the new
    // address is tested the same way, so the chat does not come back to a route that still answers "limit".
    const resetFlow = () =>
      guarded("resetting the limit",
        Effect.gen(function* () {
          const cli = yield* desktopCli.resolve
          yield* stopService
          const archived = yield* Effect.tryPromise(archiveAuth)
          const mode = getMode()
          if (!mode || mode === "NONE") {
            yield* Effect.tryPromise(() => setMode("WARP"))
            yield* Effect.tryPromise(() => leaveMode(mode, "WARP"))
          }
          const net = yield* withService(() => huntIp(cli.command, true))
          const note = archived ? "Session saved and removed. " : "No session found. "
          return { ...net, message: note + net.message }
        }),
      )

    const restoreFlow = () =>
      guarded("restoring the session",
        Effect.gen(function* () {
          yield* stopService
          const result = yield* Effect.tryPromise(restoreSession)
          yield* startService
          return result
        }),
      )

    // Auto-rotate keeps the session and the service running. The IPs are tried on throwaway probe sessions; the chat
    // is only touched once one works, so a failed rotation never blanks the conversation or logs the account out.
    const limitFlow = (sessionID: string) =>
      guarded("recovering from the free limit",
        Effect.gen(function* () {
          const started = Date.now()
          autoStatus("free limit reached, changing the IP…")
          // The hunt probes with the CLI itself, so the account the chat will use is what gets tested: an IP that
          // answers "limit" is rejected and the next one is tried, instead of handing the chat an exit already spent.
          const cli = yield* desktopCli.resolve
          // Test the same model and allowance the chat uses, on a temporary session, even in fast mode.
          const model = yield* Effect.promise(() => sessionModel(sessionID).catch(() => undefined))
          const net = yield* Effect.tryPromise(() => huntIp(cli.command, true, model))
          if (!net.ok) return net

          if (sessionID) pending.add(sessionID)
          const chats = [...pending]
          pending.clear()
          const seconds = ((Date.now() - started) / 1000).toFixed(1)
          if (!chats.length) {
            autoStatus(`new IP ${net.ip ?? ""} works in ${seconds}s, no chat to resume`, true)
            return net
          }
          autoStatus(`new IP ${net.ip ?? ""} works, resuming ${chats.length} chat(s)…`)
          const results = yield* Effect.promise(() =>
            Promise.all(chats.map((id) => resumeSession(id).catch(() => false))),
          )
          const sent = results.filter(Boolean).length
          console.info(`[auto-rotate] ${chats.length} chat(s) resumed in ${seconds}s (${sent} resumed)`)
          autoStatus(
            sent === chats.length
              ? `new IP ${net.ip ?? ""} in ${seconds}s, ${sent} chat(s) resumed`
              : `new IP ${net.ip ?? ""} in ${seconds}s, ${sent} of ${chats.length} chat(s) resumed`,
            true,
          )
          return net
        }),
      )

    // Failed hunts in a row. The chats stay waiting and are retried a little later, then reported for the user.
    let failedHunts = 0
    const trigger = startWatch((sessionID) =>
      void runFork(
        limitFlow(sessionID).pipe(
          Effect.tap((net) =>
            Effect.sync(() => {
              if (net.ok) {
                failedHunts = 0
                // A chat that reached the limit while this rotation was resuming the others starts its own rotation.
                if (pending.size) trigger("chats waiting")
                return
              }
              if (!pending.size) return
              if (failedHunts < 3) {
                failedHunts++
                autoStatus(`no working IP (${net.message}), retrying in 60 s (${failedHunts}/3)`)
                setTimeout(() => trigger("retry after a failed IP"), 60_000)
                return
              }
              failedHunts = 0
              autoStatus(`no working IP after 3 tries: send "continue" yourself in ${pending.size} chat(s)`, true)
              pending.clear()
            }),
          ),
        ),
      ),
      // The chat is retrying the free limit itself: change the IP and test it on a throwaway session, so the
      // resend goes out on an address that answers instead of the next spent one in the pool.
      () =>
        void runFork(
          guarded(
            "changing the IP",
            Effect.gen(function* () {
              const cli = yield* desktopCli.resolve
              const started = Date.now()
              const net = yield* Effect.tryPromise(() => huntIp(cli.command, true))
              const seconds = ((Date.now() - started) / 1000).toFixed(1)
              autoStatus(
                net.ok ? `new IP ${net.ip ?? ""} in ${seconds}s, the chat resends on it` : `IP change failed: ${net.message}`,
                true,
              )
              return net
            }),
          ),
        ),
    )

    // A provider file that is unreadable, a network failure or a rejected sign-in is an answer, not an IPC defect:
    // the dialog shows the message instead of the window's "Desktop IPC handler failed" page.
    const recover = <A>(effect: Effect.Effect<A>, fallback: A) =>
      effect.pipe(Effect.catchCause(() => Effect.succeed(fallback)))
    const emptyProviders = {
      deepai: false,
      deepaiKey: false,
      omniroute: false,
      omnirouteKey: false,
      omnirouteUrl: "",
    }

    return InfiniteRpcs.of({
      InfiniteGetMode: () => Effect.sync(getMode),
      InfiniteSetMode: ({ mode }) => setModeFlow(mode).pipe(Effect.map(wireResult)),
      InfiniteResetLimit: () => resetFlow().pipe(Effect.map(wireResult)),
      InfiniteNewIp: () => newIpFlow().pipe(Effect.map(wireResult)),
      InfiniteProvidersStatus: () => recover(Effect.promise(() => providerStatus()), emptyProviders),
      InfiniteProvidersSave: (input: { deepaiKey: string; omnirouteUrl: string; omnirouteKey: string }) =>
        Effect.gen(function* () {
          const saved = yield* recover(
            Effect.promise(() => saveProviders(input)),
            { ok: false, message: "The provider settings could not be saved." } satisfies Result,
          )
          if (saved.ok) yield* background.reconnect.pipe(Effect.catchCause(() => Effect.void))
          return saved
        }),
      InfiniteProvidersDeepAILogin: () =>
        Effect.gen(function* () {
          const result = yield* recover(
            Effect.promise(() => deepaiLogin()),
            { ok: false, message: "The DeepAI sign-in could not be completed." } satisfies Result,
          )
          if (result.ok) yield* background.reconnect.pipe(Effect.catchCause(() => Effect.void))
          return result
        }),
      InfiniteStop: () =>
        Effect.gen(function* () {
          const fiber = active
          active = undefined
          const holder = forceUnlock()
          if (fiber) yield* Fiber.interrupt(fiber)
          return { ok: true, message: holder ? `Stopped ${holder}.` : "Nothing was running." }
        }).pipe(Effect.map(wireResult)),
      InfiniteRestoreSession: () => restoreFlow().pipe(Effect.map(wireResult)),
      InfiniteAutoRotate: ({ sessionID }) => Effect.sync(() => trigger("limit reached", sessionID)),
      InfiniteFetchList: ({ url }) => Effect.promise(() => fetchList(url)),
      InfiniteAgentsMdState: () => Effect.sync(agentsMdState),
      InfiniteAgentsMdSetEnabled: ({ enabled }) => Effect.sync(() => agentsMdSetEnabled(enabled)),
      InfiniteAgentsMdSetContent: ({ content }) => Effect.sync(() => agentsMdSetContent(content)),
      InfiniteAgentsMdReset: () => Effect.sync(agentsMdReset),
      InfiniteAgentsMdSavePreset: ({ name, content }) => Effect.sync(() => agentsMdSavePreset(name, content)),
      InfiniteAgentsMdDeletePreset: ({ id }) => Effect.sync(() => agentsMdDeletePreset(id)),
      InfiniteAgentsMdSelectPreset: ({ id }) => Effect.sync(() => agentsMdSelectPreset(id)),
      InfiniteDictate: () => Effect.promise(voiceTyping).pipe(Effect.map(wireResult)),
      InfiniteClearBurned: () => Effect.promise(clearBurned).pipe(Effect.map(wireResult)),
      InfiniteCheckIp: () => Effect.promise(checkIp).pipe(Effect.map(wireResult)),
      InfiniteGetOptions: () => Effect.sync(getOptions),
      InfiniteGetTokenStats: () => Effect.sync(getTokenStats),
      InfiniteSetOptions: (options) =>
        Effect.promise(() =>
          setOptions({ ...options, warpEngine: warpEngineOf(options.warpEngine) }).then(getOptions),
        ),
      InfiniteToolPlan: ({ tool }) => Effect.promise(() => plan(tool)),
      InfiniteToolInstall: ({ tool, confirmed }) => Effect.promise(() => install(tool, confirmed)).pipe(Effect.map(wireResult)),
    })
  }),
)
