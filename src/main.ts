import { app, BrowserWindow, ipcMain, dialog, Tray, Menu, Notification } from 'electron';
import path from 'path';
import { autoUpdater } from 'electron-updater';
import {
  initDB, getAlarms, addAlarm, deleteAlarm,
  toggleAlarm, updateAlarm, getTimers, addTimer,
  deleteTimer, updateTimer, getWorldClocks, addWorldClock,
  deleteWorldClock, getSettings, updateSettings, addSettings, getSettingsBySyncId
} from './db';
import fs from 'fs';
import { SettingsDTO } from './shared/ipc';

// CLI Arguments Handler
function handleCLIArgs() {
  const args = process.argv.slice(2);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--create-alarm' && args[i + 1]) {
      // Format: --create-alarm "07:00" "Wake up" "alarm.mp3"
      const time = args[i + 1];
      const alarmLabel = args[i + 2] || 'Alarm';
      const alarmSound = args[i + 3] || 'alarm.mp3';

      // Will be initialized after DB is ready
      setTimeout(() => {
        try {
          addAlarm(time, alarmLabel, alarmSound);
          console.log(`✓ Alarm created: ${time} - ${alarmLabel}`);
        } catch (e) {
          console.error('Failed to create alarm:', e);
        }
      }, 1000);

      i += 3;
    } else if (args[i] === '--create-timer' && args[i + 1]) {
      // Format: --create-timer 900 "15 minute timer" "alarm.mp3"
      const duration = parseInt(args[i + 1]);
      const timerLabel = args[i + 2] || 'Timer';
      const timerSound = args[i + 3] || 'alarm.mp3';

      setTimeout(() => {
        try {
          addTimer(duration, timerLabel, timerSound);
          console.log(`✓ Timer created: ${duration}s - ${timerLabel}`);
        } catch (e) {
          console.error('Failed to create timer:', e);
        }
      }, 1000);

      i += 3;
    }
  }
}

let tray: Tray | null = null;
let mainWindow: BrowserWindow | null = null;

// Development mode flag — used to gate debug logging
const isDev = process.env.NODE_ENV !== 'production';

// Internal logger: only prints in dev or for genuine errors
const devLog = (...args: unknown[]): void => { if (isDev) console.log(...args); };

function createTray() {
  try {
    const iconPath = path.join(__dirname, '../../assets/ginger-alarm-16x16.png');
    tray = new Tray(iconPath);
    console.log('✓ Tray icon loaded');
  } catch (e) {
    console.warn('Tray icon error:', e);
    return;
  }

  const contextMenu = Menu.buildFromTemplate([
    { label: '⏰ Show Ginger Alarm', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    { type: 'separator' },
    { label: 'Alarms', click: () => { mainWindow?.show(); } },
    { label: 'Timer', click: () => { mainWindow?.show(); } },
    { label: 'World Clock', click: () => { mainWindow?.show(); } },
    { type: 'separator' },
    { label: 'Settings', click: () => { mainWindow?.show(); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { (app as any).isQuitting = true; app.quit(); } }
  ]);

  tray.setToolTip('Ginger Alarm - Running in background');
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    mainWindow?.show();
  });
}

