import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, posix, resolve, win32 } from "node:path";
import { describe, it } from "node:test";
import {
  buildLaunchArgs,
  isProcessAlive,
  isProfileLocked,
  isZenProcessRunning,
  launchZen,
  parsePosixLockPid,
  resolvedProfilePath,
  terminateZenProcess,
  waitForProcessExit,
  ZEN_PROCESS_NAMES,
  zenCandidates,
} from "../../src/zen/launcher.js";

const dataDir = join("D:", "zen-mcp-data");
const posixOnly = process.platform === "win32" ? "POSIX only" : false;
const windowsOnly = process.platform === "win32" ? false : "Windows only";

describe("Zen executable candidates", () => {
  it("uses standard install locations on Windows, macOS, and Linux", () => {
    assert.deepEqual(zenCandidates("win32", {}, "C:\\Users\\tester"), [
      win32.join("C:\\Program Files", "Zen Browser", "zen.exe"),
      win32.join("C:\\Program Files (x86)", "Zen Browser", "zen.exe"),
      win32.join("C:\\Users\\tester", "AppData", "Local", "Programs", "Zen Browser", "zen.exe"),
      win32.join("C:\\Users\\tester", "AppData", "Local", "Zen Browser", "zen.exe"),
    ]);
    assert.deepEqual(zenCandidates("darwin", {}, "/Users/tester"), [
      "/Applications/Zen Browser.app/Contents/MacOS/zen",
      posix.join("/Users/tester", "Applications", "Zen Browser.app", "Contents", "MacOS", "zen"),
    ]);
    assert.deepEqual(zenCandidates("linux", {}, "/home/tester"), [
      "/usr/bin/zen",
      "/usr/bin/zen-browser",
      "/opt/zen/zen",
      "/usr/lib/zen/zen",
      "/var/lib/flatpak/exports/bin/app.zen_browser.zen",
      posix.join("/home/tester", ".local/share/flatpak/exports/bin/app.zen_browser.zen"),
      "/snap/bin/zen-browser",
    ]);
  });

  it("uses Windows install environment variables", () => {
    const candidates = zenCandidates(
      "win32",
      { ProgramFiles: "D:\\Apps", "ProgramFiles(x86)": "E:\\Apps32", LOCALAPPDATA: "C:\\Users\\tester\\Local" },
      "C:\\Users\\tester"
    );
    assert.equal(candidates[0], win32.join("D:\\Apps", "Zen Browser", "zen.exe"));
    assert.equal(candidates[1], win32.join("E:\\Apps32", "Zen Browser", "zen.exe"));
    assert.equal(candidates[2], win32.join("C:\\Users\\tester\\Local", "Programs", "Zen Browser", "zen.exe"));
  });
});

describe("launcher profile selection", () => {
  it("uses a dedicated agent profile by default", () => {
    assert.equal(
      resolvedProfilePath({ dataDir }),
      join(dataDir, "agent-profile")
    );
  });

  it("resolves an explicit profile path", () => {
    assert.equal(
      resolvedProfilePath({ dataDir, profilePath: "relative-profile" }),
      resolve("relative-profile")
    );
  });

  it("uses the normal profile only when opted in", () => {
    assert.equal(resolvedProfilePath({ dataDir, useDefaultProfile: true }), null);
  });

  it("lets an explicit profile win over the normal-profile option", () => {
    assert.equal(
      resolvedProfilePath({
        dataDir,
        profilePath: "agent",
        useDefaultProfile: true,
      }),
      resolve("agent")
    );
  });
});

describe("launcher arguments", () => {
  it("puts the profile and configured flags after -marionette", () => {
    const { args, profile } = buildLaunchArgs({
      dataDir,
      launchArgs: ["--no-remote"],
    });
    assert.equal(profile, join(dataDir, "agent-profile"));
    assert.deepEqual(args, [
      "-marionette",
      "-no-remote",
      "-profile",
      join(dataDir, "agent-profile"),
      "--no-remote",
    ]);
  });

  it("appends per-call arguments last", () => {
    const { args } = buildLaunchArgs(
      { dataDir, launchArgs: ["--no-remote"] },
      ["--headless", "--new-instance"]
    );
    assert.deepEqual(args.slice(-2), ["--headless", "--new-instance"]);
  });

  it("does not pass a profile for the normal profile", () => {
    const { args, profile } = buildLaunchArgs({
      dataDir,
      useDefaultProfile: true,
    });
    assert.equal(profile, null);
    assert.deepEqual(args, ["-marionette", "-no-remote"]);
  });
});

