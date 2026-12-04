/** MIME type carrying pool eval ids while dragging onto the inbox column. */
export const POOL_DRAG_TYPE = 'application/x-dsh-manager-pool'

/** Read a pool drag payload; malformed or foreign payloads yield no ids. */
export function readPoolDragIds(dataTransfer: DataTransfer): readonly string[] {
  const raw = dataTransfer.getData(POOL_DRAG_TYPE)
  if (raw === '') return []
  try {
    const ids = JSON.parse(raw) as unknown
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}
