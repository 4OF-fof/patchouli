import type { Json } from '../../plugins/sdk'

export const isJson = (v: unknown): v is Json =>
  v === null ||
  typeof v === 'boolean' ||
  typeof v === 'number' ||
  typeof v === 'string' ||
  (Array.isArray(v) ? v.every(isJson) : typeof v === 'object' && Object.values(v).every(isJson))
