import { useCallback, useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Users, Shield, Monitor, Smartphone, Laptop, CheckCircle2, RefreshCw, KeyRound, UserPlus, Ban, RotateCcw, Copy, QrCode } from 'lucide-react'
import type { DeviceInvite, PendingDeviceRequest, SeedApi, SeedPanelStatus, TeamPermissionKey, TeamRole, TeamUser } from '../../lib/seedTypes'
import { friendlySyncError } from '../../lib/syncErrors'
import { showToast } from '../../lib/toast'
import { cn } from '../../lib/utils'
import SyncPanel from '../../components/SyncPanel'

const api = window.api as unknown as SeedApi

const PERMISSION_LABELS: Array<{ key: TeamPermissionKey; label: string }> = [
  { key: 'sell', label: 'Vente (caisse partagée)' },
  { key: 'shifts', label: 'Ouvrir / fermer caisse' },
  { key: 'refunds', label: 'Retours / annulations' },
  { key: 'inventory', label: 'Produits & stock' },
  { key: 'purchases', label: 'Achats fournisseurs' },
  { key: 'treasury', label: 'Caisse interne' },
  { key: 'users', label: 'Gérer équipe & appareils' },
]

const ROLE_LABEL: Record<TeamRole, string> = {
  admin: 'Admin (Seed PC)',
  manager: 'Responsable',
  cashier: 'Caissier',
  boss: 'Accès Patron (lecture seule)',
}

const DEFAULT_ROLE_PERMS: Record<TeamRole, Record<TeamPermissionKey, boolean>> = {
  admin:   { sell: true,  shifts: true,  refunds: true,  inventory: true,  purchases: true,  treasury: true,  users: true  },
  manager: { sell: true,  shifts: true,  refunds: true,  inventory: true,  purchases: true,  treasury: false, users: false },
  cashier: { sell: true,  shifts: false, refunds: false, inventory: false, purchases: false, treasury: false, users: false },
  boss:    { sell: false, shifts: false, refunds: false, inventory: false, purchases: false, treasury: false, users: false },
}

