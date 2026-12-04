/** The tool and instruction views the admin console reads across its `adminConsole` Remote, and its Remote failures. */

/** One tool the model may call, with whether the admin console switches it off. */
export interface ConsoleToolView {
  /** The tool's registry name, which a switch names. */
  readonly name: string
  /** The tool's model-facing description. */
  readonly description: string
  /** Whether every Agent's tool list omits this tool and refuses its calls. */
  readonly disabled: boolean
}

/** How the saved instructions join the assembled system prompt. */
export type InstructionsMode = 'append' | 'replace'

/**
 * The console's effect on one assembled section: unchanged, replaced with saved text, or switched off. A closed
 * section keeps its place in the list so the page can restore it.
 */
export type SectionEditState = 'none' | 'edited' | 'closed'

/** One assembled system-prompt section, as the console lists it. */
export interface ConsoleSectionView {
  /** Section name; a repeated name belongs to the nearest scope's latest registration. */
  readonly name: string
  /** Canonical placement, ascending. */
  readonly order: number
  /** The resolved section text, before interpolation. */
  readonly text: string
  /** Whether this section stands as the complete system prompt by itself. */
  readonly complete: boolean
  /** Whether the console replaces this section's text, and whether the replacement switches it off. */
  readonly edit: SectionEditState
  /** Whether the console may change this section; its own instruction section and another owner's complete prompt are read-only. */
  readonly editable: boolean
}

/** The tools and the assembled system prompt as the admin console shows them. */
export interface ConsoleState {
  /** Whether this composition offers a tool registry and a system prompt to read. */
  readonly available: boolean
  /** Whether this plugin has a profile entry whose settings can store a change. */
  readonly persisted: boolean
  /** The instruction text saved in the profile entry. */
  readonly instructions: string
  /** How the saved instructions join the assembled system prompt. */
  readonly mode: InstructionsMode
  /** The assembled sections that carry text, in prompt order; the console's own section included. */
  readonly sections: readonly ConsoleSectionView[]
  /** Every tool the registry offers, name-sorted. */
  readonly tools: readonly ConsoleToolView[]
  /** Why the tool list is absent, when reading it failed. */
  readonly toolsError?: string | undefined
  /** Why the sections are absent, when assembling the prompt failed. */
  readonly promptError?: string | undefined
  /**
   * Name of another plugin's complete section while it is active. A replacement cannot be saved while one exists, and
   * two complete sections make every assembly fail.
   */
  readonly conflict?: string | undefined
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * The Host refused a console change, which stopped there; the message names the refusal. `action` names the
     * surface: a tool switch, a saved instruction text, or one system-prompt section.
     */
    'adminConsole/refused': { readonly action: 'tool' | 'instructions' | 'section' }
  }
}