function createWindow() {
  const win = new BrowserWindow({
    icon: path.join(__dirname, '../assets/ginger-alarm-128x128.png'),
    width: 1000,
    height: 920,
    transparent: true,
    frame: false,
    webPreferences: {
      // Vite provides this path automatically via the forge-vite plugin
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  // Check if we are in development mode to load from the Vite dev server
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    // In production, load the built index.html from the .vite folder
    win.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  win.on('close', (event) => {
    if (!(app as any).isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  mainWindow = win;
  return win;
}

app.whenReady().then(() => {
  const win = createWindow();
  createTray();
  handleCLIArgs();

  // Only check for updates in production builds
  const isDev = MAIN_WINDOW_VITE_DEV_SERVER_URL !== undefined;
  if (!isDev) {
    autoUpdater.checkForUpdatesAndNotify();

    setInterval(() => {
      autoUpdater.checkForUpdatesAndNotify();
    }, 60 * 60 * 1000);

    autoUpdater.on('update-available', () => {
      win.webContents.send('update-available');
    });

    autoUpdater.on('update-downloaded', () => {
      win.webContents.send('update-downloaded');
    });
  }

  // Background alarm checker -runs every second
  setInterval(() => {
    try {
      const alarms = getAlarms();
      const now = new Date();
      const currentTime = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

      alarms.forEach((alarm: any) => {
        if (alarm.active && alarm.time === currentTime && now.getSeconds() === 0) {
          if (Notification.isSupported()) {
            const notification = new Notification({
              title: 'ALARM!',
              body: `${alarm.label || 'Alarm'} - ${alarm.time}`,
              urgency: 'critical',
              timeoutType: 'never'
            });

            notification.show();
            notification.on('click', () => {
              win.show();
            });
          }

          win.show();
          win.focus();
          win.webContents.send('trigger-alarm', alarm);
        }
      });
    } catch (e) {
      // Silently handle errors in alarm checking
      console.error('Alarm check error:', e);
    }
  }, 1000);
});

app.on('window-all-closed', () => {
  if ((app as any).isQuitting) {
    app.quit();
  }
  // Keep running in background/tray
});


// Initialize DB immediately
initDB();

// Load initial settings
let currentSettings = getSettings() as any;
let appSettings: { serverUrl: string | null; syncId: string | null } = {
  serverUrl: currentSettings?.serverUrl || null,
  syncId: currentSettings?.syncId || null
};

// IPC handlers (same as before)
ipcMain.handle('get-version', () => app.getVersion());
ipcMain.handle('show-dialog', () => dialog.showMessageBox({ message: 'Hello!' }));

// DB Handlers
ipcMain.handle('get-alarms', () => getAlarms());
ipcMain.handle('add-alarm', (_event, time, label, sound) => addAlarm(time, label, sound));
ipcMain.handle('delete-alarm', (_event, id) => deleteAlarm(id));
ipcMain.handle('toggle-alarm', (_event, id, active) => toggleAlarm(id, active));
ipcMain.handle('update-alarm', (_event, id, time, label, sound) => {
  return updateAlarm(id, time, label, sound);
});

ipcMain.handle('get-timers', () => getTimers());
ipcMain.handle('add-timer', (_event, duration, label, sound) => addTimer(duration, label, sound));
ipcMain.handle('delete-timer', (_event, id) => deleteTimer(id));
ipcMain.handle('update-timer', (_event, id, duration, label, sound) => updateTimer(id, duration, label, sound));

ipcMain.handle('get-worldclocks', () => getWorldClocks());
ipcMain.handle('add-worldclock', (_event, city, timezone, removable) => addWorldClock(city, timezone, removable));
ipcMain.handle('delete-worldclock', (_event, id) => deleteWorldClock(id));

// Settings DB
ipcMain.handle('get-settings', () => getSettings());
console.log('[DEBUG] Attempting to register get-settings-by-sync-id handler — skipped (use devLog)');
try {
  ipcMain.removeHandler('get-settings-by-sync-id');
} catch (e) {
  // Ignore if not exists
}
ipcMain.handle('get-settings-by-sync-id', (_event, syncId: string) => {
  devLog('[IPC] get-settings-by-sync-id called with:', syncId);
  try {
    const result = getSettingsBySyncId(syncId);
    devLog('[IPC] get-settings-by-sync-id result found:', !!result);
    return result;
  } catch (error) {
    console.error('[IPC ERROR] get-settings-by-sync-id failed:', error);
    throw error;
  }
});
ipcMain.handle(
  'update-settings',
  (_event, settings: SettingsDTO) => {
    const result = updateSettings(settings.serverUrl, settings.syncId);
    appSettings = { serverUrl: settings.serverUrl, syncId: settings.syncId };
    devLog('Settings updated and saved to DB:', appSettings);
    startSyncInterval(); // Restart interval with new settings
    return result;
  }
);
ipcMain.handle('add-settings', (_event, settings: SettingsDTO) => addSettings(settings.serverUrl, settings.syncId));

// Sync Logic
let syncInterval: NodeJS.Timeout;

const performSync = async (serverUrl: string, syncId: string) => {
  if (!serverUrl || !syncId) {
    return { success: false, error: 'Missing server URL or sync ID' };
  }

  try {
    const alarms = getAlarms();
    const timers = getTimers();
    const worldclocks = getWorldClocks();

    // Node 24 supports fetch natively
    const response = await fetch(`${serverUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ syncId, alarms, timers, worldclocks }),
      signal: AbortSignal.timeout(5000) // 5 second timeout
    });

    if (!response.ok) {
      console.warn(`Sync failed: HTTP ${response.status}`);
      return { success: false, error: `HTTP ${response.status}` };
    }

    const result = await response.json();

    // Merge server data back to local — last-write-wins on matching IDs.
    // New records are inserted; existing records are updated to match the server.
    if (result.alarms) {
      result.alarms.forEach((alarm: any) => {
        const existing = alarms.find((a: any) => a.id === alarm.id);
        if (existing) {
          // Update if any field differs
          if (
            existing.time !== alarm.time ||
            existing.label !== alarm.label ||
            existing.sound !== alarm.sound
          ) {
            updateAlarm(alarm.id, alarm.time, alarm.label, alarm.sound);
          }
        } else {
          addAlarm(alarm.time, alarm.label, alarm.sound);
        }
      });
    }

    if (result.timers) {
      result.timers.forEach((timer: any) => {
        const existing = timers.find((t: any) => t.id === timer.id);
        if (existing) {
          if (
            existing.duration !== timer.duration ||
            existing.label !== timer.label ||
            existing.sound !== timer.sound
          ) {
            updateTimer(timer.id, timer.duration, timer.label, timer.sound);
          }
        } else {
          addTimer(timer.duration, timer.label, timer.sound);
        }
      });
    }

    if (result.worldclocks) {
      result.worldclocks.forEach((clock: any) => {
        const existing = worldclocks.find((c: any) => c.id === clock.id);
        if (!existing) {
          // World clocks have no update path; insert only when missing
          addWorldClock(clock.city, clock.timezone, clock.removable);
        }
      });
    }

    devLog('✓ Sync successful');
    return { success: true };
  } catch (error: any) {
    // Silently handle network errors - don't spam console
    if (error.name === 'AbortError' || error.message?.includes('fetch')) {
      // Timeout or network error - expected when offline
      return { success: false, error: 'Network unavailable' };
    }
    console.warn('Sync error:', error.message);
    return { success: false, error: String(error) };
  }
};

// Start background sync
const startSyncInterval = () => {
  if (syncInterval) clearInterval(syncInterval);
  // Sync every 1 minute (60000 ms) as requested
  syncInterval = setInterval(() => {
    if (appSettings.serverUrl && appSettings.syncId) {
      performSync(appSettings.serverUrl, appSettings.syncId);
    }
  }, 60 * 1000);
};

// Handlers - removed redundant ipcMain.on('update-settings') as it is now handled by ipcMain.handle above

ipcMain.handle('sync-data', (_event, serverUrl, syncId) => {
  // Update settings immediately on manual sync attempt too
  appSettings = { serverUrl, syncId };
  startSyncInterval();
  return performSync(serverUrl, syncId);
});

// File System Handlers

ipcMain.handle('select-audio-file', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'wma', 'mp4', 'webm', 'ogg', 'wav'] }]
  });
  if (canceled) return null;
  return filePaths[0];
});

ipcMain.handle('check-file-exists', (_event, filePath) => {
  if (!filePath) return false;
  return fs.existsSync(filePath);
});

ipcMain.handle('get-ginger-alarm-sounds', async () => {
  try {
    const soundsDir = path.join(__dirname, '../../public/sounds');
    if (!fs.existsSync(soundsDir)) {
      console.warn('Sounds directory not found:', soundsDir);
      return [];
    }
    const files = fs.readdirSync(soundsDir);
    return files
      .filter(file => /\.(mp3|wav|ogg|m4a|aac|flac|wma)$/i.test(file))
      .map(file => {
        let label = file.replace(/\.[^/.]+$/, ""); // Remove extension
        label = label.replace(/^mixkit-/i, ""); // Remove mixkit- prefix
        label = label.replace(/(?:-|\s)\d+$/, ""); // Remove trailing numbers like -1004
        label = label.replace(/\s?\(\d+\)$/, ""); // Remove (1) suffixes
        label = label.replace(/[-_]/g, ' ').trim(); // Replace dashes/underscores with spaces
        return { label, value: file };
      });
  } catch (e: any) {
    console.error('Failed to list sounds:', e);
    return [];
  }
});

// Get all release notes files
ipcMain.handle('get-release-notes', async () => {
  try {
    const releaseDir = path.join(__dirname, '../../docs/release');
    if (!fs.existsSync(releaseDir)) {
      return [];
    }
    const files = fs.readdirSync(releaseDir).filter(f => f.endsWith('.md'));

    const releases = files.map(file => {
      const content = fs.readFileSync(path.join(releaseDir, file), 'utf-8');
      return { filename: file, content };
    });

    // Sort by filename (newest first)
    return releases.sort((a, b) => b.filename.localeCompare(a.filename));
  } catch (e) {
    console.error('Failed to read release notes:', e);
    return [];
  }
});

// Auto-update handlers
ipcMain.handle('install-update', () => {
  autoUpdater.quitAndInstall();
});

// Start initial sync interval
startSyncInterval();
