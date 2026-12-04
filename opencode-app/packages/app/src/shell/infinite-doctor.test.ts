import { expect, test } from "bun:test"
import { fixConnection } from "./infinite-doctor"
import type { Platform } from "@/runtime/platform/platform"

type Infinite = NonNullable<Platform["infinite"]>

// A computer described by what it has; setMode answers ok only for the modes in `works`, and every call is recorded.
function computer(input: {
  mode?: string
  warp?: boolean
  engine?: "auto" | "builtin" | "client"
  socks?: string
  custom?: string
  works: string[]
  direct?: boolean
}) {
  const tried: string[] = []
  const infinite = {
    getMode: async () => input.mode ?? "NONE",
    checkIp: async () => (input.direct ? { ok: true, ip: "1.1.1.1", message: "" } : { ok: false, message: "down" }),
    getOptions: async () => ({ socks: input.socks ?? "", custom: input.custom ?? "", warpEngine: input.engine ?? "auto" }),
    toolPlan: async () => ({ installed: input.warp === true }),
    setMode: async (mode: string) => {
      tried.push(mode)
      return input.works.includes(mode) ? { ok: true, message: "ok", ip: "9.9.9.9" } : { ok: false, message: "no" }
    },
  } as unknown as Infinite
  return { infinite, tried }
}

test("an already working connection is left alone", async () => {
  const pc = computer({ mode: "WARP", direct: true, works: [] })
  const outcome = await fixConnection(pc.infinite, () => undefined)
  expect(outcome).toMatchObject({ ok: true, mode: "WARP", ip: "1.1.1.1" })
  expect(pc.tried).toEqual([])
})

test("from scratch: WARP first, then Tor, Psiphon, Lantern and URnetwork, and direct as the last resort", async () => {
  const warp = computer({ warp: true, works: ["WARP"] })
  expect((await fixConnection(warp.infinite, () => undefined, true)).mode).toBe("WARP")

  // The built-in tunnel ships with the app: WARP is usable even when the Cloudflare client is absent.
  const builtin = computer({ warp: false, works: ["WARP"] })
  expect((await fixConnection(builtin.infinite, () => undefined, true)).mode).toBe("WARP")
  expect(builtin.tried).toEqual(["WARP"])

  // Only an explicit Cloudflare-app choice can make WARP unavailable.
  const noWarp = computer({ warp: false, engine: "client", works: ["TOR"] })
  expect((await fixConnection(noWarp.infinite, () => undefined, true)).mode).toBe("TOR")
  expect(noWarp.tried).toEqual(["TOR"])

  const bad = computer({ warp: true, works: ["NONE"] })
  expect((await fixConnection(bad.infinite, () => undefined, true)).mode).toBe("NONE")
  expect(bad.tried).toEqual(["WARP", "TOR", "PSIPHON", "LANTERN", "URNETWORK", "NONE"])
})

test("a dead current mode is retried first, and the user's own lists come before Tor", async () => {
  const pc = computer({ mode: "SOCKS", socks: "h:1", custom: "p:1", warp: true, works: ["PROXY"] })
  const outcome = await fixConnection(pc.infinite, () => undefined)
  expect(outcome).toMatchObject({ ok: true, mode: "PROXY" })
  expect(pc.tried).toEqual(["SOCKS", "WARP", "PROXY"])
})

test("a background repair never leaves the chosen route for Direct", async () => {
  const pc = computer({ mode: "WARP", warp: true, works: ["NONE"] })
  const outcome = await fixConnection(pc.infinite, () => undefined, false, true)
  expect(outcome).toMatchObject({ ok: false, mode: "WARP" })
  expect(pc.tried).toEqual(["WARP", "TOR", "PSIPHON", "LANTERN", "URNETWORK", "WARP"])
})

test("when nothing connects, the outcome says why", async () => {
  const pc = computer({ engine: "client", works: [] })
  const outcome = await fixConnection(pc.infinite, () => undefined, true)
  expect(outcome.ok).toBe(false)
  expect(outcome.message).toContain("Tor could not connect: no")
})
