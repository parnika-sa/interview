const {
  app,
  BrowserWindow,
  WebContentsView,
  session,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
} = require("electron");
const path = require("path");
const fs = require("fs");

const TOOLBAR_HEIGHT = 40;
const isSmokeTest = process.argv.includes("--smoke-test");
let configFilePath = null;

function getConfigFile() {
  if (!configFilePath) {
    configFilePath = path.join(app.getPath("userData"), "app-config.json");
  }
  return configFilePath;
}

function loadConfig() {
  let stored = {};
  try {
    const file = getConfigFile();
    if (fs.existsSync(file)) {
      stored = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    } else {
      const legacyFile = path.join(app.getPath("userData"), "copilot-desktop-config.json");
      if (fs.existsSync(legacyFile)) {
        stored = JSON.parse(fs.readFileSync(legacyFile, "utf8")) || {};
      }
    }
  } catch (e) {
    console.warn("Could not read config:", e.message);
  }
  return {
    targetUrl: "",
    alwaysOnTop: true,
    opacity: 0.98,
    ...stored,
    // Always enforce Capture Shield ON at every launch
    ghostMode: true,
  };
}

function saveConfig(partial) {
  const base = appState && typeof appState === "object" ? appState : loadConfig();
  const next = { ...base, ...partial };
  const toPersist = { ...next, ghostMode: true };
  try {
    fs.writeFileSync(getConfigFile(), JSON.stringify(toPersist, null, 2), "utf8");
  } catch (e) {
    console.warn("Could not save config:", e.message);
  }
  return next;
}

let mainWindow = null;
let toolbarView = null;
let appView = null;
let appState = {
  targetUrl: "",
  ghostMode: true,
  alwaysOnTop: true,
  opacity: 0.98,
};
let isWindowHidden = false;

function layoutViews() {
  if (!mainWindow || !toolbarView || !appView) return;
  const { width, height } = mainWindow.getContentBounds();
  toolbarView.setBounds({ x: 0, y: 0, width, height: TOOLBAR_HEIGHT });
  appView.setBounds({
    x: 0,
    y: TOOLBAR_HEIGHT,
    width,
    height: Math.max(0, height - TOOLBAR_HEIGHT),
  });
}

function syncToolbarState() {
  if (!toolbarView || toolbarView.webContents.isDestroyed()) return;
  toolbarView.webContents.send("state-updated", {
    ...appState,
    currentLoadedUrl: appView?.webContents?.getURL() || "",
  });
}

function navigateApp(url) {
  if (!appView || appView.webContents.isDestroyed()) return;
  if (!url) {
    appView.webContents.loadFile(path.join(__dirname, "launcher.html"));
  } else {
    let normalized = url.trim();
    if (!/^https?:\/\//i.test(normalized)) {
      normalized = normalized.startsWith("localhost") ? `http://${normalized}` : `https://${normalized}`;
    }
    appState = saveConfig({ targetUrl: normalized });
    appView.webContents.loadURL(normalized).catch((err) => {
      console.error("Failed to load URL:", normalized, err.message);
      if (appView && !appView.webContents.isDestroyed()) {
        appView.webContents.loadFile(path.join(__dirname, "launcher.html"), {
          query: { error: `Could not reach ${normalized}: ${err.message}` },
        });
      }
    });
  }
  syncToolbarState();
}

function createWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenWidth } = primaryDisplay.workAreaSize;
  const winWidth = Math.min(1260, Math.round(screenWidth * 0.86));
  const winHeight = 760;
  const startX = Math.max(0, Math.round((screenWidth - winWidth) / 2));

  mainWindow = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    x: startX,
    y: 12, // Position right at the top below webcam for natural eye contact
    frame: false,
    resizable: true,
    backgroundColor: "#f8fafc",
    alwaysOnTop: appState.alwaysOnTop,
    skipTaskbar: true,
    title: "Display Utility",
  });

  // Hide from Windows Taskbar and Alt+Tab switcher
  mainWindow.setSkipTaskbar(true);
  // Enable Windows WDA_EXCLUDEFROMCAPTURE (Invisible to Zoom, Teams, Meet, OBS screen sharing)
  mainWindow.setContentProtection(appState.ghostMode);
  mainWindow.setOpacity(appState.opacity);
  if (appState.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, "screen-saver");
  }

  toolbarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "preload-toolbar.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  appView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "preload-app.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const baseUA = appView.webContents.getUserAgent();
  appView.webContents.setUserAgent(`${baseUA} InterviewCopilotDesktop`);

  mainWindow.contentView.addChildView(toolbarView);
  mainWindow.contentView.addChildView(appView);
  layoutViews();

  toolbarView.webContents.loadFile(path.join(__dirname, "toolbar.html"));
  toolbarView.webContents.on("did-finish-load", syncToolbarState);

  appView.webContents.on("did-finish-load", syncToolbarState);
  appView.webContents.on("did-navigate", syncToolbarState);

  if (appState.targetUrl) {
    navigateApp(appState.targetUrl);
  } else {
    navigateApp("");
  }

  if (isSmokeTest) {
    setTimeout(() => {
      console.log(
        "ELECTRON_SMOKE_OK",
        JSON.stringify({
          ghostMode: appState.ghostMode,
          alwaysOnTop: appState.alwaysOnTop,
          skipTaskbar: true,
          title: mainWindow?.getTitle(),
          hasToolbar: !!toolbarView,
          hasAppView: !!appView,
          winBounds: mainWindow?.getBounds(),
        })
      );
      app.quit();
    }, 2000);
  }

  mainWindow.on("resize", layoutViews);
  mainWindow.on("closed", () => {
    mainWindow = null;
    toolbarView = null;
    appView = null;
  });
}

