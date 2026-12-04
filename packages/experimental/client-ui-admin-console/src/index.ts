/**
 * Host half of the admin console: reads the tools and the assembled system prompt of the running composition, switches
 * tools off for every Agent, edits or closes individual prompt sections, and stores instruction text in this plugin's
 * profile entry.
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-settings'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ConsoleSectionView, ConsoleState, ConsoleToolView, InstructionsMode, SectionEditState } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Plugins page admin console; present while its bundle is enabled. */
    adminConsole: AdminConsole
  }
}

/** Section name this plugin owns in the assembled system prompt. */
const SECTION = 'admin-console:instructions'

/** Composition choices and the live console state, both read when a request is assembled. */
export interface Config {
  /** Tools every Agent must not call; the reserved program entry stays available. */
  disabledTools: Volatile<string[]>
  /** Instruction text the console appends to, or puts in place of, the assembled system prompt. */
  instructions: Volatile<string>
  /** How `instructions` joins the assembled system prompt. */
  instructionsMode: Volatile<InstructionsMode>
  /**
   * Replacement text keyed by assembled section name. A nonempty value replaces that section's text; an empty value
   * switches the section off. Removing the entry restores the section's own text.
   */
  sectionEdits: Volatile<Record<string, string>>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function refused(action: 'tool' | 'instructions' | 'section', message: string, cause?: unknown): RemoteError {
  return new RemoteError('adminConsole/refused', message, { action }, { cause })
}

/** How the saved section edits treat one assembled section. */
function editStateOf(edits: Record<string, string>, name: string): SectionEditState {
  if (!Object.hasOwn(edits, name)) return 'none'
  return edits[name]?.trim().length === 0 ? 'closed' : 'edited'
}

/**
 * Streams and changes what the model is offered for the whole composition: the tools its Agents may call, the
 * instruction text saved in this plugin's profile entry, and each assembled prompt section's text.
 */
export default class AdminConsole extends TypertRemoteService {
  static Config = z.object({
    disabledTools: z.array(z.string()).default([]).volatile(),
    instructions: z.string().default('').volatile(),
    instructionsMode: z.union(['append', 'replace'] as const).default('append').volatile(),
    sectionEdits: z.dict(z.string()).default({}).volatile(),
  })

  /** A service method's `this.ctx` is the caller's context, so the methods reach the other services through this one. */
  private readonly host: Context
  /** Profile-local entry id used by Settings; absent when the plugin was mounted without Loader. */
  private readonly entryId: string | undefined
  /** Applies the saved switches and instruction text; a no-op until the services they need are available. */
  private refresh: () => void = () => {}

  /**
   * @param ctx - the Host plugin context.
   * @param config - validated volatile fields that `settings.update()` rewrites in place.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'adminConsole')
    this.host = ctx
    this.entryId = ctx.fiber.entry?.options.id
    // The Loader dispatches this event to the entry's own context, so it must be observed here rather than on the
    // injected child that applies the values.
    ctx.on('loader/volatile-update', () => { this.refresh() })
    ctx.inject(['tools', 'agents', 'systemPrompt'], (scope) => { this.follow(scope) })
  }

  /**
   * Read the tools every Agent sees and the sections the next request is assembled from.
   * @returns the saved instruction text with its mode, the assembled sections, and every tool any Agent can call.
   */
  @Remote
  async read(): Promise<ConsoleState> {
    const tools = this.host.get('tools')
    const systemPrompt = this.host.get('systemPrompt')
    let toolViews: ConsoleToolView[] = []
    let toolsError: string | undefined
    if (tools === undefined) {
      toolsError = 'this composition has no tool registry'
    } else {
      try {
        toolViews = [...(await this.toolCatalog()).values()]
          .sort((left, right) => left.name.localeCompare(right.name))
      } catch (error) {
        toolsError = messageOf(error)
      }
    }
    let sections: ConsoleSectionView[] = []
    let promptError: string | undefined
    let conflict: string | undefined
    if (systemPrompt === undefined) {
      promptError = 'this composition has no system prompt registry'
    } else {
      try {
        const assembly = await systemPrompt.assemble()
        const edits = this.config.sectionEdits.get()
        conflict = assembly.sections.find(section => section.complete === true && section.name !== SECTION)?.name
        const listed = assembly.sections
          .filter(section => section.retire !== true && section.text.trim().length > 0)
          .map((section): ConsoleSectionView => ({
            name: section.name,
            order: section.order,
            text: section.text,
            complete: section.complete === true,
            edit: editStateOf(edits, section.name),
            editable: section.name !== SECTION && section.complete !== true,
          }))
        // A switched-off section renders no text; keep a placeholder so the page can switch it back on.
        for (const name of Object.keys(edits).sort()) {
          if (edits[name]?.trim().length !== 0 || listed.some(section => section.name === name)) continue
          listed.push({ name, order: Number.MAX_SAFE_INTEGER, text: '', complete: false, edit: 'closed', editable: true })
        }
        sections = listed
      } catch (error) {
        promptError = messageOf(error)
      }
    }
    return {
      available: tools !== undefined && systemPrompt !== undefined,
      persisted: this.entryId !== undefined && this.host.get('settings') !== undefined,
      instructions: this.config.instructions.get(),
      mode: this.config.instructionsMode.get(),
      sections,
      tools: toolViews,
      toolsError,
      promptError,
      conflict,
    }
  }

