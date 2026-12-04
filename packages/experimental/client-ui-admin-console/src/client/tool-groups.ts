/** Display grouping and one-line note keys for the tool list on the prompt and tools page. */
import { zh } from './locales.ts'
import type { AdminConsoleLocaleKey } from './locales.ts'

/** The groups the page renders, in display order. */
export const TOOL_GROUPS = ['files', 'shell', 'projects', 'web', 'plan', 'collab', 'extensions', 'jobs', 'other'] as const

/** One display group of the tool list. */
export type ToolGroup = typeof TOOL_GROUPS[number]

/** The heading key of each group. */
export const GROUP_TITLE: Record<ToolGroup, AdminConsoleLocaleKey> = {
  files: 'group.files',
  shell: 'group.shell',
  projects: 'group.projects',
  web: 'group.web',
  plan: 'group.plan',
  collab: 'group.collab',
  extensions: 'group.extensions',
  jobs: 'group.jobs',
  other: 'group.other',
}

/** The group each registered tool belongs to; a name this table does not carry groups as `other`. */
const TOOL_GROUP: Record<string, ToolGroup> = {
  read: 'files',
  write: 'files',
  edit: 'files',
  apply_patch: 'files',
  glob: 'files',
  grep: 'files',
  read_image: 'files',
  pwsh: 'shell',
  bash: 'shell',
  terminal: 'shell',
  web_fetch: 'web',
  web_search: 'web',
  gitlab_project_list: 'projects',
  project_list: 'projects',
  project_search: 'projects',
  project_resolve: 'projects',
  project_checkout: 'projects',
  project_info: 'projects',
  todo_write: 'plan',
  create_goal: 'plan',
  update_goal: 'plan',
  get_goal: 'plan',
  schedule_create: 'plan',
  schedule_edit: 'plan',
  schedule_list: 'plan',
  schedule_view: 'plan',
  subagent: 'collab',
  subagent_fork: 'collab',
  list_agents: 'collab',
  list_subagent_models: 'collab',
  send_message: 'collab',
  wait_agent: 'collab',
  team_task_create: 'collab',
  team_task_get: 'collab',
  team_task_list: 'collab',
  team_task_update: 'collab',
  plugin_manager: 'extensions',
  cordis_inspect: 'extensions',
  skill: 'extensions',
  workflow: 'extensions',
  present: 'extensions',
  ask_user_question: 'extensions',
  job_list: 'jobs',
  job_output: 'jobs',
  job_kill: 'jobs',
}

/**
 * The group a tool name belongs to.
 * @param name - the registered tool name.
 * @returns the matching group, or `other` for a tool this page does not classify.
 */
export function groupOf(name: string): ToolGroup {
  return TOOL_GROUP[name] ?? 'other'
}

/**
 * The dictionary key of a tool's one-line note. The dictionary owns the copy, so a tool it does not
 * name (an MCP or newly added tool) shows its model-facing description alone.
 * @param name - the registered tool name.
 * @returns the note key, or undefined when the dictionary has no note for this tool.
 */
export function noteKeyOf(name: string): AdminConsoleLocaleKey | undefined {
  const key = `tool.note.${name}`
  return Object.hasOwn(zh, key) ? key as AdminConsoleLocaleKey : undefined
}
