import { expect, mock, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const root = mkdtempSync(path.join(os.tmpdir(), "oc-providers-"))
mkdirSync(path.join(root, "resources"), { recursive: true })
mkdirSync(path.join(root, "config", "opencode"), { recursive: true })
writeFileSync(
  path.join(root, "resources", "provider-profile.json"),
  JSON.stringify({
    provider: {
      deepai: { name: "DeepAI", settings: { baseURL: "https://api.deepai.org/deepai_code" }, models: { one: { name: "One" } } },
      omniroute: { name: "OmniRoute", settings: { baseURL: "https://old.example/v1" }, models: { two: { name: "Two" } } },
    },
  }),
)
process.env.XDG_CONFIG_HOME = path.join(root, "config")
const electron = { app: { getAppPath: () => root, getPath: () => root, once: () => undefined } }
mock.module("electron", () => ({ ...electron, default: electron }))
const { providerStatus, saveProviders } = await import("./providers")

test("saving providers writes only the local config and keeps the shipped model profile", async () => {
  const saved = await saveProviders({
    deepaiKey: "deepai-key",
    omnirouteUrl: "https://gateway.example/v1/",
    omnirouteKey: "omni-key",
  })
  expect(saved.ok).toBe(true)
  const file = path.join(root, "config", "opencode", "opencode.json")
  const config = JSON.parse(readFileSync(file, "utf8"))
  expect(config.provider.deepai.settings.apiKey).toBe("deepai-key")
  expect(config.provider.deepai.models.one.name).toBe("One")
  expect(config.provider.omniroute.settings.baseURL).toBe("https://gateway.example/v1")
  expect(config.provider.omniroute.settings.apiKey).toBe("omni-key")
  expect(config.provider.omniroute.models.two.name).toBe("Two")
  expect(await providerStatus()).toEqual({ deepai: true, omniroute: true, omnirouteUrl: "https://gateway.example/v1" })
})
