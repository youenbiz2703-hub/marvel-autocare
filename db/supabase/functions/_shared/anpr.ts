// Number-plate recognition (ANPR) camera events.
//
// Two ways in:
//  1. JSON from any middleware or camera that can send it:
//       { "plate": "ABC1234", "confidence": 97.5, "seen_at": "2026-12-11T09:30:00+08:00", "event_id": "..." }
//  2. Hikvision-style XML alerts (EventNotificationAlert with <licensePlate>,
//     <confidenceLevel>, <dateTime>), also when sent as multipart with pictures.
// Each camera gets its own URL: .../anpr-webhook?camera=<camera id>&key=<ANPR_WEBHOOK_KEY>
// Field names differ between camera models and firmware: confirm with the
// installer on site, and extend parseAnpr if a model sends something else.
import { safeEqual } from './payments.ts'

export interface PlateRead { plate: string; confidence: number | null; seenAt: string | null; eventId: string | null }

const tag = (xml: string, names: string[]) => {
  for (const n of names) {
    const m = xml.match(new RegExp(`<(?:\\w+:)?${n}>\\s*([^<]*?)\\s*</(?:\\w+:)?${n}>`, 'i'))
    if (m && m[1]) return m[1]
  }
  return null
}

export function parseAnpr(body: string, contentType: string): PlateRead | null {
  const ct = contentType.toLowerCase()
  if (ct.includes('json') || body.trim().startsWith('{')) {
    try {
      const j = JSON.parse(body)
      const plate = j.plate ?? j.plate_number ?? j.licensePlate ?? j.license_plate
      if (!plate) return null
      const conf = j.confidence ?? j.confidenceLevel ?? null
      return { plate: String(plate), confidence: conf == null ? null : Number(conf), seenAt: j.seen_at ?? j.dateTime ?? j.timestamp ?? j.time ?? null, eventId: j.event_id ?? j.eventId ?? j.id ?? null }
    } catch { return null }
  }
  // XML, possibly inside a multipart body next to JPEG parts: look for the alert text.
  const start = body.search(/<(?:\w+:)?EventNotificationAlert[\s>]/i)
  const xml = start >= 0 ? body.slice(start) : body
  const plate = tag(xml, ['licensePlate', 'plateNumber', 'PlateNumber', 'plate'])
  if (!plate) return null
  const conf = tag(xml, ['confidenceLevel', 'confidence'])
  return { plate, confidence: conf == null ? null : Number(conf), seenAt: tag(xml, ['dateTime', 'DateTime']), eventId: tag(xml, ['UUID', 'eventId', 'activePostCount']) }
}

export function keyMatches(given: string | null, expected: string): boolean {
  return !!expected && !!given && safeEqual(given, expected)
}

export async function eventKeyFor(r: PlateRead, cameraId: string): Promise<string> {
  if (r.eventId) return `${cameraId}:${r.eventId}`
  // no id from the camera: same plate at the same second is the same event
  const second = r.seenAt ? new Date(r.seenAt).toISOString().slice(0, 19) : new Date().toISOString().slice(0, 19)
  return `${cameraId}:${r.plate.replace(/\s/g, '').toUpperCase()}:${second}`
}
