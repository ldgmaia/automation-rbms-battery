import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLinuxBatteryReport } from './linux-battery'
import { batteryNamesInReport, parseBatteryReport } from './battery-report'

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<string[]>>(),
  readFile: vi.fn<(path: string, encoding: string) => Promise<string>>(),
}))

vi.mock('./battery-presence', () => ({ listLinuxBatteries: mocks.list }))
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }))

beforeEach(() => {
  vi.resetAllMocks()
})

describe('Linux battery report', () => {
  it('keeps processing after one battery capacity read fails', async () => {
    mocks.list.mockResolvedValue(['BAT0', 'BAT1'])
    mocks.readFile.mockImplementation(async (path) => {
      if (path.includes('BAT0')) throw new Error('Access denied')
      if (path.endsWith('energy_full_design')) return '100000'
      if (path.endsWith('energy_full')) return '80000'
      throw new Error(`Unexpected read: ${path}`)
    })

    const report = await createLinuxBatteryReport()
    expect(batteryNamesInReport(report)).toEqual(['BATTERY 1 (BAT0)', 'BATTERY 2 (BAT1)'])
    expect(() => parseBatteryReport(report, 0)).toThrow('Access denied')
    expect(parseBatteryReport(report, 1)).toEqual({
      designCapacityMwh: 100,
      fullChargeCapacityMwh: 80,
    })
  })
})
