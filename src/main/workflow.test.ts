import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createLinuxCompatibleReport, parseBatteryReport } from './battery-report'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: (string | number)[]) => Promise<unknown>>(),
  sendBatteryLabel: vi.fn(),
  report: '',
  count: 1,
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => 'temp',
    whenReady: () => new Promise(() => {}),
    on: vi.fn(),
  },
  BrowserWindow: vi.fn(),
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...args: (string | number)[]) => Promise<unknown>) =>
      mocks.handlers.set(name, handler),
  },
}))

vi.mock('node:child_process', () => ({
  execFile: (...args: unknown[]) => {
    const callback = args[args.length - 1]
    if (typeof callback === 'function') callback(null, '')
  },
}))

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(() => Promise.resolve(mocks.report)),
  writeFile: vi.fn().mockResolvedValue(undefined),
  unlink: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./battery-presence', () => ({
  detectBatteryCount: () => Promise.resolve(mocks.count),
}))

vi.mock('./linux-battery', () => ({
  createLinuxBatteryReport: vi.fn(() => Promise.resolve(mocks.report)),
}))

vi.mock('./battery-label', () => ({
  sendBatteryLabel: mocks.sendBatteryLabel,
  testBatteryLabel: {},
}))

async function invoke(name: string, ...args: (string | number)[]): Promise<unknown> {
  const handler = mocks.handlers.get(`rbms:${name}`)
  if (!handler) throw new Error(`Missing handler: ${name}`)
  return handler(null, ...args)
}

