import { describe, expect, test } from "bun:test"
import { deflateRawSync } from "node:zlib"
import { CliDownload } from "./cli-download"

// A stored/deflated ZIP built by hand: the reader is the artifact under test, so it must not depend on a writer.
function zip(files: { name: string; body: string }[], method: 0 | 8) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0

  for (const file of files) {
    const raw = Buffer.from(file.body, "utf8")
    const data = method === 0 ? raw : deflateRawSync(raw)
    const name = Buffer.from(file.name, "utf8")

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)

    offset += 30 + name.length + data.length
  }

  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)

  return Buffer.concat([...locals, directory, end])
}

describe("unzipEntry", () => {
  test("reads a deflated entry among others", () => {
    const archive = zip([{ name: "readme.txt", body: "ignore me" }, { name: "opencode.exe", body: "MZ-binary-bytes" }], 8)
    expect(CliDownload.unzipEntry(archive, "opencode.exe").toString("utf8")).toBe("MZ-binary-bytes")
  })

  test("reads a stored entry", () => {
    const archive = zip([{ name: "opencode", body: "stored payload" }], 0)
    expect(CliDownload.unzipEntry(archive, "opencode").toString("utf8")).toBe("stored payload")
  })

  test("refuses an entry that is not there and an archive without its end record", () => {
    expect(() => CliDownload.unzipEntry(zip([{ name: "a", body: "b" }], 8), "opencode.exe")).toThrow("is not in the archive")
    expect(() => CliDownload.unzipEntry(Buffer.alloc(64), "opencode.exe")).toThrow("end of central directory not found")
  })
})

describe("feed", () => {
  test("reads the version and builds the asset url per platform", () => {
    expect(CliDownload.feedVersion("files:\n  - url: x\nversion: 2.3.2\n")).toBe("2.3.2")
    expect(CliDownload.feedVersion("version: '2.3.2'\n")).toBe("2.3.2")
    expect(CliDownload.feedVersion("files: []\n")).toBeUndefined()

    expect(CliDownload.assetUrl("2.3.2", { os: "windows", arch: "x64" })).toBe(
      "https://opencode.ai/files/bin/2.3.2/opencode-windows-x64.zip",
    )
    expect(CliDownload.feedName({ os: "darwin", arch: "arm64" })).toBe("latest-mac.yml")
    expect(CliDownload.executableName({ os: "windows", arch: "x64" })).toBe("opencode.exe")
  })

  test("maps the runtime platform and refuses the ones it does not know", () => {
    expect(CliDownload.target("win32", "x64")).toEqual({ os: "windows", arch: "x64" })
    expect(CliDownload.target("linux", "arm64")).toEqual({ os: "linux", arch: "arm64" })
    expect(CliDownload.target("freebsd", "x64")).toBeUndefined()
    expect(CliDownload.target("win32", "ia32")).toBeUndefined()
  })
})
