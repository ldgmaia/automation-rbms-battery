import { describe, expect, it } from 'vitest'
import {
  calculateBatteryHealth,
  batteryCountInReport,
  batteryNamesInReport,
  createCompatibleBatteryReport,
  createLinuxCompatibleReport,
  parseBatteryReport,
  reportForBattery,
} from './battery-report'

describe('battery report parsing', () => {
  it('calculates health from the same capacity fields RBMS reads', () => {
    const report = createCompatibleBatteryReport({
      designCapacityMwh: 50_000,
      fullChargeCapacityMwh: 42_500,
    })

    const capacities = parseBatteryReport(report)
    expect(calculateBatteryHealth(capacities)).toBe(85)
  })

  it('rejects missing or invalid battery capacity values', () => {
    const report = createCompatibleBatteryReport({
      designCapacityMwh: 0,
      fullChargeCapacityMwh: 42_500,
    })

    expect(() => parseBatteryReport(report)).toThrow('Battery capacity not valid')
  })

  it('preserves the server rounding behavior', () => {
    expect(
      calculateBatteryHealth({
        designCapacityMwh: 3,
        fullChargeCapacityMwh: 2,
      }),
    ).toBe(67)
  })

  it('creates RBMS-compatible full reports for both columns of a Windows-style report', () => {
    const report = `<!doctype html><html><body><table><tr><td>System</td></tr></table>
      <h2>Installed batteries</h2><table>
      <thead><tr><td></td><td>BATTERY 1</td><td>BATTERY 2</td></tr></thead>
      <tr><td>NAME</td><td>First</td><td>Second</td></tr>
      <tr><td>MANUFACTURER</td><td>A</td><td>B</td></tr>
      <tr><td>SERIAL NUMBER</td><td>One</td><td>Two</td></tr>
      <tr><td>CHEMISTRY</td><td>LION</td><td>LION</td></tr>
      <tr><td>DESIGN CAPACITY</td><td>50,000 mWh</td><td>60,000 mWh</td></tr>
      <tr></tr><tr><td>FULL CHARGE CAPACITY</td><td>40,000 mWh</td><td>54,000 mWh</td></tr>
      </table><h2>Recent usage</h2><table><tr><td>History</td></tr></table></body></html>`

    expect(batteryCountInReport(report)).toBe(2)
    expect(batteryNamesInReport(report)).toEqual(['BATTERY 1', 'BATTERY 2'])
    expect(calculateBatteryHealth(parseBatteryReport(reportForBattery(report, 0)))).toBe(80)
    const second = reportForBattery(report, 1)
    expect(calculateBatteryHealth(parseBatteryReport(second))).toBe(90)
    expect(batteryNamesInReport(second)).toEqual(['BATTERY 2', 'BATTERY 1'])
    expect(second).toContain('Recent usage')
    expect(second).toContain('History')
  })

  it('keeps an invalid battery independent from a valid Linux battery', () => {
    const report = createLinuxCompatibleReport([
      { name: 'BAT0', capacities: null, error: 'Capacity read failed' },
      { name: 'BAT1', capacities: { designCapacityMwh: 100, fullChargeCapacityMwh: 80 } },
    ])
    expect(() => parseBatteryReport(report, 0)).toThrow('Capacity read failed')
    expect(calculateBatteryHealth(parseBatteryReport(reportForBattery(report, 1)))).toBe(80)
    expect(batteryNamesInReport(report)).toEqual(['BATTERY 1 (BAT0)', 'BATTERY 2 (BAT1)'])
  })
})
