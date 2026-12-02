import { load } from 'cheerio'

export interface BatteryCapacities {
  designCapacityMwh: number
  fullChargeCapacityMwh: number
}

export function parseBatteryReport(html: string, batteryIndex = 0): BatteryCapacities {
  const $ = load(html)
  const column = batteryIndex + 2
  const designText = $(`table:nth-of-type(2) tr:nth-child(5) td:nth-child(${column})`)
    .text()
    .trim()
    .replace(' mWh', '')
    .replace(',', '')
  const fullText = $(`table:nth-of-type(2) tr:nth-child(7) td:nth-child(${column})`)
    .text()
    .trim()
    .replace(' mWh', '')
    .replace(',', '')
  const designCapacityMwh = Number(designText)
  const fullChargeCapacityMwh = Number(fullText)

  if (
    !Number.isFinite(designCapacityMwh) ||
    !Number.isFinite(fullChargeCapacityMwh) ||
    designCapacityMwh <= 0 ||
    fullChargeCapacityMwh <= 0
  ) {
    throw new Error(
      `Battery capacity not valid: Design: ${designText || 'missing'} / Full Charge: ${fullText || 'missing'}`,
    )
  }

  return { designCapacityMwh, fullChargeCapacityMwh }
}

export function batteryCountInReport(html: string): number {
  const $ = load(html)
  const cells = $('table:nth-of-type(2) thead tr').first().children('td, th')
  if (cells.length < 2) throw new Error('The report does not identify installed batteries.')
  return cells.length - 1
}

export function batteryNamesInReport(html: string): string[] {
  const $ = load(html)
  return $('table:nth-of-type(2) thead tr').first().children('td, th')
    .slice(1).toArray().map((cell) => $(cell).text().replace(/\s+/g, ' ').trim())
}

export function reportForBattery(html: string, batteryIndex: number): string {
  const count = batteryCountInReport(html)
  if (!Number.isInteger(batteryIndex) || batteryIndex < 0 || batteryIndex >= count) {
    throw new Error('Invalid battery selection.')
  }
  if (batteryIndex === 0) return html

  const $ = load(html)
  const table = $('table:nth-of-type(2)')
  table.find('tr').each((_, row) => {
    const cells = $(row).children('td, th')
    if (cells.length !== count + 1) return
    const first = cells.eq(1)
    const selected = cells.eq(batteryIndex + 1)
    const marker = $('<td></td>')
    first.before(marker)
    selected.before(first)
    marker.replaceWith(selected)
  })
  return $.html()
}

export function calculateBatteryHealth(capacities: BatteryCapacities): number {
  return Math.round(
    (capacities.fullChargeCapacityMwh / capacities.designCapacityMwh) * 100,
  )
}

export function createCompatibleBatteryReport(
  capacities: BatteryCapacities,
): string {
  const rows = [
    ['Battery report', 'Capacity'],
    ['Computer name', 'Ubuntu'],
    ['Installed batteries', 'Battery'],
    ['Battery information', ''],
    ['Design Capacity', `${capacities.designCapacityMwh} mWh`],
    ['Battery information', ''],
    ['Full Charge Capacity', `${capacities.fullChargeCapacityMwh} mWh`],
  ]

  const tableRows = rows
    .map(
      ([label, value]) =>
        `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`,
    )
    .join('')

  return `<!doctype html><html><body><table></table><table><tbody>${tableRows}</tbody></table></body></html>`
}

export function createLinuxCompatibleReport(
  batteries: { name: string; capacities: BatteryCapacities | null; error?: string }[],
): string {
  const headers = batteries.map((battery, index) =>
    `<td>BATTERY ${index + 1} (${escapeHtml(battery.name)})</td>`).join('')
  const row = (label: string, values: string[]) =>
    `<tr><td>${label}</td>${values.map((value) => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`
  const values = (key: keyof BatteryCapacities) =>
    batteries.map(({ capacities, error }) => capacities ? `${capacities[key]} mWh` : error ?? '-1')
  return `<!doctype html><html><body><table></table><table><thead><tr><td></td>${headers}</tr></thead><tbody>${
    row('NAME', batteries.map((battery) => battery.name)) +
    row('MANUFACTURER', batteries.map(() => '')) +
    row('SERIAL NUMBER', batteries.map(() => '')) +
    row('CHEMISTRY', batteries.map(() => '')) +
    row('DESIGN CAPACITY', values('designCapacityMwh')) +
    '<tr></tr>' +
    row('FULL CHARGE CAPACITY', values('fullChargeCapacityMwh'))
  }</tbody></table></body></html>`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