function setupAudioAndPermissions() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler(() => true);
  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = [
      "media",
      "display-capture",
      "clipboard-read",
      "clipboard-sanitized-write",
      "notifications",
      "speaker-selection",
    ];
    callback(allowed.includes(permission));
  });

  // 1-Click Windows System Loopback Audio Handler (Zoom App, MS Teams App, Google Meet + Headphones)
  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"] });
      if (sources && sources.length > 0) {
        callback({ video: sources[0], audio: "loopback" });
      } else {
        callback({});
      }
    } catch (err) {
      console.error("Display media loopback error:", err);
      callback({});
    }
  });
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.setSkipTaskbar(true);
  mainWindow.setContentProtection(appState.ghostMode);
  if (appState.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, "screen-saver");
  }
  isWindowHidden = false;
}

function registerShortcuts() {
  // Global Panic Hide/Show shortcut (works even when VS Code or Zoom is focused)
  globalShortcut.register("CommandOrControl+Shift+H", () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && !isWindowHidden) {
      mainWindow.hide();
      isWindowHidden = true;
    } else {
      showMainWindow();
    }
  });

  // Toggle Capture Shield (Invisible Mode) ON/OFF shortcut
  globalShortcut.register("CommandOrControl+Shift+G", () => {
    if (!mainWindow) return;
    appState = saveConfig({ ghostMode: !appState.ghostMode });
    mainWindow.setContentProtection(appState.ghostMode);
    syncToolbarState();
  });

  // Global Quick Quit shortcut (since taskbar icon is hidden)
  globalShortcut.register("CommandOrControl+Shift+Q", () => {
    app.quit();
  });
}

// IPC Handlers
ipcMain.on("toggle-ghost-mode", () => {
  if (!mainWindow) return;
  appState = saveConfig({ ghostMode: !appState.ghostMode });
  mainWindow.setContentProtection(appState.ghostMode);
  syncToolbarState();
});

ipcMain.on("toggle-always-on-top", () => {
  if (!mainWindow) return;
  appState = saveConfig({ alwaysOnTop: !appState.alwaysOnTop });
  mainWindow.setAlwaysOnTop(appState.alwaysOnTop, "screen-saver");
  syncToolbarState();
});

ipcMain.on("set-opacity", (_event, opacityVal) => {
  if (!mainWindow) return;
  const clamped = Math.min(1, Math.max(0.35, Number(opacityVal) || 1));
  appState = saveConfig({ opacity: clamped });
  mainWindow.setOpacity(clamped);
  syncToolbarState();
});

ipcMain.on("open-launcher", () => {
  if (!appView) return;
  appView.webContents.loadFile(path.join(__dirname, "launcher.html"));
});

ipcMain.on("launch-url", (_event, url) => {
  navigateApp(url);
});

ipcMain.on("reload-app", () => {
  if (appView && !appView.webContents.isDestroyed()) {
    appView.webContents.reloadIgnoringCache();
  }
});

ipcMain.on("window-minimize", () => {
  if (!mainWindow) return;
  mainWindow.hide();
  isWindowHidden = true;
});

ipcMain.on("window-hide", () => {
  if (!mainWindow) return;
  mainWindow.hide();
  isWindowHidden = true;
});

ipcMain.on("window-close", () => {
  mainWindow?.close();
});

// Reliable custom window dragging inside WebContentsView toolbar
let dragOffset = null;
ipcMain.on("window-drag-start", (_event, mouseScreenPos) => {
  if (!mainWindow) return;
  const bounds = mainWindow.getBounds();
  dragOffset = {
    dx: mouseScreenPos.x - bounds.x,
    dy: mouseScreenPos.y - bounds.y,
  };
});

ipcMain.on("window-drag-move", (_event, mouseScreenPos) => {
  if (!mainWindow || !dragOffset) return;
  mainWindow.setPosition(
    Math.round(mouseScreenPos.x - dragOffset.dx),
    Math.round(mouseScreenPos.y - dragOffset.dy)
  );
});

ipcMain.on("window-drag-end", () => {
  dragOffset = null;
});

if (!isSmokeTest) {
  const gotSingleLock = app.requestSingleInstanceLock();
  if (!gotSingleLock) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      showMainWindow();
      mainWindow?.focus();
    });
  }
}

app.whenReady().then(async () => {
  appState = { ...loadConfig(), ghostMode: true };
  setupAudioAndPermissions();
  // Clear HTTP cache on startup so new Vercel deployments load immediately without affecting localStorage
  try {
    await session.defaultSession.clearCache();
  } catch {}
  createWindow();
  registerShortcuts();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