describe('report upload and label workflow', () => {
  beforeEach(async () => {
    vi.resetModules()
    mocks.handlers.clear()
    mocks.sendBatteryLabel.mockReset().mockResolvedValue(undefined)
    mocks.count = 1
    mocks.report = createLinuxCompatibleReport([{ name: 'BAT0', capacities: {
      designCapacityMwh: 100, fullChargeCapacityMwh: 105,
    } }])
    await import('./index')
  })

  afterEach(() => vi.unstubAllGlobals())

  it('explains a connection failure during login without hiding RBMS errors', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Invalid credentials' }), { status: 401 })))

    expect(await invoke('login', 'user', 'password')).toEqual({
      ok: false, error: 'Unable to connect. Check your internet connection and try again.',
    })
    expect(await invoke('login', 'user', 'password')).toEqual({
      ok: false, error: 'Invalid credentials',
    })
  })

  it('explains a connection failure during upload and still offers printing', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' })))
      .mockRejectedValueOnce(new TypeError('fetch failed')))

    await invoke('login', 'user', 'password')
    await invoke('generate-report')
    expect(await invoke('upload-report', 'SERIAL', 0)).toEqual({
      ok: false,
      error: 'Unable to connect. Check your internet connection and try again.',
      canPrint: true,
    })
  })

  it('warns about over-capacity health, uploads the original report, and prints 100%', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' })))
      .mockResolvedValueOnce(new Response('[]'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ item: { part_number: 'PART' }, description: 'Battery' })))
    vi.stubGlobal('fetch', fetchMock)

    await invoke('login', 'user', 'password')
    expect(await invoke('generate-report')).toEqual({ ok: true, batteries: [{ ok: true, name: 'BATTERY 1 (BAT0)', health: 105, exceedsDesignCapacity: true }] })
    expect(await invoke('upload-report', 'P/N:PART-S/N:SERIAL', 0)).toEqual({
      ok: true, message: 'Battery report saved on RBMS.',
    })
    const uploaded = (fetchMock.mock.calls[1][1].body as FormData).get('file')
    if (!(uploaded instanceof Blob)) throw new Error('Missing report')
    expect(parseBatteryReport(await uploaded.text()).fullChargeCapacityMwh).toBe(105)
    expect(await invoke('print-label', 'default')).toEqual({ ok: true, message: 'Label sent to the printer.' })
    expect(mocks.sendBatteryLabel).toHaveBeenCalledWith('default', {
      partNumber: 'PART', serialNumber: 'SERIAL', health: 100, description: 'Battery',
    })
  })

  it('flags a reading above 100% even when it rounds to 100%', async () => {
    mocks.report = createLinuxCompatibleReport([{ name: 'BAT0', capacities: {
      designCapacityMwh: 1000, fullChargeCapacityMwh: 1001,
    } }])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' }))))
    await invoke('login', 'user', 'password')
    expect(await invoke('generate-report')).toEqual({ ok: true, batteries: [
      { ok: true, name: 'BATTERY 1 (BAT0)', health: 100, exceedsDesignCapacity: true },
    ] })
  })

  it('offers printing after a network error, but not for an invalid serial number', async () => {
    mocks.report = createLinuxCompatibleReport([{ name: 'BAT0', capacities: {
      designCapacityMwh: 100, fullChargeCapacityMwh: 85,
    } }])
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' })))
      .mockRejectedValueOnce(new Error('Network unavailable')))

    await invoke('login', 'user', 'password')
    await invoke('generate-report')
    expect(await invoke('upload-report', 'SERIAL', 0)).toEqual({
      ok: false, error: 'Network unavailable', canPrint: true,
    })
    await invoke('generate-report')
    expect(await invoke('upload-report', 'P/N:PART', 0)).toEqual({
      ok: false, error: 'The scanned label has no S/N value.', canPrint: false,
    })
    expect(await invoke('print-label', 'default')).toEqual({
      ok: false, error: 'Generate a battery report and enter its serial number before printing a label.',
    })
  })

  it('continues to print after a successful upload', async () => {
    mocks.report = createLinuxCompatibleReport([{ name: 'BAT0', capacities: {
      designCapacityMwh: 100, fullChargeCapacityMwh: 100,
    } }])
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' })))
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ item: { part_number: 'PART' } }))))

    await invoke('login', 'user', 'password')
    await invoke('generate-report')
    expect(await invoke('upload-report', 'SERIAL', 0)).toEqual({ ok: true, message: 'Battery report saved on RBMS.' })
    expect(await invoke('print-label', 'backup')).toEqual({ ok: true, message: 'Label sent to the printer.' })
    expect(mocks.sendBatteryLabel).toHaveBeenCalledWith('backup', {
      partNumber: 'PART', serialNumber: 'SERIAL', health: 100, description: '',
    })
  })

  it('uploads each battery with its own capacity even if the first upload fails', async () => {
      mocks.count = 2
      mocks.report = createLinuxCompatibleReport([
        { name: 'BAT0', capacities: { designCapacityMwh: 100, fullChargeCapacityMwh: 70 } },
        { name: 'BAT1', capacities: { designCapacityMwh: 100, fullChargeCapacityMwh: 90 } },
      ])
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' })))
        .mockRejectedValueOnce(new Error('Network unavailable'))
        .mockResolvedValueOnce(new Response('{}'))
      vi.stubGlobal('fetch', fetchMock)
      await invoke('login', 'user', 'password')
      expect(await invoke('generate-report')).toEqual({ ok: true, batteries: [
        { ok: true, name: 'BATTERY 1 (BAT0)', health: 70, exceedsDesignCapacity: false },
        { ok: true, name: 'BATTERY 2 (BAT1)', health: 90, exceedsDesignCapacity: false },
      ] })
      expect(await invoke('upload-report', 'FIRST', 0)).toMatchObject({ ok: false })
      expect(await invoke('upload-report', 'SECOND', 1)).toMatchObject({ ok: true })
      const secondForm = fetchMock.mock.calls[2][1].body as FormData
      expect(secondForm.get('serial_number')).toBe('SECOND')
      const uploaded = secondForm.get('file')
      expect(uploaded).toBeInstanceOf(Blob)
      if (!(uploaded instanceof Blob)) throw new Error('Missing report')
      expect(parseBatteryReport(await uploaded.text()).fullChargeCapacityMwh).toBe(90)
  })

  it('blocks invalid detection counts and mismatched reports', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' }))))
      await invoke('login', 'user', 'password')
      mocks.count = 0
      expect(await invoke('generate-report')).toMatchObject({ ok: false })
      mocks.count = 3
      expect(await invoke('generate-report')).toMatchObject({ ok: false })
      mocks.count = 2
      expect(await invoke('generate-report')).toMatchObject({ ok: false, error: expect.stringContaining('does not match') })
  })

  it('reports an invalid battery while retaining the other for upload', async () => {
    mocks.count = 2
    mocks.report = createLinuxCompatibleReport([
      { name: 'BAT0', capacities: null },
      { name: 'BAT1', capacities: { designCapacityMwh: 100, fullChargeCapacityMwh: 80 } },
    ])
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token' })))
      .mockResolvedValueOnce(new Response('{}')))
    await invoke('login', 'user', 'password')
    expect(await invoke('generate-report')).toMatchObject({ ok: true, batteries: [
      { ok: false, name: 'BATTERY 1 (BAT0)' },
      { ok: true, name: 'BATTERY 2 (BAT1)', health: 80 },
    ] })
    expect(await invoke('upload-report', 'SECOND', 1)).toMatchObject({ ok: true })
  })
})
