const { spawn } = require("child_process");
const electronPath = require("electron");
const path = require("path");

// Ensure parent IDE/terminal ELECTRON_RUN_AS_NODE does not disable Electron APIs
const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

const args = [path.join(__dirname, "main.js"), ...process.argv.slice(2)];
const child = spawn(electronPath, args, {
  env: cleanEnv,
  stdio: "inherit",
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
