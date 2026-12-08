import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { app, BrowserWindow, ipcMain } from 'electron'
import { batteryCountInReport, batteryNamesInReport, calculateBatteryHealth, parseBatteryReport, reportForBattery } from './battery-report'
import { sendBatteryLabel, testBatteryLabel } from './battery-label'
import { detectBatteryCount } from './battery-presence'
import { createLinuxBatteryReport } from './linux-battery'
import { downloadUpdate, getLatestRelease, launchReplacement } from './update'
import type {
  OperationResult,
  BatteryPresence,
  BatteryReport,
  Printer,
  ReportResult,
  UploadResult,
  UpdateCheckResult,
} from '../shared/types'

const API_BASE_URL = 'https://api.ruggedbooksms.com'
const execFileAsync = promisify(execFile)

let authToken: string | null = null
let currentReportPath: string | null = null
let currentBatteries: BatteryReport[] = []
let labelBattery: { serialNumber: string; health: number } | null = null
let updating = false

function portableExecutable(): string | null {
  return process.platform === 'win32' && app.isPackaged
    ? process.env.PORTABLE_EXECUTABLE_FILE || null
    : null
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 760,
    height: 720,
    minWidth: 620,
    minHeight: 620,
    title: 'RBMS Battery Reporter',
    icon: app.isPackaged
      ? join(process.resourcesPath, 'icon.png')
      : join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

ipcMain.handle('rbms:battery-presence', async (): Promise<BatteryPresence> => {
  try {
    return { ok: true, count: await detectBatteryCount() }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

ipcMain.handle('rbms:check-update', async (): Promise<UpdateCheckResult> => {
  try {
    const currentVersion = app.getVersion()
    const release = await getLatestRelease(currentVersion)
    return {
      ok: true,
      currentVersion,
      latestVersion: release.version,
      available: release.update !== null,
      canInstall: portableExecutable() !== null,
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

ipcMain.handle('rbms:install-update', async (): Promise<OperationResult> => {
  if (updating) return { ok: false, error: 'An update is already in progress.' }
  updating = true
  let staged: string | null = null
  try {
    const target = portableExecutable()
    if (!target) throw new Error('Automatic updates are only available in the Windows portable executable.')
    const release = await getLatestRelease(app.getVersion())
    if (!release.update) throw new Error('There is no newer release to install.')
    staged = await downloadUpdate(release.update, target)
    await launchReplacement(target, staged)
    staged = null
    app.quit()
    return { ok: true }
  } catch (error) {
    let message = errorMessage(error)
    if (staged) {
      try {
        await unlink(staged)
      } catch (cleanupError) {
        message += ` Download cleanup failed: ${errorMessage(cleanupError)}`
      }
    }
    return { ok: false, error: message }
  } finally {
    updating = false
  }
})

ipcMain.handle(
  'rbms:login',
  async (_event, email: string, password: string): Promise<OperationResult> => {
    try {
      const response = await fetch(`${API_BASE_URL}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      })
      const body = await readResponseBody(response)

      if (!response.ok) {
        return { ok: false, error: responseError(body, response.status) }
      }

      if (!isRecord(body) || typeof body.token !== 'string' || !body.token) {
        return {
          ok: false,
          error: 'RBMS did not return an authentication token.',
        }
      }

      authToken = body.token
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  },
)

ipcMain.handle('rbms:generate-report', async (): Promise<ReportResult> => {
  let reportPath: string | null = null

  try {
    if (!authToken) throw new Error('Log in to RBMS before generating a report.')

    await removeCurrentReport()
    currentBatteries = []
    labelBattery = null
    const detectedCount = await detectBatteryCount()
    if (detectedCount < 1 || detectedCount > 2) {
      throw new Error('Detect one or two batteries before generating a report.')
    }
    reportPath = join(app.getPath('temp'), `rbms-battery-${randomUUID()}.html`)
    const html = await generateReportHtml(reportPath)
    const reportCount = batteryCountInReport(html)
    if (reportCount !== detectedCount || await detectBatteryCount() !== detectedCount) {
      throw new Error('The detected battery count changed or does not match the report. Try again.')
    }
    const names = batteryNamesInReport(html)
    const batteries: BatteryReport[] = names.map((name, index) => {
      try {
        const capacities = parseBatteryReport(html, index)
        const health = calculateBatteryHealth(capacities)
        if (!health) throw new Error('Battery health is zero.')
        return { ok: true, name, health, exceedsDesignCapacity: capacities.fullChargeCapacityMwh > capacities.designCapacityMwh }
      } catch (error) {
        return { ok: false, name, error: errorMessage(error) }
      }
    })

    await writeFile(reportPath, html, 'utf8')
    currentReportPath = reportPath
    currentBatteries = batteries
    reportPath = null
    return { ok: true, batteries }
  } catch (error) {
    let message = errorMessage(error)
    if (reportPath) {
      try {
        await removeFile(reportPath)
      } catch (cleanupError) {
        message += ` Temporary report cleanup failed: ${errorMessage(cleanupError)}`
      }
    }
    return { ok: false, error: message }
  }
})

ipcMain.handle(
  'rbms:upload-report',
  async (_event, serialInput: string, batteryIndex: number): Promise<UploadResult> => {
    let result: UploadResult
    labelBattery = null

    try {
      if (!authToken) throw new Error('Log in to RBMS before uploading a report.')
      if (!currentReportPath || !Number.isInteger(batteryIndex) || !currentBatteries[batteryIndex]) {
        throw new Error('Generate a battery report before uploading it.')
      }
      const battery = currentBatteries[batteryIndex]
      if (!battery.ok) throw new Error(`Battery report is invalid: ${battery.error}`)

      const serialNumber = extractSerialNumber(serialInput)
      const html = await readFile(currentReportPath, 'utf8')
      const file = reportForBattery(html, batteryIndex)
      labelBattery = { serialNumber, health: Math.min(battery.health, 100) }
      const form = new FormData()
      form.append('file', new Blob([file], { type: 'text/html' }), basename(currentReportPath))
      form.append('serial_number', serialNumber)

      const response = await fetch(
        `${API_BASE_URL}/inventory_items/batteryReportUpload`,
        {
          method: 'PUT',
          headers: { Authorization: `Bearer ${authToken}` },
          body: form,
        },
      )
      const body = await readResponseBody(response)

      if (!response.ok) {
        result = { ok: false, error: responseError(body, response.status), canPrint: true }
      } else if (isRecord(body) && typeof body.error === 'string') {
        result = { ok: false, error: body.error, canPrint: true }
      } else {
        result = { ok: true, message: 'Battery report saved on RBMS.' }
      }
    } catch (error) {
      result = { ok: false, error: errorMessage(error), canPrint: labelBattery !== null }
    }

    return result
  },
)

ipcMain.handle(
  'rbms:print-label',
  async (_event, printer: Printer): Promise<OperationResult> => {
    try {
      if (!authToken) throw new Error('Log in to RBMS before printing a label.')
      if (!labelBattery) throw new Error('Generate a battery report and enter its serial number before printing a label.')
      if (printer !== 'default' && printer !== 'backup') {
        throw new Error('Select a valid printer.')
      }

      const { serialNumber, health } = labelBattery
      let response: Response
      try {
        response = await fetch(`${API_BASE_URL}/inventory_items/showBySerialNumber`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${authToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ serial_number: serialNumber }),
        })
      } catch (error) {
        throw new Error(`Could not retrieve battery details from RBMS: ${errorMessage(error)}`)
      }
      const body = await readResponseBody(response)
      if (!response.ok) throw new Error(responseError(body, response.status))
      if (isRecord(body) && typeof body.error === 'string') throw new Error(body.error)
      if (
        !isRecord(body) ||
        !isRecord(body.item) ||
        typeof body.item.part_number !== 'string' ||
        !body.item.part_number.trim()
      ) {
        throw new Error('RBMS did not return a battery part number for this serial number.')
      }
      if (body.description != null && typeof body.description !== 'string') {
        throw new Error('RBMS returned an invalid battery description.')
      }

      await sendBatteryLabel(printer, {
        partNumber: body.item.part_number,
        serialNumber,
        health,
        description: body.description ?? '',
      })
      return { ok: true, message: 'Label sent to the printer.' }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  },
)

ipcMain.handle(
  'rbms:print-test-label',
  async (_event, printer: Printer): Promise<OperationResult> => {
    try {
      if (printer !== 'default' && printer !== 'backup') {
        throw new Error('Select a valid printer.')
      }
      await sendBatteryLabel(printer, testBatteryLabel)
      return {
        ok: true,
        message: 'Printer accepted the test request. Check the printer for the test label.',
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  },
)

async function generateReportHtml(reportPath: string): Promise<string> {
  if (process.platform === 'win32') {
    try {
      await execFileAsync(
        'powercfg.exe',
        ['/batteryreport', '/output', reportPath],
        { windowsHide: true },
      )
    } catch (error) {
      throw new Error(
        `Could not generate the Windows battery report: ${errorMessage(error)}`,
      )
    }

    return readFile(reportPath, 'utf8')
  }

  if (process.platform === 'linux') {
    return createLinuxBatteryReport()
  }

  throw new Error(`Battery-report generation is not supported on ${process.platform}.`)
}

function extractSerialNumber(input: string): string {
  const value = input.trim()
  const serialLabel = value.match(/S\/N:\s*(.+)$/i)
  if (serialLabel) {
    const serialNumber = serialLabel[1].trim()
    if (serialNumber) return serialNumber
  } else if (/^P\/N:/i.test(value)) {
    throw new Error('The scanned label has no S/N value.')
  } else if (value) {
    return value
  }

  throw new Error('Enter a battery serial number.')
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null

  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(
      `RBMS returned an unreadable response (HTTP ${response.status}).`,
    )
  }
}

function responseError(body: unknown, status: number): string {
  if (isRecord(body)) {
    if (typeof body.error === 'string') return body.error
    if (typeof body.message === 'string') return body.message
  }
  return `RBMS request failed (HTTP ${status}).`
}

function errorMessage(error: unknown): string {
  if (error instanceof TypeError && error.message === 'fetch failed') {
    return 'Unable to connect. Check your internet connection and try again.'
  }
  return error instanceof Error ? error.message : 'An unexpected error occurred.'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function removeCurrentReport(): Promise<void> {
  if (!currentReportPath) return

  const reportPath = currentReportPath
  await removeFile(reportPath)
  currentReportPath = null
}

async function removeFile(reportPath: string): Promise<void> {
  try {
    await unlink(reportPath)
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  )
}

app.whenReady().then(createWindow)

app.on('window-all-closed', () => {
  authToken = null
  app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

app.on('will-quit', () => {
  authToken = null
  if (currentReportPath) {
    try {
      unlinkSync(currentReportPath)
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error
    }
    currentReportPath = null
  }
})
