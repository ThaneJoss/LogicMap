import type { AnalysisSentence } from '../analysis/index.ts'

export const BATCH_SIZE = 12

export async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function hashText(text: string) {
  return sha256(new TextEncoder().encode(text).buffer)
}

// Stable across JSON property order and the worker's input normalization.
export function fingerprint(sentences: readonly AnalysisSentence[]) {
  return hashText(JSON.stringify(sentences.map(({ id, text, page, section, block }) =>
    [id, text.trim(), page, section, ...(block ? [block] : [])])))
}
