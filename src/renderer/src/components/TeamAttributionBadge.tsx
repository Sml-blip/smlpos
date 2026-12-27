import { useEffect, useState } from 'react'
import type { SeedApi, SeedServerDevice } from '../lib/seedTypes'
import { cn } from '../lib/utils'

interface TeamMetaCache {
  seedDeviceId: string | null
  localDeviceId: string | null
  deviceNames: Record<string, string>
}

let cachedMeta: TeamMetaCache | null = null
let inflight: Promise<TeamMetaCache> | null = null

function loadTeamMeta(): Promise<TeamMetaCache> {
  if (cachedMeta) return Promise.resolve(cachedMeta)
  if (inflight) return inflight
  const seedApi = window.api as unknown as Partial<SeedApi>
  if (!seedApi?.seedStatus) {
    const empty: TeamMetaCache = { seedDeviceId: null, localDeviceId: null, deviceNames: {} }
    cachedMeta = empty
    return Promise.resolve(empty)
  }
  inflight = seedApi
    .seedStatus(false)
    .then(res => {
      if (!res.ok) return { seedDeviceId: null, localDeviceId: null, deviceNames: {} }
      const devices: SeedServerDevice[] = res.data.server?.devices ?? []
      const names: Record<string, string> = {}
      let seedId: string | null = null
      for (const d of devices) {
        names[d.device_id.toLowerCase()] = d.name
        if (d.is_seed_pc) seedId = d.device_id.toLowerCase()
      }
      const next: TeamMetaCache = {
        seedDeviceId: seedId,
        localDeviceId: res.data.deviceId?.toLowerCase() ?? null,
        deviceNames: names,
      }
      cachedMeta = next
      return next
    })
    .catch(() => ({ seedDeviceId: null, localDeviceId: null, deviceNames: {} }))
    .finally(() => {
      inflight = null
    })
  return inflight
}

interface TeamAttributionBadgeProps {
  operatorName?: string | null
  deviceId?: string | null
  seedDeviceId?: string | null
  deviceLabel?: string | null
  className?: string
}

/**
 * Displays a pastel user-name badge for every record not created on the Seed PC.
 */
export default function TeamAttributionBadge({
  operatorName,
  deviceId,
  seedDeviceId,
  deviceLabel,
  className,
}: TeamAttributionBadgeProps) {
  const [meta, setMeta] = useState<TeamMetaCache | null>(cachedMeta)

  useEffect(() => {
    if (!deviceId) return
    let mounted = true
    void loadTeamMeta().then(m => {
      if (mounted) setMeta(m)
    })
    return () => {
      mounted = false
    }
  }, [deviceId])

  if (!deviceId && !deviceLabel) return null
  const normalizedDevice = deviceId?.toLowerCase() ?? null
  const effectiveSeed = (seedDeviceId ?? meta?.seedDeviceId ?? meta?.localDeviceId)?.toLowerCase() ?? null

  if (!deviceLabel) {
    if (!normalizedDevice || !effectiveSeed || normalizedDevice === effectiveSeed) return null
  }

  const resolvedDeviceName =
    deviceLabel ??
    (normalizedDevice ? meta?.deviceNames[normalizedDevice] : undefined) ??
    'Équipe'

  return (
    <span
      title={deviceId ? `Poste : ${resolvedDeviceName} (${deviceId})` : undefined}
      className={cn(
        'inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[10px] font-bold text-violet-900 whitespace-nowrap',
        className
      )}
    >
      {resolvedDeviceName}
      {operatorName ? ` · ${operatorName}` : ''}
    </span>
  )
}
