import { Download, RefreshCw, AlertTriangle, CheckCircle, Clock } from 'lucide-react'
import { cn } from '../lib/utils'
import logoUrl from '../assets/logo.svg'
import type { UpdateStatusPayload } from '../lib/useAppUpdater'

interface Props {
  status: UpdateStatusPayload
  currentVersion: string
  latestVersion?: string
  onInstall: () => void
  onRetry: () => void
  onSnooze?: () => void
  onDismiss?: () => void
}

export default function UpdateModal({
  status,
  currentVersion,
  latestVersion,
  onInstall,
  onRetry,
  onSnooze,
  onDismiss,
}: Props) {
  const canSnooze =
    Boolean(onSnooze) &&
    (status.state === 'available' || status.state === 'downloading' || status.state === 'downloaded')
  const canDismiss = status.state === 'error' && onDismiss
  const targetVersion =
    status.state === 'available' || status.state === 'downloaded'
      ? status.version
      : latestVersion

  return (
    <div className="fixed inset-0 z-[200] bg-slate-950/55 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-md animate-slide-in overflow-hidden rounded-3xl border border-white/45 bg-white/95 shadow-[0_24px_80px_rgba(15,23,42,0.35)] backdrop-blur-xl">
        <div className="px-6 py-5 border-b border-border bg-gradient-to-br from-white via-amber-50/70 to-emerald-50/60">
          <div className="flex items-center gap-3">
            <img
              src={logoUrl}
              alt="SMLPOS"
              className="w-11 h-11 rounded-2xl shadow-md flex-shrink-0"
            />
            <div>
              <h2 className="font-black text-lg text-slate-950">Mise à jour SMLPOS</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Version installée : v{currentVersion}
                {targetVersion ? ` → v${targetVersion}` : ''}
              </p>
            </div>
          </div>
        </div>

        <div className="px-6 py-6 space-y-4">
          {status.state === 'checking' && (
            <div className="flex items-center gap-3 text-sm text-text-secondary">
              <RefreshCw size={18} className="animate-spin text-accent-500" />
              Vérification d’une nouvelle version…
            </div>
          )}

          {status.state === 'available' && (
            <>
              <div className="flex items-start gap-3">
                <Download size={20} className="text-emerald-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-text-primary">La version v{status.version} est disponible</p>
                  <p className="text-sm text-text-secondary mt-1">
                    Téléchargement automatique en cours. Vous pouvez continuer à travailler ou reporter le rappel d’1 heure.
                  </p>
                </div>
              </div>
              {status.releaseNotes && (
                <div className="text-xs text-text-secondary bg-muted border border-border rounded-xl p-3 max-h-32 overflow-y-auto whitespace-pre-wrap">
                  {status.releaseNotes}
                </div>
              )}
            </>
          )}

          {status.state === 'downloading' && (
            <>
              <p className="text-sm font-medium text-text-primary">
                Téléchargement en cours… {Math.round(status.percent)}%
              </p>
              <div className="h-2.5 bg-muted border border-border rounded-full overflow-hidden shadow-inner">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-accent-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, status.percent)}%` }}
                />
              </div>
              <p className="text-xs text-text-muted">
                {(status.transferred / 1024 / 1024).toFixed(1)} Mo / {(status.total / 1024 / 1024).toFixed(1)} Mo
              </p>
            </>
          )}

          {status.state === 'downloaded' && (
            <div className="flex items-start gap-3">
              <CheckCircle size={22} className="text-emerald-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-text-primary">Mise à jour prête (v{status.version})</p>
                <p className="text-sm text-text-secondary mt-1">
                  Redémarrez pour installer maintenant. Vos données locales sont conservées.
                </p>
              </div>
            </div>
          )}

          {status.state === 'error' && (
            <div className="flex items-start gap-3">
              <AlertTriangle size={20} className="text-danger flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-text-primary">Échec de la mise à jour</p>
                <p className="text-sm text-text-secondary mt-1 break-words">{status.message}</p>
                <p className="text-xs text-text-muted mt-2">
                  Vérifiez la connexion Internet et que la release GitHub est bien publiée.
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-border bg-muted/40 flex flex-wrap gap-2 justify-end">
          {canSnooze && (
            <button
              type="button"
              onClick={onSnooze}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm border border-border bg-white rounded-xl font-semibold text-text-secondary hover:bg-muted whitespace-nowrap"
            >
              <Clock size={14} />
              Rappeler dans 1 h
            </button>
          )}
          {canDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="px-4 py-2 text-sm border border-border bg-white rounded-xl font-semibold hover:bg-muted whitespace-nowrap"
            >
              Fermer
            </button>
          )}
          {status.state === 'error' && (
            <button
              type="button"
              onClick={onRetry}
              className="px-4 py-2 text-sm bg-accent-500 hover:bg-accent-600 rounded-xl font-semibold shadow-sm whitespace-nowrap"
            >
              Réessayer
            </button>
          )}
          {status.state === 'downloaded' && (
            <button
              type="button"
              onClick={onInstall}
              className={cn('px-5 py-2 text-sm bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold inline-flex items-center gap-2 shadow-sm whitespace-nowrap')}
            >
              <RefreshCw size={14} />
              Télécharger et installer
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
