import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type BatteryCapacities,
  createLinuxCompatibleReport,
} from './battery-report'
import { listLinuxBatteries } from './battery-presence'

const POWER_SUPPLY_PATH = '/sys/class/power_supply'

export async function createLinuxBatteryReport(): Promise<string> {
  let entries: string[]

  try {
    entries = await listLinuxBatteries(POWER_SUPPLY_PATH)
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      throw new Error('No Linux battery data was found on this computer.')
    }
    throw error
  }

  const batteries: { name: string; capacities: BatteryCapacities | null; error?: string }[] = []
  for (const entry of entries) {
    const batteryPath = join(POWER_SUPPLY_PATH, entry)
    try {
      batteries.push({ name: entry, capacities: await readLinuxCapacities(batteryPath) })
    } catch (error) {
      batteries.push({
        name: entry,
        capacities: null,
        error: error instanceof Error ? error.message : 'Could not read battery capacity.',
      })
    }
  }

  if (!batteries.length) throw new Error('No batteries are currently installed.')
  return createLinuxCompatibleReport(batteries)
}

async function readLinuxCapacities(batteryPath: string): Promise<BatteryCapacities | null> {
  const energy = await readCapacityPair(batteryPath, 'energy_full', 'energy_full_design')
  if (energy) {
    return {
      designCapacityMwh: energy.design / 1000,
      fullChargeCapacityMwh: energy.full / 1000,
    }
  }

  const charge = await readCapacityPair(batteryPath, 'charge_full', 'charge_full_design')
  if (!charge) return null

  const voltage =
    (await readPositiveNumber(join(batteryPath, 'voltage_min_design'))) ??
    (await readPositiveNumber(join(batteryPath, 'voltage_now')))
  if (!voltage) return null

  return {
    designCapacityMwh: (charge.design * voltage) / 1_000_000_000,
    fullChargeCapacityMwh: (charge.full * voltage) / 1_000_000_000,
  }
}

async function readCapacityPair(
  directory: string,
  fullName: string,
  designName: string,
): Promise<{ full: number; design: number } | null> {
  const full = await readPositiveNumber(join(directory, fullName))
  const design = await readPositiveNumber(join(directory, designName))
  return full && design ? { full, design } : null
}

async function readPositiveNumber(path: string): Promise<number | null> {
  const value = await readOptionalText(path)
  if (value === null) return null

  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

async function readOptionalText(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null
    throw error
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
