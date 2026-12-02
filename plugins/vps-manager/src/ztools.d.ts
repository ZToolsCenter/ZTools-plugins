export interface ZToolsEnterAction {
  code: string
  type: string
  payload: unknown
}

export interface ZToolsOpenDialogOptions {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: Array<{ name: string; extensions: string[] }>
  properties?: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles'>
}

export interface ZToolsSaveDialogOptions {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: Array<{ name: string; extensions: string[] }>
}

declare global {
  interface Window {
    ztools?: {
      onPluginEnter?: (callback: (action: ZToolsEnterAction) => void) => void
      dbStorage?: {
        getItem: (key: string) => unknown
        setItem: (key: string, value: unknown) => void
        removeItem?: (key: string) => void
      }
      copyText?: (text: string) => boolean
      showOpenDialog?: (options?: ZToolsOpenDialogOptions) => string[] | undefined
      showSaveDialog?: (options?: ZToolsSaveDialogOptions) => string | undefined
      showNotification?: (body: string) => void
    }
  }
}
