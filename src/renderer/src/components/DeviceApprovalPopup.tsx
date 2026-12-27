import { useCallback, useEffect, useState } from 'react'
import { Monitor, Smartphone, Laptop, ShieldCheck, X, Check } from 'lucide-react'
import type { PendingDeviceRequest, SeedApi } from '../lib/seedTypes'
import { showToast } from '../lib/toast'

const api = window.api as unknown as Partial<SeedApi>

/**
 * Global floating approval popup on the Seed PC.
 * Polls for pending device requests and lets the admin approve or deny in one click
 * after visually confirming the 4-digit match code shown on both screens.
 */
export default function DeviceApprovalPopup() {
  const [requests, setRequests] = useState<PendingDeviceRequest[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({})

  const poll = useCallback(async () => {
    if (!api?.seedPendingDevices) return
    try {
      const res = await api.seedPendingDevices()
      if (res.ok) setRequests(res.data.requests)
    } catch {
      // Offline, not Seed PC, or not logged in — silently skip
    }
  }, [])

  useEffect(() => {
    void poll()
    const timer = window.setInterval(() => void poll(), 8000)
    return () => window.clearInterval(timer)
  }, [poll])

  const visible = requests.filter(r => !dismissed[r.device_id])
  if (visible.length === 0) return null

  const current = visible[0]
  const icon =
    current.platform === 'android' ? <Smartphone size={20} className="text-violet-700" /> :
    current.platform === 'development' ? <Laptop size={20} className="text-sky-700" /> :
    <Monitor size={20} className="text-emerald-700" />

  const approve = async () => {
    if (!api?.seedApproveDevice || !current.code) return
    setBusyId(current.device_id)
    try {
      const res = await api.seedApproveDevice(current.device_id, current.code)
      if (res.ok) {
        showToast('success', `${current.name} autorisé !`)
        setRequests(prev => prev.filter(r => r.device_id !== current.device_id))
      } else {
        showToast('error', res.error)
      }
    } finally {
      setBusyId(null)
    }
  }

  const deny = async () => {
    if (!api?.seedDenyDevice) return
    setBusyId(current.device_id)
    try {
      const res = await api.seedDenyDevice(current.device_id)
      if (res.ok) {
        showToast('info', `Demande refusée (${current.name})`)
        setRequests(prev => prev.filter(r => r.device_id !== current.device_id))
      } else {
        showToast('error', res.error)
      }
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="fixed bottom-12 right-5 z-[10050] w-80 rounded-2xl border-2 border-violet-300 bg-white shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between bg-violet-50 px-4 py-2.5 border-b border-violet-200">
        <span className="flex items-center gap-1.5 text-xs font-bold text-violet-900">
          <ShieldCheck size={14} /> Nouvelle connexion
        </span>
        <button
          type="button"
          onClick={() => setDismissed(prev => ({ ...prev, [current.device_id]: true }))}
          aria-label="Masquer"
          className="text-violet-700 hover:text-violet-950"
        >
          <X size={14} />
        </button>
      </div>
      <div className="p-4 space-y-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-100">
            {icon}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-900 truncate">
              {current.display_name || current.username}
            </p>
            <p className="text-xs text-slate-600 truncate">
              {current.name} · {current.platform}
            </p>
          </div>
        </div>
        {current.match_code && (
          <div className="rounded-xl bg-slate-100 px-3 py-2 text-center">
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Code affiché sur l’appareil
            </span>
            <span className="font-mono text-2xl font-black tracking-[0.25em] text-violet-900">
              {current.match_code}
            </span>
          </div>
        )}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busyId === current.device_id}
            onClick={() => void deny()}
            className="flex-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
          >
            Refuser
          </button>
          <button
            type="button"
            disabled={busyId === current.device_id || !current.code}
            onClick={() => void approve()}
            className="flex-1 flex items-center justify-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Check size={14} /> Autoriser
          </button>
        </div>
      </div>
    </div>
  )
}
