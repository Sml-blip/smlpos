export type QuickPrintResult = { success: boolean; error?: string; uncertain?: boolean; busy?: boolean }
type PrintApi = {
  settingsGetAll: () => Promise<Record<string, string>>
  getPrinters?: () => Promise<Array<{ name: string }>>
  printContent?: (html: string, printer: string, options: Record<string, unknown>) => Promise<QuickPrintResult>
}
const active = new Set<string>()

export async function quickDocumentPrint(api: PrintApi, jobKey: string, prepare: () => Promise<string>,
  settingsKey = 'impression_printer_a4', pageSize = 'A4'): Promise<QuickPrintResult> {
  if (active.has(jobKey)) return { success: false, busy: true }
  active.add(jobKey)
  let submitting = false
  try {
    if (!api.getPrinters || !api.printContent) return { success: false, error: 'Impression rapide disponible dans l’application Windows.' }
    const [settings, printers] = await Promise.all([api.settingsGetAll(), api.getPrinters()])
    const printer = settings[settingsKey]
    if (!printer || !printers.some(item => item.name === printer)) {
      return { success: false, error: 'Choisissez d’abord votre imprimante dans Aperçu / réglages. Elle sera mémorisée pour les prochaines impressions rapides.' }
    }
    const html = await prepare()
    if (!html.trim()) return { success: false, error: 'Document vide : aucune impression envoyée.' }
    submitting = true
    return await api.printContent(html, printer, { pageSize, silent: true, printBackground: true, color: true, copies: 1, timeoutMs: 90_000 })
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error), ...(submitting ? { uncertain: true } : {}) }
  } finally { active.delete(jobKey) }
}