  /**
   * Switch one tool off or on for every Agent. A switched-off tool leaves each Agent's tool list and its calls are
   * refused; the reserved PTC program entry cannot be switched off.
   * @param name - the tool's registry name.
   * @param enabled - whether the tool stays callable.
   * @returns the state after the change.
   * @throws RemoteError `adminConsole/refused` when this registry offers no such tool, when the profile cannot store
   *   the switch, or when the name is the reserved program entry.
   */
  @Remote
  async setToolEnabled(name: string, enabled: boolean): Promise<ConsoleState> {
    if (name === RUN_CODE_NAME) throw refused('tool', `"${RUN_CODE_NAME}" is the reserved program entry and cannot be switched off`)
    const tools = this.host.get('tools')
    if (tools === undefined) throw refused('tool', 'this composition has no tool registry')
    const names = new Set(this.denyNames())
    if (enabled) {
      names.delete(name)
    } else {
      try {
        if (!(await this.toolCatalog()).has(name)) throw new Error(`no tool is registered as "${name}"`)
      } catch (error) {
        throw refused('tool', messageOf(error), error)
      }
      names.add(name)
    }
    await this.persist({ disabledTools: [...names].sort() }, 'tool')
    this.refresh()
    return await this.read()
  }

  /**
   * Save instruction text into this plugin's profile entry and apply it to the assembled system prompt. Appending adds
   * the text after the built-in sections; replacing makes it the complete system prompt.
   * @param instructions - the text to save; surrounding whitespace is dropped.
   * @param mode - whether the text is appended to or replaces the assembled prompt.
   * @returns the state after the change.
   * @throws RemoteError `adminConsole/refused` when a replacement is empty, when another plugin's complete section is
   *   active, or when the profile cannot store the change.
   */
  @Remote
  async saveInstructions(instructions: string, mode: InstructionsMode): Promise<ConsoleState> {
    const text = instructions.trim()
    if (mode === 'replace') {
      if (text.length === 0) throw refused('instructions', 'a replacement system prompt cannot be empty')
      const systemPrompt = this.host.get('systemPrompt')
      if (systemPrompt === undefined) throw refused('instructions', 'this composition has no system prompt registry')
      let foreign: string | undefined
      try {
        foreign = (await systemPrompt.assemble()).sections
          .find(section => section.complete === true && section.name !== SECTION)?.name
      } catch (error) {
        throw refused('instructions', messageOf(error), error)
      }
      if (foreign !== undefined) {
        throw refused('instructions', `another complete prompt section is active: "${foreign}"; remove it before replacing the prompt`)
      }
    }
    await this.persist({ instructions: text, instructionsMode: mode }, 'instructions')
    this.refresh()
    return await this.read()
  }

  /**
   * Replace one assembled section's text in every later assembly. The replacement is literal, so `{{variable}}`
   * references stay text; an empty text switches the section off.
   * @param name - the assembled section's name.
   * @param text - the replacement text; surrounding whitespace is dropped.
   * @returns the state after the change.
   * @throws RemoteError `adminConsole/refused` when the section is missing, read-only, or the profile cannot store
   *   the change.
   */
  @Remote
  async saveSectionEdit(name: string, text: string): Promise<ConsoleState> {
    const target = await this.editableSection(name)
    await this.persistSectionEdit(target, text.trim())
    return await this.read()
  }

