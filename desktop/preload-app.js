const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopLauncher", {
  launchUrl: (url) => ipcRenderer.send("launch-url", url),
});
