// Older CDN entries predate the second allowed CORS origin.
export function cdnUrl(url: string) {
  if (import.meta.env.MODE !== 'en') return url
  return url + (url.includes('?') ? '&' : '?') + 'site=en'
}
