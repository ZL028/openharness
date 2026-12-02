import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'

interface Place {
  latitude: number
  longitude: number
  accuracy?: number
  source: 'device' | 'ip'
  label: string
}

/**
 * Where the user is: the device position when they allow it (browser / Windows location), otherwise a
 * city-level estimate from the IP address. Each call asks again; nothing is stored.
 */
export function locationTools(options: { fetch?: typeof fetch } = {}): ToolDefinition[] {
  const doFetch = options.fetch ?? fetch
  const reverse = async (lat: number, lon: number, signal: AbortSignal): Promise<string> => {
    try {
      const res = await doFetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`, { signal })
      if (!res.ok) return ''
      const r = (await res.json()) as { countryName?: string; principalSubdivision?: string; city?: string; locality?: string }
      return [r.countryName, r.principalSubdivision, r.city, r.locality].filter((v, i, all) => v && all.indexOf(v) === i).join(' ')
    } catch {
      return ''
    }
  }
  return [
    defineTool({
      name: 'get_location',
      description:
        'Get the user\'s current location for "near me" requests. Asks the user each time; falls back to a city-level IP estimate. Coordinates are WGS-84. Never save the coordinates or a precise address to memory.',
      schema: z.object({ reason: z.string().min(2).max(120).describe('Why, shown to the user, e.g. "查找附近的酒店"') }),
      label: (input) => input.reason,
      async execute(input, context) {
        let place: Place | undefined
        let note = ''
        if (context.interaction?.locate) {
          try {
            const pos = await context.interaction.locate(input.reason, context.signal)
            if (pos) place = { ...pos, source: 'device', label: await reverse(pos.latitude, pos.longitude, context.signal) }
            else note = 'The user declined or the device has no location; '
          } catch (error) {
            if (context.signal.aborted) throw error
            note = 'Device location failed; '
          }
        }
        if (!place) {
          const res = await doFetch('https://ipapi.co/json/', { signal: context.signal }).catch(() => undefined)
          const ip = res?.ok ? ((await res.json()) as { latitude?: number; longitude?: number; city?: string; region?: string; country_name?: string }) : undefined
          if (ip?.latitude == null || ip.longitude == null) return { content: `${note}no IP estimate either. Ask the user where they are.`, isError: true }
          place = { latitude: ip.latitude, longitude: ip.longitude, source: 'ip', label: [ip.country_name, ip.region, ip.city].filter(Boolean).join(' ') }
        }
        const precision = place.source === 'device' ? `device location${place.accuracy ? `, ±${Math.round(place.accuracy)} m` : ''}` : 'IP estimate, city level only (a VPN makes it wrong); confirm with the user before relying on it'
        return {
          content: `${note}${place.label || 'Unknown area'} — ${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)} (WGS-84, ${precision}). For map links pass near: "${place.longitude.toFixed(6)},${place.latitude.toFixed(6)}".`,
        }
      },
    }),
  ]
}