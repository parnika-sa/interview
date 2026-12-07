const { spawn, execFileSync } = require("child_process");
const path = require("path");

function resolveElectronPath() {
  try {
    return require("electron");
  } catch (err) {
    const installerPath = path.join(__dirname, "node_modules", "electron", "install.js");
    console.log("⬇️ Electron binary missing (blocked by npm install-scripts). Downloading automatically...");
    execFileSync(process.execPath, [installerPath], { stdio: "inherit" });
    delete require.cache[require.resolve("electron")];
    return require("electron");
  }
}

const electronPath = resolveElectronPath();

// Ensure parent IDE/terminal ELECTRON_RUN_AS_NODE does not disable Electron APIs
const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

const extraArgs = process.argv.slice(2);
const attachConsole = extraArgs.includes("--smoke-test") || extraArgs.includes("--attach");
const args = [path.join(__dirname, "main.js"), ...extraArgs];

if (attachConsole) {
  const child = spawn(electronPath, args, {
    env: cleanEnv,
    stdio: "inherit",
  });
  child.on("exit", (code) => {
    process.exit(code ?? 0);
  });
} else {
  // Detach silently so CMD window can exit immediately without staying on Taskbar
  const child = spawn(electronPath, args, {
    env: cleanEnv,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  process.exit(0);
}
