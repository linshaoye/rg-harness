import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-project-catalog/remote'
import type {} from '@deepseek-ai/dsh-client-ui-admin-console/remote'
import catalogRemote from '@deepseek-ai/dsh-project-catalog/remote'
import consoleRemote from '@deepseek-ai/dsh-client-ui-admin-console/remote'
import { AdminConsoleIcon } from './AdminConsoleIcon.tsx'
import { AdminConsolePage } from './AdminConsolePage.tsx'
import { AiConsoleIcon } from './AiConsoleIcon.tsx'
import { AiConsolePage } from './AiConsolePage.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import type { ConsoleState, InstructionsMode } from '../types.ts'

/** Services provided before this plugin runs; both Remote namespaces arrive with {@link mountAdminConsole}'s own mounts. */
export const inject = ['remote', 'slots', 'locale']

/** The sidebar entry and the main panel of the GitLab project manager. */
export const ADMIN_PANEL_ID = 'admin-console' as MainPanelId

/** The sidebar entry and the main panel of the prompt and tool console. */
export const AI_PANEL_ID = 'ai-console' as MainPanelId

/**
 * Mount both Remote namespaces and contribute the Admin console and AI console sidebar entries with the pages they
 * open once their namespaces arrive.
 * @param ctx - the browser plugin context.
 * @returns the disposer that withdraws both pages before unmounting their Remote namespaces in reverse order.
 */
export async function mountAdminConsole(ctx: Context): Promise<() => Promise<void>> {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'admin-console: dictionaries')
  const unmountCatalog = await ctx.remote.$mount(catalogRemote)
  let unmountConsole: () => Promise<void>
  try {
    unmountConsole = await ctx.remote.$mount(consoleRemote)
  } catch (error) {
    await unmountCatalog()
    throw error
  }
  // Each page registers against its own Remote namespace, so it waits for that namespace rather than blocking the
  // plugin on a service nothing else provides. The sidebar entry and the page it opens share one panel id.
  const catalogPanel = ctx.inject(['remote.projectCatalog'], (scope) => {
    const t = scope.locale.bind(NS)
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main',
      key: ADMIN_PANEL_ID,
      locale: NS,
      inject: () => ({
        listManagedProjects: async () => {
          const answer = await scope.remote.projectCatalog.listManagedProjects()
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        saveManagedProject: async (request: import('@deepseek-ai/dsh-project-catalog').SaveManagedProjectRequest) => {
          const answer = await scope.remote.projectCatalog.saveManagedProject(request)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        deleteManagedProject: async (id: string) => {
          const answer = await scope.remote.projectCatalog.deleteManagedProject(id)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        updateManagedProject: async (id: string) => {
          const answer = await scope.remote.projectCatalog.updateManagedProject(id)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        commitManagedProject: async (id: string, message: string) => {
          const answer = await scope.remote.projectCatalog.commitManagedProject(id, message)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        pushManagedProject: async (id: string) => {
          const answer = await scope.remote.projectCatalog.pushManagedProject(id)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
      }),
    }, AdminConsolePage))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist',
      id: ADMIN_PANEL_ID,
      order: 20,
      label: () => t('panel.admin'),
      locale: NS,
    }, AdminConsoleIcon))
  })
  const aiPanel = ctx.inject(['remote.adminConsole'], (scope) => {
    const t = scope.locale.bind(NS)
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main',
      key: AI_PANEL_ID,
      locale: NS,
      inject: () => ({
        read: async (): Promise<ConsoleState> => {
          const answer = await scope.remote.adminConsole.read()
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        setToolEnabled: async (name: string, enabled: boolean): Promise<ConsoleState> => {
          const answer = await scope.remote.adminConsole.setToolEnabled(name, enabled)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        saveInstructions: async (instructions: string, mode: InstructionsMode): Promise<ConsoleState> => {
          const answer = await scope.remote.adminConsole.saveInstructions(instructions, mode)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        saveSectionEdit: async (name: string, text: string): Promise<ConsoleState> => {
          const answer = await scope.remote.adminConsole.saveSectionEdit(name, text)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
        resetSectionEdit: async (name: string): Promise<ConsoleState> => {
          const answer = await scope.remote.adminConsole.resetSectionEdit(name)
          if (!answer.ok) throw new Error(answer.error.message)
          return answer.value
        },
      }),
    }, AiConsolePage))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist',
      id: AI_PANEL_ID,
      order: 30,
      label: () => t('panel.ai'),
      locale: NS,
    }, AiConsoleIcon))
  })
  const withdraw = async (): Promise<void> => {
    await Promise.all([catalogPanel.dispose(), aiPanel.dispose()])
    await unmountConsole()
    await unmountCatalog()
  }
  try {
    await catalogPanel
    await aiPanel
  } catch (error) {
    await withdraw()
    throw error
  }
  return withdraw
}