describe("launcher ownership guard", () => {
  it("refuses to launch when Marionette is already open", async () => {
    const server = net.createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    try {
      await assert.rejects(
        launchZen({
          config: {
            zenPath: process.execPath,
            profilePath: join(dataDir, "agent-profile"),
            useDefaultProfile: false,
            dataDir,
            launchTimeoutMs: 1_000,
            marionettePort: address.port,
            launchArgs: [],
          },
          wait: false,
        }),
        /Marionette is already listening/
      );
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
});

describe("Zen process names", () => {
  it("covers the common Linux and macOS executable names", () => {
    assert.deepEqual(ZEN_PROCESS_NAMES, [
      "zen",
      "zen-bin",
      "zen-browser",
      "zen_browser",
      "zenbrowser",
    ]);
  });
});

describe("Zen process detection", { skip: process.platform === "win32" ? "POSIX process names" : false }, () => {
  it("detects a live process by its exact Zen process name", async () => {
    const child = spawn(
      process.execPath,
      ["-e", `process.title = ${JSON.stringify(ZEN_PROCESS_NAMES[3])}; setInterval(() => {}, 1000)`],
      { detached: true, stdio: "ignore", windowsHide: true }
    );
    child.unref();
    try {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && !isZenProcessRunning()) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(isZenProcessRunning(), true);
    } finally {
      terminateZenProcess(child.pid);
      if (child.pid) await waitForProcessExit(child.pid, 3_000);
    }
  });
});

describe("launcher process cleanup", () => {
  it("terminates the complete detached process group", async () => {
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { detached: true, stdio: "ignore", windowsHide: true }
    );
    child.unref();
    assert.ok(child.pid);
    try {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && !isProcessAlive(child.pid)) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(isProcessAlive(child.pid), true);
    } finally {
      terminateZenProcess(child.pid);
    }
    assert.equal(await waitForProcessExit(child.pid, 3_000), true);
  });

  it("stops a browser process when Marionette times out", {
    skip: process.platform === "win32" ? "POSIX executable fixture" : false,
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "zen-mcp-timeout-"));
    const executable = join(dir, "fake-zen");
    const pidFile = join(dir, "pid");
    writeFileSync(
      executable,
      `#!/bin/sh\nprintf '%s' "$$" > '${pidFile}'\nexec sleep 30\n`,
      "utf8"
    );
    chmodSync(executable, 0o755);
    let pid: number | undefined;
    try {
      await assert.rejects(
        launchZen({
          config: {
            zenPath: executable,
            profilePath: join(dir, "profile"),
            useDefaultProfile: false,
            dataDir: dir,
            launchTimeoutMs: 1_000,
            marionettePort: 0,
            launchArgs: [],
          },
        }),
        /did not open Marionette.*launch attempt was stopped/
      );
      pid = Number(readFileSync(pidFile, "utf8"));
      assert.ok(pid > 0);
      assert.equal(await waitForProcessExit(pid, 3_000), true);
    } finally {
      terminateZenProcess(pid);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("POSIX profile lock targets", () => {
  it("reads the trailing PID from a lock target", () => {
    assert.equal(parsePosixLockPid("127.0.0.1:+12345"), 12345);
    assert.equal(parsePosixLockPid("host.local:+987"), 987);
    assert.equal(parsePosixLockPid("192.168.1.20:4321"), 4321);
  });

  it("rejects targets without a usable PID", () => {
    assert.equal(parsePosixLockPid(""), null);
    assert.equal(parsePosixLockPid("no-pid-here"), null);
    assert.equal(parsePosixLockPid("host:+0"), null);
  });
});

describe("POSIX profile locks", { skip: posixOnly }, () => {
  const withProfile = (run: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "zen-mcp-lock-"));
    try {
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("reports a lock held by a live process", () => {
    withProfile((dir) => {
      symlinkSync(`127.0.0.1:+${process.pid}`, join(dir, ".parentlock"));
      assert.equal(isProfileLocked(dir), true);
    });
  });

  it("ignores a stale lock whose process has exited", () => {
    const child = spawnSync(process.execPath, ["-e", ""]);
    assert.ok(child.pid);
    withProfile((dir) => {
      symlinkSync(`127.0.0.1:+${child.pid}`, join(dir, "lock"));
      assert.equal(isProfileLocked(dir), false);
    });
  });

  it("reports an unlocked profile when no lock exists", () => {
    withProfile((dir) => {
      assert.equal(isProfileLocked(dir), false);
    });
  });
});

describe("Windows profile locks", { skip: windowsOnly }, () => {
  const withProfile = async (run: (dir: string) => Promise<void> | void) => {
    const dir = mkdtempSync(join(tmpdir(), "zen-mcp-win-lock-"));
    try {
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("reports a parent.lock held with an exclusive Windows file handle", async () => {
    await withProfile(async (dir) => {
      const lock = join(dir, "parent.lock");
      const script = join(dir, "hold-lock.ps1");
      writeFileSync(lock, "", "utf8");
      writeFileSync(
        script,
        [
          "param([string]$lockPath)",
          "$stream = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)",
          "[Console]::Out.WriteLine('ready')",
          "[Console]::Out.Flush()",
          "Start-Sleep -Seconds 30",
          "$stream.Dispose()",
        ].join("\n"),
        "utf8"
      );
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, lock],
        { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
      );
      try {
        await new Promise<void>((resolve, reject) => {
          let output = "";
          const timer = setTimeout(() => reject(new Error("PowerShell lock holder timed out")), 15_000);
          child.stdout?.setEncoding("utf8");
          child.stdout?.on("data", (chunk: string) => {
            output += chunk;
            if (output.includes("ready")) {
              clearTimeout(timer);
              resolve();
            }
          });
          child.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
          });
          child.once("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`PowerShell lock holder exited before ready (${code})`));
          });
        });
        assert.equal(isProfileLocked(dir), true);
      } finally {
        terminateZenProcess(child.pid);
        if (child.pid) await waitForProcessExit(child.pid, 5_000);
      }
    });
  });

  it("ignores an existing but unlocked parent.lock file", async () => {
    await withProfile((dir) => {
      writeFileSync(join(dir, "parent.lock"), "", "utf8");
      assert.equal(isProfileLocked(dir), false);
    });
  });
});