  /**
   * Restore one section's own text by removing the console's saved replacement.
   * @param name - the assembled section's name.
   * @returns the state after the change.
   * @throws RemoteError `adminConsole/refused` when the section is missing, read-only, or the profile cannot store
   *   the change.
   */
  @Remote
  async resetSectionEdit(name: string): Promise<ConsoleState> {
    const target = await this.editableSection(name)
    await this.persistSectionEdit(target, null)
    return await this.read()
  }

  /** Save a patch into this plugin's profile entry, reporting the Loader's refusal as a Remote failure. */
  private async persist(
    patch: { disabledTools?: string[]; instructions?: string; instructionsMode?: InstructionsMode },
    action: 'tool' | 'instructions',
  ): Promise<void> {
    const settings = this.host.get('settings')
    const entry = this.entryId
    if (settings === undefined || entry === undefined) {
      throw refused(action, 'this plugin has no profile entry with editable settings')
    }
    try {
      await settings.update(entry, patch)
    } catch (error) {
      throw refused(action, messageOf(error), error)
    }
  }

  /**
   * Resolve a section this console may change. A complete prompt and this plugin's own instruction section belong to
   * their owners, and a name no current assembly carries is refused rather than saved as a dead entry.
   * @param name - the section name the caller names.
   * @returns the trimmed section name.
   * @throws RemoteError `adminConsole/refused` when the name is missing, read-only, or names no section.
   */
  private async editableSection(name: string): Promise<string> {
    const target = name.trim()
    if (target.length === 0) throw refused('section', 'a section name is required')
    if (target === SECTION) {
      throw refused('section', `"${SECTION}" follows the saved instruction text; change the instructions instead`)
    }
    const systemPrompt = this.host.get('systemPrompt')
    if (systemPrompt === undefined) throw refused('section', 'this composition has no system prompt registry')
    let complete: boolean | undefined
    try {
      const assembly = await systemPrompt.assemble()
      const section = assembly.sections.find(entry => entry.name === target)
      complete = section?.complete
      if (section === undefined && !Object.hasOwn(this.config.sectionEdits.get(), target)) {
        throw new Error(`no prompt section is named "${target}"`)
      }
    } catch (error) {
      throw refused('section', messageOf(error), error)
    }
    if (complete === true) {
      throw refused('section', `section "${target}" is the complete system prompt; its owner controls its text`)
    }
    return target
  }

  /**
   * Store or remove one section edit in this plugin's profile entry. A dictionary key cannot be removed by the merge
   * update, so both writes address the key itself.
   * @param name - the section name.
   * @param text - the saved replacement, or `null` to restore the section's own text.
   * @throws RemoteError `adminConsole/refused` when the profile cannot store the change.
   */
  private async persistSectionEdit(name: string, text: string | null): Promise<void> {
    const settings = this.host.get('settings')
    const entry = this.entryId
    if (settings === undefined || entry === undefined) {
      throw refused('section', 'this plugin has no profile entry with editable settings')
    }
    const op: SettingsPathOp = text === null
      ? { op: 'unset', path: ['sectionEdits', name] }
      : { op: 'set', path: ['sectionEdits', name], value: text }
    try {
      await settings.mutate(entry, [op])
    } catch (error) {
      throw refused('section', messageOf(error), error)
    }
  }

  /**
   * Read every tool the composition can offer: the unscoped registrations, each declared preset's composition, and
   * each live Agent's own view. Preset plugins register most tools inside their preset scope, so an unscoped read
   * lists only the root-level leftovers, and the page would look empty before any session opens. The registration
   * directory is read instead of the model-facing list, so a tool this console switched off still appears here and
   * can be switched back on.
   * @returns the tools keyed by name, each with this console's switch state.
   * @throws Error when no scope could be read, which leaves the catalog unknown rather than empty.
   */
  private async toolCatalog(): Promise<Map<string, ConsoleToolView>> {
    const tools = this.host.get('tools')
    if (tools === undefined) throw new Error('this composition has no tool registry')
    const disabled = new Set(this.denyNames())
    const catalog = new Map<string, ConsoleToolView>()
    let failure: unknown
    let answered = 0
    /** Add one scope's directory; a scope whose root is missing or unloaded contributes nothing. */
    const collect = (scope?: ScopeKey): void => {
      let offered: readonly ToolDefinition[]
      try {
        offered = tools.getAllRegistered(scope)
      } catch (error) {
        failure = error
        return
      }
      answered += 1
      for (const tool of offered) {
        if (tool.name === RUN_CODE_NAME || catalog.has(tool.name)) continue
        catalog.set(tool.name, { name: tool.name, description: tool.description, disabled: disabled.has(tool.name) })
      }
    }
    collect(undefined)
    for (const agent of this.host.get('agents')?.list() ?? []) collect(agent)
    const presets = this.host.get('agentPresets')
    if (presets !== undefined) {
      for (const preset of await presets.list()) {
        if (preset.broken !== undefined) continue
        try {
          await using lease = await presets.acquireScope(preset.id)
          collect(lease.key)
        } catch (error) {
          // A preset retired between listing and acquisition offers no tools; other presets still answer.
          failure = error
        }
      }
    }
    if (answered === 0) throw failure instanceof Error ? failure : new Error(messageOf(failure))
    return catalog
  }

