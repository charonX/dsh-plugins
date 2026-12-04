import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { EffectStorePort } from './effect-queue.ts'
import { effectsDomain, type EffectId, type EffectRecord } from './effects-domain.ts'

export function createDomainEffectStore(ctx: Context, domain: Domain<typeof effectsDomain>): EffectStorePort {
  const table = () => domain.table('effects')
  return {
    list(): readonly EffectRecord[] {
      return [...table().entries()].map(([, value]) => value)
    },
    async put(record: EffectRecord): Promise<void> {
      await table().put(record.id as EffectId, record)
    },
    subscribe(listener: () => void): () => void {
      return ctx.on('domain/changed', (change) => {
        if (change.domain === effectsDomain.name && change.table === 'effects') listener()
      })
    },
  }
}