export default function TeamSyncSection() {
  const [status, setStatus] = useState<SeedPanelStatus | null>(null)
  const [users, setUsers] = useState<TeamUser[]>([])
  const [pending, setPending] = useState<PendingDeviceRequest[]>([])
  const [inviteModal, setInviteModal] = useState<DeviceInvite | null>(null)
  const [totpModal, setTotpModal] = useState<{ username: string; displayName: string; secret: string; otpauthUri: string; qrDataUrl: string } | null>(null)
  const [codes, setCodes] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [resetUserId, setResetUserId] = useState<string | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [enrollUrl, setEnrollUrl] = useState('https://api.pos.sml.boutique')
  const [enrollInfo, setEnrollInfo] = useState<{ deviceId: string; secretSha256: string } | null>(null)
  const [showSyncPanel, setShowSyncPanel] = useState(false)
  const [form, setForm] = useState({
    displayName: '',
    username: '',
    password: '',
    role: 'cashier' as TeamRole,
  })

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const stRes = await api.seedStatus(true)
      if (!stRes.ok) {
        setError(friendlySyncError(stRes.error))
        return
      }
      setStatus(stRes.data)
      if (stRes.data.connection === 'online') {
        const [uRes, pRes] = await Promise.all([api.teamListUsers(), api.seedPendingDevices()])
        if (uRes.ok) setUsers(uRes.data.users)
        if (pRes.ok) setPending(pRes.data.requests)
      }
    } catch (e) {
      setError(friendlySyncError(e instanceof Error ? e.message : String(e)))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleCreateUser = async (event: React.FormEvent) => {
    event.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const autoPass = form.password.trim().length >= 8
        ? form.password.trim()
        : ('Sml-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6).toUpperCase())
      const res = await api.teamCreateUser({
        displayName: form.displayName.trim(),
        username: form.username.trim(),
        password: autoPass,
        role: form.role,
        permissions: DEFAULT_ROLE_PERMS[form.role],
      })
      if (!res.ok) {
        setError(friendlySyncError(res.error))
        return
      }
      showToast('success', `Utilisateur ${res.data.user.displayName} créé — scannez le QR code`)
      setForm({ displayName: '', username: '', password: '', role: 'cashier' })
      setShowCreate(false)
      await refresh()
      // Auto-setup & show QR code right away so non-technical admin can scan immediately!
      const totpRes = await api.teamSetupUserTotp(res.data.user.id)
      if (totpRes.ok) {
        const qrDataUrl = await QRCode.toDataURL(totpRes.data.otpauthUri, { width: 220, margin: 2 })
        setTotpModal({ ...totpRes.data, qrDataUrl })
      }
    } finally {
      setLoading(false)
    }
  }

  const handleTogglePerm = async (user: TeamUser, key: TeamPermissionKey) => {
    const next = !user.permissions[key]
    const res = await api.teamUpdateUser(user.id, { permissions: { [key]: next } })
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    setUsers(prev => prev.map(u => (u.id === user.id ? res.data.user : u)))
  }

  const handleRoleChange = async (user: TeamUser, role: TeamRole) => {
    const res = await api.teamUpdateUser(user.id, { role, permissions: DEFAULT_ROLE_PERMS[role] })
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    setUsers(prev => prev.map(u => (u.id === user.id ? res.data.user : u)))
    showToast('success', `Rôle mis à jour pour ${user.displayName}`)
  }

  const handleSetupTotp = async (user: TeamUser) => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.teamSetupUserTotp(user.id)
      if (!res.ok) {
        setError(friendlySyncError(res.error))
        return
      }
      const qrDataUrl = await QRCode.toDataURL(res.data.otpauthUri, { width: 220, margin: 2 })
      setTotpModal({ ...res.data, qrDataUrl })
      showToast('success', `Authenticator OTP activé pour ${user.displayName}`)
    } finally {
      setLoading(false)
    }
  }

  const handleToggleActive = async (user: TeamUser) => {
    const res = await api.teamUpdateUser(user.id, { active: !user.active })
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    setUsers(prev => prev.map(u => (u.id === user.id ? res.data.user : u)))
    showToast('success', user.active ? `${user.displayName} désactivé` : `${user.displayName} réactivé`)
  }

  const handleResetPassword = async (id: string) => {
    if (resetPassword.length < 8) {
      setError('Le mot de passe doit contenir au moins 8 caractères.')
      return
    }
    const res = await api.teamResetUserPassword(id, resetPassword)
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    showToast('success', 'Mot de passe réinitialisé')
    setResetUserId(null)
    setResetPassword('')
  }

  const handleApprove = async (deviceId: string, directCode?: string) => {
    const code = (directCode ?? codes[deviceId] ?? '').trim().toLowerCase()
    const res = await api.seedApproveDevice(deviceId, code)
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    showToast('success', 'Appareil autorisé')
    setPending(prev => prev.filter(d => d.device_id !== deviceId))
    await refresh()
  }

  const handleDeny = async (deviceId: string) => {
    const res = await api.seedDenyDevice(deviceId)
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    showToast('info', 'Demande refusée')
    setPending(prev => prev.filter(d => d.device_id !== deviceId))
  }

  const handleInvite = async (user: TeamUser) => {
    const res = await api.teamCreateInvite(user.id)
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    setInviteModal(res.data)
    await navigator.clipboard.writeText(res.data.code).catch(() => {})
    showToast('success', `Code d’invitation copié : ${res.data.code}`)
  }

  const handleRevoke = async (deviceId: string, name: string) => {
    const res = await api.seedRevokeDevice(deviceId)
    if (!res.ok) {
      setError(friendlySyncError(res.error))
      return
    }
    showToast('success', `Appareil ${name} révoqué`)
    await refresh()
  }

  const deviceIcon = (platform: string) => {
    if (platform === 'android') return <Smartphone size={15} className="text-violet-600" />
    if (platform === 'development') return <Laptop size={15} className="text-sky-600" />
    return <Monitor size={15} className="text-emerald-600" />
  }

  const online = status?.connection === 'online'
  const devices = status?.server?.devices ?? []

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-border rounded-xl p-4">
        <div className="min-w-0">
          <h3 className="font-bold text-sm text-text-primary flex items-center gap-2">
            <Users size={16} className="text-violet-600 shrink-0" /> Équipe & Sync multi-postes
          </h3>
          <p className="text-xs text-text-muted mt-0.5">
            Caisse partagée <strong>MATIN / SOIR</strong> — toute action hors <strong>Seed PC</strong> est marquée par le nom de l’utilisateur.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowSyncPanel(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-bold hover:bg-teal-700 whitespace-nowrap shrink-0"
          >
            <Monitor size={13} /> {online ? 'Sync & SEED' : 'Connecter (OTP / SEED)'}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Actualiser
          </button>
        </div>
      </div>

      {showSyncPanel && (
        <SyncPanel
          mode="manage"
          onClose={() => {
            setShowSyncPanel(false)
            void refresh()
          }}
        />
      )}

      {error && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {error}
        </div>
      )}

      {!online && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs text-slate-700">
          <p>
            Connectez le <strong>Seed PC</strong> au serveur de synchronisation pour gérer les utilisateurs distants et approuver le <strong>2nd PC</strong>, le <strong>Dev PC</strong> ou les téléphones.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={enrollUrl}
              onChange={e => setEnrollUrl(e.target.value)}
              placeholder="https://api.pos.sml.boutique"
              className="px-2.5 py-1.5 rounded-lg border border-border bg-white text-xs w-full sm:w-72 min-w-0"
            />
            <button
              type="button"
              onClick={async () => {
                const res = await api.seedEnrollmentIdentity(enrollUrl)
                if (!res.ok) {
                  setError(friendlySyncError(res.error))
                  return
                }
                setEnrollInfo({ deviceId: res.data.deviceId, secretSha256: res.data.secretSha256 })
                showToast('success', 'Identité prête. Aucun envoi de données de caisse.')
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 text-white font-bold hover:bg-violet-700"
            >
              Afficher l’identité du poste principal
            </button>
          </div>
          {enrollInfo && (
            <pre className="p-2.5 rounded-lg bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto select-all">
{`Identifiant : ${enrollInfo.deviceId}\nEmpreinte : ${enrollInfo.secretSha256}`}
            </pre>
          )}
        </div>
      )}

      {/* Pending Device Approvals */}
      {pending.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
          <h4 className="font-bold text-xs uppercase tracking-wider text-amber-900">
            Demandes d’inscription en attente ({pending.length})
          </h4>
          {pending.map(req => (
            <div key={req.device_id} className="flex flex-wrap items-center justify-between gap-3 bg-white border border-amber-200 rounded-lg p-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {deviceIcon(req.platform)}
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{req.display_name || req.username} · {req.name}</p>
                  <p className="text-[11px] text-text-muted">{req.platform} · Code écran : <strong className="font-mono text-violet-900">{req.match_code || '—'}</strong></p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {req.code ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleDeny(req.device_id)}
                      className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-800 text-xs font-bold hover:bg-rose-100"
                    >
                      Refuser
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApprove(req.device_id, req.code)}
                      className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700"
                    >
                      Autoriser
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      type="text"
                      maxLength={16}
                      placeholder="Code 16 car."
                      value={codes[req.device_id] ?? ''}
                      onChange={e => setCodes(prev => ({ ...prev, [req.device_id]: e.target.value.trim().toLowerCase() }))}
                      className="px-2.5 py-1.5 rounded-lg border border-border text-xs font-mono w-36 min-w-0"
                    />
                    <button
                      type="button"
                      disabled={!/^[a-f0-9]{16}$/.test(codes[req.device_id] ?? '')}
                      onClick={() => void handleApprove(req.device_id)}
                      className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-40 hover:bg-emerald-700"
                    >
                      Autoriser
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {totpModal && (
        <div className="fixed inset-0 z-[10060] flex items-center justify-center bg-black/50 p-4" onClick={() => setTotpModal(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl space-y-4 text-center" onClick={e => e.stopPropagation()}>
            <h4 className="font-bold text-base text-slate-900">Authenticator OTP — {totpModal.displayName}</h4>
            <p className="text-xs text-slate-600">
              Scannez ce QR code avec <strong>Google Authenticator</strong>, <strong>Authy</strong> ou <strong>Aegis</strong>, puis utilisez le code à 6 chiffres pour vous connecter.
            </p>
            <div className="flex justify-center">
              <img src={totpModal.qrDataUrl} alt="QR Code OTP" className="rounded-xl border border-violet-200 p-2 bg-white" />
            </div>
            <div className="rounded-xl bg-violet-50 border border-violet-200 px-3 py-2 text-[11px] font-mono text-violet-950 break-all select-all">
              {totpModal.secret}
            </div>
            <p className="text-[11px] text-slate-500">
              Compte : <strong>{totpModal.username}</strong>
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(totpModal.secret)
                  showToast('success', 'Clé secrète copiée')
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-violet-600 px-3 py-2 text-xs font-bold text-white hover:bg-violet-700"
              >
                <Copy size={13} /> Copier la clé
              </button>
              <button
                type="button"
                onClick={() => setTotpModal(null)}
                className="rounded-xl border border-border px-4 py-2 text-xs font-semibold hover:bg-muted"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {inviteModal && (
        <div className="fixed inset-0 z-[10060] flex items-center justify-center bg-black/50 p-4" onClick={() => setInviteModal(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl space-y-4 text-center" onClick={e => e.stopPropagation()}>
            <h4 className="font-bold text-base text-slate-900">Inviter {inviteModal.displayName}</h4>
            <p className="text-xs text-slate-600">
              Saisissez ce code à usage unique sur le <strong>2nd PC</strong> (valable 10 minutes) :
            </p>
            <div className="rounded-2xl border-2 border-violet-200 bg-violet-50 py-4">
              <span className="font-mono text-3xl font-black tracking-[0.25em] text-violet-900 select-all">
                {inviteModal.code}
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              Identifiant : <strong>{inviteModal.username}</strong> · Serveur : {inviteModal.serverUrl}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(inviteModal.code)
                  showToast('success', 'Code copié')
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-violet-600 px-3 py-2 text-xs font-bold text-white hover:bg-violet-700"
              >
                <Copy size={13} /> Copier le code
              </button>
              <button
                type="button"
                onClick={() => setInviteModal(null)}
                className="rounded-xl border border-border px-4 py-2 text-xs font-semibold hover:bg-muted"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Team Users & Permission Matrix */}
      <div className="bg-white border border-border rounded-xl overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border bg-muted/40">
          <div className="flex items-center gap-2 min-w-0">
            <Shield size={15} className="text-violet-600 shrink-0" />
            <span className="font-bold text-xs uppercase tracking-wider">Utilisateurs & niveaux de contrôle</span>
          </div>
          {online && (
            <button
              type="button"
              onClick={() => setShowCreate(v => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 whitespace-nowrap shrink-0"
            >
              <UserPlus size={13} /> Ajouter
            </button>
          )}
        </div>

        {showCreate && (
          <form onSubmit={e => void handleCreateUser(e)} className="p-4 border-b border-border bg-violet-50/40 space-y-2.5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                required
                placeholder="Nom affiché (ex. Amira)"
                value={form.displayName}
                onChange={e => setForm(f => ({ ...f, displayName: e.target.value }))}
                className="w-full min-w-0 px-3 py-2 rounded-lg border border-border text-xs bg-white"
              />
              <input
                required
                placeholder="E-mail ou identifiant (ex. hamdi@gmail.com)"
                value={form.username}
                onChange={e => setForm(f => ({ ...f, username: e.target.value }))}
                className="w-full min-w-0 px-3 py-2 rounded-lg border border-border text-xs bg-white"
              />
              <input
                type="password"
                placeholder="Mot de passe (optionnel — QR auto)"
                value={form.password}
                onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                className="w-full min-w-0 px-3 py-2 rounded-lg border border-border text-xs bg-white"
              />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <select
                value={form.role}
                onChange={e => setForm(f => ({ ...f, role: e.target.value as TeamRole }))}
                className="min-w-0 flex-1 sm:flex-none sm:w-64 max-w-full px-3 py-2 rounded-lg border border-border text-xs bg-white"
              >
                <option value="cashier">{ROLE_LABEL.cashier}</option>
                <option value="manager">{ROLE_LABEL.manager}</option>
                <option value="boss">{ROLE_LABEL.boss}</option>
                <option value="admin">{ROLE_LABEL.admin}</option>
              </select>
              <button
                type="submit"
                disabled={loading}
                className="shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
              >
                <QrCode size={13} /> Créer + QR
              </button>
            </div>
          </form>
        )}

        <div className="divide-y divide-border">
          {users.length === 0 ? (
            <div className="p-5 text-xs text-text-muted text-center">
              {online ? 'Aucun compte chargé — vérifiez que vous êtes sur le Seed PC admin.' : 'Hors ligne.'}
            </div>
          ) : (
            users.map(user => (
              <div key={user.id} className={cn('p-4 space-y-2.5', !user.active && 'opacity-60 bg-slate-50')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-violet-100 text-violet-900">
                      {user.displayName}
                    </span>
                    <span className="text-xs text-text-muted break-all">@{user.username}</span>
                    {!user.active && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800">
                        Désactivé
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <select
                      value={user.role}
                      onChange={e => void handleRoleChange(user, e.target.value as TeamRole)}
                      className="min-w-0 max-w-full px-2.5 py-1.5 rounded-lg border border-border text-xs bg-white"
                    >
                      <option value="cashier">{ROLE_LABEL.cashier}</option>
                      <option value="manager">{ROLE_LABEL.manager}</option>
                      <option value="boss">{ROLE_LABEL.boss}</option>
                      <option value="admin">{ROLE_LABEL.admin}</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleSetupTotp(user)}
                      className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-900 text-[11px] font-bold hover:bg-emerald-100"
                      title="Activer / afficher le QR code Google Authenticator (OTP 6 chiffres)"
                    >
                      <QrCode size={12} /> OTP (QR)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleInvite(user)}
                      className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-violet-200 bg-violet-50 text-violet-900 text-[11px] font-bold hover:bg-violet-100"
                      title="Créer un code d’invitation à usage unique (10 min)"
                    >
                      <QrCode size={12} /> Inviter
                    </button>
                    <button
                      type="button"
                      onClick={() => setResetUserId(resetUserId === user.id ? null : user.id)}
                      className="shrink-0 p-1.5 rounded-lg border border-border hover:bg-muted"
                      title="Réinitialiser le mot de passe"
                    >
                      <KeyRound size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleActive(user)}
                      className={cn(
                        'shrink-0 p-1.5 rounded-lg border text-xs',
                        user.active ? 'border-rose-200 text-rose-700 hover:bg-rose-50' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                      )}
                      title={user.active ? 'Désactiver' : 'Réactiver'}
                    >
                      {user.active ? <Ban size={13} /> : <RotateCcw size={13} />}
                    </button>
                  </div>
                </div>

                {resetUserId === user.id && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="password"
                      placeholder="Nouveau mot de passe (8+ car.)"
                      value={resetPassword}
                      onChange={e => setResetPassword(e.target.value)}
                      className="w-full sm:w-56 min-w-0 px-2.5 py-1.5 rounded-lg border border-border text-xs bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => void handleResetPassword(user.id)}
                      className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700"
                    >
                      Valider
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {PERMISSION_LABELS.map(({ key, label }) => {
                    const enabled = Boolean(user.permissions[key])
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => void handleTogglePerm(user, key)}
                        className={cn(
                          'px-2 py-1 rounded-full text-[11px] font-medium border transition-colors',
                          enabled
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-white border-border text-text-muted hover:bg-muted'
                        )}
                      >
                        {enabled ? '✓ ' : '○ '}
                        {label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Connected Devices */}
      <div className="bg-white border border-border rounded-xl overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border bg-muted/40">
          <Monitor size={15} className="text-emerald-600" />
          <span className="font-bold text-xs uppercase tracking-wider">Appareils connectés</span>
        </div>
        <div className="divide-y divide-border">
          {devices.length === 0 ? (
            <div className="p-5 text-xs text-text-muted text-center">Aucun appareil enregistré.</div>
          ) : (
            devices.map(dev => (
              <div key={dev.device_id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  {deviceIcon(dev.platform)}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{dev.name}</span>
                      {dev.is_seed_pc && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-100 text-violet-900">
                          Seed PC
                        </span>
                      )}
                      {dev.online && !dev.revoked_at ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-900">
                          <CheckCircle2 size={10} /> En ligne
                        </span>
                      ) : dev.revoked_at ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800">
                          Révoqué
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600">
                          Hors ligne
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-text-muted">{dev.platform} · v{dev.app_version || '—'}</p>
                  </div>
                </div>
                {online && !dev.is_seed_pc && !dev.revoked_at && (
                  <button
                    type="button"
                    onClick={() => void handleRevoke(dev.device_id, dev.name)}
                    className="shrink-0 whitespace-nowrap px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 text-xs font-semibold hover:bg-rose-50"
                  >
                    Révoquer
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
