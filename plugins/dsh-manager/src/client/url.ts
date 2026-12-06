export function hasExternalUrl(url: string | undefined): url is string {
  return typeof url === 'string' && url.trim() !== ''
}
