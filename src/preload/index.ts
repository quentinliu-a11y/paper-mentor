import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AiEvent,
  AiRequest,
  DocState,
  InkData,
  ModelListRequest,
  OpenedPdf,
  Settings,
  SettingsPatch,
  TreeNode
} from '../shared/types'

const api = {
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: SettingsPatch): Promise<Settings> => ipcRenderer.invoke('settings:save', patch),

  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('folder:pick'),
  readTree: (folder: string): Promise<TreeNode> => ipcRenderer.invoke('folder:tree', folder),

  pickPdfs: (): Promise<string[]> => ipcRenderer.invoke('pdf:pick'),
  importPdfs: (sources: string[], destDir: string): Promise<string[]> =>
    ipcRenderer.invoke('pdf:import', sources, destDir),
  openPdf: (file: string): Promise<OpenedPdf> => ipcRenderer.invoke('pdf:open', file),
  revealPdf: (file: string): Promise<void> => ipcRenderer.invoke('pdf:reveal', file),
  /** Absolute path of a file dropped onto the window. */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),

  getDocState: (docId: string): Promise<DocState> => ipcRenderer.invoke('doc:get', docId),
  saveDocState: (docId: string, patch: Partial<DocState>): Promise<void> =>
    ipcRenderer.invoke('doc:save', docId, patch),

  getInk: (docId: string): Promise<InkData> => ipcRenderer.invoke('ink:get', docId),
  saveInk: (docId: string, ink: InkData): Promise<void> => ipcRenderer.invoke('ink:save', docId, ink),

  startAi: (req: AiRequest): Promise<void> => ipcRenderer.invoke('ai:start', req),
  cancelAi: (requestId: string): Promise<void> => ipcRenderer.invoke('ai:cancel', requestId),
  listModels: (req: ModelListRequest): Promise<string[]> => ipcRenderer.invoke('ai:models', req),
  /** Speech to text. `wav` is a complete WAV file. */
  transcribe: (wav: Uint8Array): Promise<string> => ipcRenderer.invoke('voice:transcribe', wav),
  onAiEvent: (listener: (event: AiEvent) => void): (() => void) => {
    const handler = (_e: unknown, event: AiEvent): void => listener(event)
    ipcRenderer.on('ai:event', handler)
    return () => ipcRenderer.removeListener('ai:event', handler)
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
