const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopToolbar", {
  toggleGhostMode: () => ipcRenderer.send("toggle-ghost-mode"),
  toggleAlwaysOnTop: () => ipcRenderer.send("toggle-always-on-top"),
  setOpacity: (val) => ipcRenderer.send("set-opacity", val),
  openLauncher: () => ipcRenderer.send("open-launcher"),
  reloadApp: () => ipcRenderer.send("reload-app"),
  minimize: () => ipcRenderer.send("window-minimize"),
  hide: () => ipcRenderer.send("window-hide"),
  close: () => ipcRenderer.send("window-close"),
  dragStart: (pos) => ipcRenderer.send("window-drag-start", pos),
  dragMove: (pos) => ipcRenderer.send("window-drag-move", pos),
  dragEnd: () => ipcRenderer.send("window-drag-end"),
  onStateUpdated: (cb) => ipcRenderer.on("state-updated", (_e, state) => cb(state)),
});
