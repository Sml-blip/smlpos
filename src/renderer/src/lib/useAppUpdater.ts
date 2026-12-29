import { useCallback, useEffect, useRef, useState } from 'react'
import { showToast } from './toast'

export type UpdateStatusPayload =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available'; version: string; releaseNotes?: string }
  | { state: 'not-available'; version: string }
  | { state: 'downloading'; percent: number; transferred: number; total: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string }

const api = window.api
const CHECK_TIMEOUT_MS = 35000
const SNOOZE_MS = 60 * 60 * 1000 // 1 hour
const SNOOZE_UNTIL_KEY = 'smlpos-update-snooze-until'
const SNOOZE_VERSION_KEY = 'smlpos-update-snooze-version'

function readSnooze(): { until: number; version: string } {
  try {
    const until = Number(window.localStorage.getItem(SNOOZE_UNTIL_KEY) || 0)
    const version = window.localStorage.getItem(SNOOZE_VERSION_KEY) || ''
    return { until: Number.isFinite(until) ? until : 0, version }
  } catch {
    return { until: 0, version: '' }
  }
}

function writeSnooze(until: number, version: string) {
  try {
    if (until > Date.now()) {
      window.localStorage.setItem(SNOOZE_UNTIL_KEY, String(until))
      window.localStorage.setItem(SNOOZE_VERSION_KEY, version)
    } else {
      window.localStorage.removeItem(SNOOZE_UNTIL_KEY)
      window.localStorage.removeItem(SNOOZE_VERSION_KEY)
    }
  } catch { /* ignore storage errors */ }
}

export function useAppUpdater(currentVersion: string) {
  const [status, setStatus] = useState<UpdateStatusPayload>({ state: 'idle' })
  const [latestVersion, setLatestVersion] = useState<string>('')
  const [isManualChecking, setIsManualChecking] = useState(false)
  const [dismissedError, setDismissedError] = useState(false)
  const [snoozeState, setSnoozeState] = useState<{ until: number; version: string }>(() => readSnooze())
  const [now, setNow] = useState(() => Date.now())
  const [forceOpen, setForceOpen] = useState(false)
  const manualCheckRef = useRef(false)

  const finishManualCheck = useCallback(() => {
    manualCheckRef.current = false
    setIsManualChecking(false)
  }, [])

  // Tick every 30s so a 1-hour snooze automatically re-opens the popup once expired.
  useEffect(() => {
    if (snoozeState.until <= Date.now()) return
    const msLeft = snoozeState.until - Date.now()
    const wake = window.setTimeout(() => {
      setNow(Date.now())
      setSnoozeState({ until: 0, version: '' })
      writeSnooze(0, '')
    }, Math.min(msLeft + 250, 60_000))
    return () => window.clearTimeout(wake)
  }, [snoozeState.until, now])

  useEffect(() => {
    if (!api.onUpdateStatus) return
    const unsubscribe = api.onUpdateStatus((value: unknown) => {
      if (!value || typeof value !== 'object' || !('state' in value)) return
      const payload = value as UpdateStatusPayload
      if (payload.state === 'not-available') {
        if (manualCheckRef.current) {
          showToast('success', `Vous avez la dernière version (v${currentVersion})`)
        }
        finishManualCheck()
        setStatus({ state: 'idle' })
        return
      }
      if (payload.state === 'error') {
        if (manualCheckRef.current) {
          showToast('error', payload.message)
          finishManualCheck()
          setStatus({ state: 'idle' })
          return
        }
        setStatus({ state: 'idle' })
        return
      }
      if (payload.state === 'checking') return
      if (payload.state === 'available' || payload.state === 'downloaded') {
        setLatestVersion(payload.version)
        const currentSnooze = readSnooze()
        if (currentSnooze.version && currentSnooze.version !== payload.version) {
          writeSnooze(0, '')
          setSnoozeState({ until: 0, version: '' })
        }
        finishManualCheck()
      }
      if (payload.state === 'downloading') {
        finishManualCheck()
      }
      setStatus(payload)
    })
    return unsubscribe
  }, [currentVersion, finishManualCheck])

  const checkForUpdates = useCallback(async (manual = false) => {
    if (!api.updateCheck) {
      if (manual) showToast('info', 'Mises à jour disponibles uniquement dans l\'application installée')
      return
    }
    if (manual) {
      manualCheckRef.current = true
      setIsManualChecking(true)
      setDismissedError(false)
      setForceOpen(true)
    }

    let timedOut = false
    const timer = manual
      ? setTimeout(() => {
          timedOut = true
          showToast('error', 'Délai dépassé — vérifiez votre connexion Internet.')
          finishManualCheck()
          setStatus({ state: 'idle' })
        }, CHECK_TIMEOUT_MS)
      : null

    try {
      const res = await api.updateCheck(manual) as { ok?: boolean; reason?: string }
      if (timedOut) return
      if (manual && res?.reason === 'no-release') {
        showToast('info', 'Aucune release sur GitHub — vérifiez github.com/Sml-blip/smlpos/releases')
        finishManualCheck()
        setStatus({ state: 'idle' })
      }
      if (manual && !res?.ok && res?.reason === 'dev') {
        showToast('info', 'Mises à jour désactivées en mode développement')
        finishManualCheck()
        setStatus({ state: 'idle' })
      }
      if (manual && !res?.ok && res?.reason && res.reason !== 'dev' && res.reason !== 'no-release') {
        showToast('error', res.reason)
        finishManualCheck()
        setStatus({ state: 'idle' })
      }
    } catch (e) {
      if (manual && !timedOut) {
        const msg = e instanceof Error ? e.message : String(e)
        showToast('error', msg)
        finishManualCheck()
        setStatus({ state: 'idle' })
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }, [finishManualCheck])

  const installUpdate = useCallback(() => {
    api.updateInstall?.()
  }, [])

  const dismissError = useCallback(() => {
    setDismissedError(true)
    setForceOpen(false)
    setStatus({ state: 'idle' })
  }, [])

  const snoozeOneHour = useCallback(() => {
    const version =
      status.state === 'available' || status.state === 'downloaded'
        ? status.version
        : latestVersion
    const until = Date.now() + SNOOZE_MS
    writeSnooze(until, version)
    setSnoozeState({ until, version })
    setForceOpen(false)
    setNow(Date.now())
    showToast('info', 'Rappel de mise à jour reporté d’1 heure')
  }, [status, latestVersion])

  const openModal = useCallback(() => {
    setForceOpen(true)
  }, [])

  const hasUpdate =
    status.state === 'available' ||
    status.state === 'downloading' ||
    status.state === 'downloaded'

  const snoozed =
    hasUpdate &&
    snoozeState.until > now &&
    (!snoozeState.version || !latestVersion || snoozeState.version === latestVersion)

  const showModal =
    !dismissedError &&
    ((hasUpdate && (!snoozed || forceOpen)) || status.state === 'error')

  return {
    status,
    latestVersion,
    hasUpdate,
    snoozed,
    showModal,
    isManualChecking,
    checkForUpdates,
    installUpdate,
    dismissError,
    snoozeOneHour,
    openModal,
  }
}
