type PrintResult = { success: boolean; error?: string; uncertain?: boolean; busy?: boolean }
type TicketApi = {
  settingsGetAll: () => Promise<Record<string, string>>
  getPrinters?: () => Promise<Array<{ name: string }>>
  printContent?: (html: string, printer: string, options: Record<string, unknown>) => Promise<PrintResult>
}
const activeTickets = new Set<string>()

/** One deliberate click = one spool submission; never retry an uncertain result. */
export async function quickTicketPrint(api: TicketApi, saleId: string, buildHtml: () => string): Promise<PrintResult> {
  if (activeTickets.has(saleId)) return { success: false, busy: true }
  activeTickets.add(saleId)
  let submitting = false
  try {
    if (!api.getPrinters || !api.printContent) return { success: false, error: 'Impression rapide disponible dans l’application Windows.' }
    const [settings, printers] = await Promise.all([api.settingsGetAll(), api.getPrinters()])
    const printer = settings.impression_printer_ticket
    if (!printer || !printers.some(item => item.name === printer)) {
      return { success: false, error: 'Choisissez d’abord votre imprimante ticket dans Aperçu / réglages. Elle sera mémorisée pour les prochaines impressions rapides.' }
    }
    const html = buildHtml()
    if (!html.trim()) return { success: false, error: 'Le ticket est vide.' }
    submitting = true
    return await api.printContent(html, printer, {
      pageSize: String(settings.impression_largeur) === '80' ? '80mm' : '58mm',
      silent: true, printBackground: true, color: false, copies: 1, timeoutMs: 90_000,
    })
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error), ...(submitting ? { uncertain: true } : {}) }
  } finally {
    activeTickets.delete(saleId)
  }
}
