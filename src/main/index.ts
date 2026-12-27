import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AiRequest, DocState, InkData, ModelListRequest, SettingsPatch } from '../shared/types'
import { cancelAi, listModels, startAi, transcribe } from './ai'
import { importPdfs, openPdf, readTree } from './files'
import { addRecentFile, getDocState, getInk, getSettings, saveDocState, saveInk, saveSettings } from './store'

// A separate data folder for automated runs keeps tests away from real notes.
if (process.env.PAPER_MENTOR_USER_DATA) {
  app.setPath('userData', process.env.PAPER_MENTOR_USER_DATA)
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 980,
    minHeight: 600,
    show: false,
    backgroundColor: '#f4f2ee',
    title: 'Paper Mentor',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  win.once('ready-to-show', () => {
    // Three panes plus a translation need all the width the screen has.
    win.maximize()
    win.show()
  })
  win.on('closed', () => {
    mainWindow = null
  })

  // Links in a paper or in an AI answer open in the user's browser; the app
  // window itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault()
  })
  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadURL('app://renderer/index.html')
  }
}

/**
 * Serves the built renderer from app://renderer/. Unlike file://, a standard
 * secure scheme lets pdf.js fetch its fonts, character maps and wasm decoders
 * and start its worker the same way it would on a web server.
 */
function registerAppProtocol(): void {
  const root = path.join(__dirname, '../renderer')
  protocol.handle('app', (request) => {
    const relative = decodeURIComponent(new URL(request.url).pathname)
    const file = path.normalize(path.join(root, relative))
    if (file !== root && !file.startsWith(root + path.sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(file).toString())
  })
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', (_e, patch: SettingsPatch) => saveSettings(patch))

  ipcMain.handle('folder:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择存放论文的文件夹',
      properties: ['openDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('folder:tree', (_e, folder: string) => readTree(folder))

  ipcMain.handle('pdf:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择 PDF 文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('pdf:import', (_e, sources: string[], destDir: string) => importPdfs(sources, destDir))
  ipcMain.handle('pdf:open', async (_e, file: string) => {
    const opened = await openPdf(file)
    addRecentFile(file)
    return opened
  })
  ipcMain.handle('pdf:reveal', (_e, file: string) => shell.showItemInFolder(file))

  ipcMain.handle('doc:get', (_e, docId: string) => getDocState(docId))
  ipcMain.handle('doc:save', (_e, docId: string, patch: Partial<DocState>) => saveDocState(docId, patch))

  ipcMain.handle('ink:get', (_e, docId: string) => getInk(docId))
  ipcMain.handle('ink:save', (_e, docId: string, ink: InkData) => saveInk(docId, ink))

  ipcMain.handle('ai:start', (event, req: AiRequest) => {
    const sender = event.sender
    void startAi(req, (aiEvent) => {
      if (!sender.isDestroyed()) sender.send('ai:event', aiEvent)
    })
  })
  ipcMain.handle('ai:cancel', (_e, requestId: string) => cancelAi(requestId))
  ipcMain.handle('ai:models', (_e, req: ModelListRequest) => listModels(req))
  ipcMain.handle('voice:transcribe', (_e, wav: Uint8Array) => transcribe(wav))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    registerAppProtocol()
    registerIpc()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