  /** The saved names to deny, name-sorted, without duplicates and the reserved program entry. */
  private denyNames(): string[] {
    return [...new Set(this.config.disabledTools.get())].filter(name => name.length > 0 && name !== RUN_CODE_NAME).sort()
  }

  /**
   * Apply the saved state while the tool registry, the Agents, and the system prompt are available, and follow every
   * later Agent, tool registration, and volatile value.
   * @param scope - the injected child context whose services this applies.
   */
  private follow(scope: Context): void {
    /** One Agent's lifted restriction; the registry exempts an Agent's own registrations, guarded below. */
    const masks = new Map<Agent, () => void>()
    let appliedDeny: string | undefined
    let appliedComplete: boolean | undefined
    let section: (() => void) | undefined
    let refreshing = false
    let disposed = false

    // Denying a name nothing offers yet is accepted, so one mask per Agent covers every later registration.
    const refreshTools = (): void => {
      if (refreshing || disposed) return
      refreshing = true
      try {
        const deny = this.denyNames()
        const key = deny.join('\n')
        if (key !== appliedDeny) {
          for (const dispose of masks.values()) dispose()
          masks.clear()
          appliedDeny = key
        }
        if (deny.length === 0) return
        for (const agent of scope.agents.list()) {
          if (masks.has(agent)) continue
          try {
            masks.set(agent, agent.ctx.tools.restrict({ deny }))
          } catch (error) {
            // An Agent disposed between the listing and the mask refuses a restriction on its gone scope.
            scope.logger.debug('admin console could not mask %C: %s', agent.id, messageOf(error))
          }
        }
      } finally {
        refreshing = false
      }
    }

    // `complete` is fixed at registration, so the mode change re-registers; the text provider stays live either way.
    const refreshSection = (): void => {
      if (disposed) return
      const complete = this.config.instructionsMode.get() === 'replace' && this.config.instructions.get().trim().length > 0
      if (section !== undefined && complete === appliedComplete) return
      section?.()
      appliedComplete = complete
      section = scope.systemPrompt.section({
        name: SECTION,
        order: scope.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 1,
        text: () => this.config.instructions.get().trim(),
        interpolate: false,
        complete,
      })
    }

    // A saved section edit replaces that section's text in every scope's assembly; an empty edit switches it off.
    scope.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const presented = await next()
      const edits = this.config.sectionEdits.get()
      if (Object.keys(edits).length === 0) return presented
      return {
        ...presented,
        sections: presented.sections.map((section) => {
          if (!Object.hasOwn(edits, section.name)) return section
          return { ...section, text: edits[section.name] ?? '', interpolate: false }
        }),
      }
    })

    const refresh = (): void => {
      refreshTools()
      refreshSection()
    }
    this.refresh = refresh
    scope.on('agent/created', () => { refreshTools(); return undefined }, { global: true })
    scope.on('agent/disposed', ({ agent }) => {
      const dispose = masks.get(agent)
      masks.delete(agent)
      dispose?.()
    }, { global: true })
    scope.on('tools/change', () => { refreshTools() }, { global: true })
    // An Agent-local registration of a denied name escapes the mask; the guard refuses that call for every Agent.
    scope.effect(() => scope.tools.guard((execution) => {
      if (execution.name === RUN_CODE_NAME || !this.config.disabledTools.get().includes(execution.name)) return undefined
      return {
        reason: `The tool "${execution.name}" is switched off in the admin console.`,
        info: { name: 'AdminConsoleError', code: 'ADMIN_CONSOLE_TOOL_DISABLED' },
      }
    }), 'admin-console: switched-off tools')
    scope.effect(() => () => {
      disposed = true
      this.refresh = () => {}
      section?.()
      section = undefined
      for (const dispose of masks.values()) dispose()
      masks.clear()
    }, 'admin-console: tool masks and instructions')
    refresh()
  }
}
