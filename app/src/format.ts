export const rm = (sen: number | null | undefined) => {
  const v = (sen ?? 0) / 100
  return 'RM ' + v.toLocaleString('en-MY', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })
}
export const toSen = (text: string) => Math.round(parseFloat(text.replace(/[^0-9.]/g, '') || '0') * 100)

const tz = 'Asia/Kuala_Lumpur'
export const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-MY', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : ''
export const dateOnly = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-MY', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }) : ''
export const todayKL = () => new Date().toLocaleDateString('en-CA', { timeZone: tz })

export const methodLabel: Record<string, string> = { cash: 'Cash', card: 'Card', duitnow: 'DuitNow QR', ewallet: 'E-wallet', other: 'Other', online: 'Online payment' }
export const bodyLabel: Record<string, string> = { sedan: 'Sedan', suv: 'SUV', mpv: 'MPV', hatchback: 'Hatchback', other: 'Other' }

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^error:\s*/i, '')
