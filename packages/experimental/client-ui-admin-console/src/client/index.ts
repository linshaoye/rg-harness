import type { Context } from '@deepseek-ai/cordis'
import { mountAdminConsole } from './mount.ts'
import type { AdminConsoleLocaleKey } from './locales.ts'

export { inject } from './mount.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    adminConsole: AdminConsoleLocaleKey
  }
}

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountAdminConsole(ctx)
}
