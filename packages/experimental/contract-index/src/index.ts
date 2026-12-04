/**
 * Contract index over project-catalog checkouts:
 * openapi-client, spring-rest, dubbo-annotation, and `dsh-contracts.yaml` overrides.
 *
 * @module @deepseek-ai/dsh-contract-index
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-project-catalog/src/index.ts'
import type { RawProjectSpec, ResolvedProject } from '@deepseek-ai/dsh-project-catalog'
import { ContractIndexError } from './errors.ts'
import type { ContractEntry, ContractOverride, ProjectContractIndex } from './types.ts'

export type { ContractIndexErrorCode } from './errors.ts'
export { ContractIndexError }
export type { ContractEntry, ContractOverride, ProjectContractIndex }

declare module '@deepseek-ai/cordis' {
  interface Context {
    contractIndex: ContractIndexService
  }
}

/** Cordis plugin name. */
export const name = 'contract-index'
/** Required services. */
export const inject = ['projectCatalog']

/** Configuration of scan limits and override file name. */
export interface Config {
  /** Override filename looked up under each project root. */
  overrideFile?: string
  /** Maximum scanned files per project. */
  maxFiles?: number
  /** Maximum scanned bytes per file. */
  maxFileBytes?: number
}

interface ResolvedConfig {
  overrideFile: string
  maxFiles: number
  maxFileBytes: number
}

/** Loader schema with defaults and generated configuration docs. */
export const Config: z<Config> = z.object({
  overrideFile: z.string().min(1).default('dsh-contracts.yaml'),
  maxFiles: z.number().step(1).min(1).default(5_000),
  maxFileBytes: z.number().step(1).min(1).default(1_048_576),
})

/** Indexes project contracts from configured scanners and optional overrides. */
export class ContractIndexService extends Service {
  static inject = ['projectCatalog']
  static Config = Config

  private readonly config: ResolvedConfig
  private readonly cache = new Map<string, ProjectContractIndex>()

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'contractIndex')
    this.config = {
      overrideFile: config.overrideFile ?? 'dsh-contracts.yaml',
      maxFiles: config.maxFiles ?? 5_000,
      maxFileBytes: config.maxFileBytes ?? 1_048_576,
    }
  }

  /**
   * Build one project's contract index and cache it.
   * @param projectId - declared project id.
   * @returns indexed contracts and warnings.
   */
  indexProject(projectId: string): ProjectContractIndex {
    let project: ResolvedProject
    try {
      project = this.ctx.projectCatalog.get(projectId)
    } catch (error) {
      throw new ContractIndexError(
        `contract-index project "${projectId}" is not declared`,
        'CONTRACT_INDEX_PROJECT_NOT_FOUND',
        { cause: error as Error },
      )
    }
    const contracts = contractsOf(project)
    if (contracts === undefined) {
      throw new ContractIndexError(
        `project "${project.id}" has no contracts scanner configuration`,
        'CONTRACT_INDEX_INVALID',
      )
    }
    const scanner = contracts.kind
    const files = scanFiles(project.localPath, contracts.paths, this.config.maxFiles)
    const warnings: string[] = []
    let entries: ContractEntry[]
    if (scanner === 'openapi-client') entries = scanOpenApiClient(project, files, this.config.maxFileBytes, warnings)
    else if (scanner === 'spring-rest') entries = scanSpringRest(project, files, this.config.maxFileBytes, warnings)
    else if (scanner === 'dubbo-annotation') entries = scanDubbo(project, files, this.config.maxFileBytes, warnings)
    else {
      throw new ContractIndexError(
        `project "${project.id}" declares unsupported contracts.kind "${scanner}"`,
        'CONTRACT_INDEX_UNSUPPORTED_SCANNER',
      )
    }
    const merged = applyOverrides(project, scanner, entries, this.config.overrideFile, warnings)
    const index: ProjectContractIndex = {
      projectId: project.id,
      scanner,
      generatedAt: new Date().toISOString(),
      contracts: merged,
      warnings,
    }
    this.cache.set(project.id, index)
    return index
  }

  /**
   * Build and return indexes for all declared projects that configured contracts scanners.
   * @returns all project indexes.
   */
  indexAll(): ProjectContractIndex[] {
    return this.ctx.projectCatalog.list()
      .map(summary => summary.id)
      .filter(id => contractsOf(this.ctx.projectCatalog.get(id)) !== undefined)
      .map(id => this.indexProject(id))
  }

  /**
   * Read one cached project index.
   * @param projectId - project id.
   * @returns cached index if available.
   */
  get(projectId: string): ProjectContractIndex | undefined {
    return this.cache.get(projectId)
  }

  /**
   * Search indexed contracts by project, kind, operation, path, service, and file.
   * @param query - case-insensitive keyword.
   * @returns matching entries from cached indexes.
   */
  search(query: string): ContractEntry[] {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) return []
    return [...this.cache.values()]
      .flatMap(index => index.contracts)
      .filter(entry =>
        entry.projectId.toLowerCase().includes(needle)
        || entry.kind.includes(needle)
        || entry.operation.toLowerCase().includes(needle)
        || (entry.path?.toLowerCase().includes(needle) ?? false)
        || (entry.service?.toLowerCase().includes(needle) ?? false)
        || entry.file.toLowerCase().includes(needle),
      )
  }
}

function contractsOf(project: ResolvedProject): RawProjectSpec['contracts'] | undefined {
  return project.contracts
}

function scanFiles(root: string, patterns: readonly string[], maxFiles: number): string[] {
  const globs = patterns.map(pattern => ({ pattern, regex: globRegex(pattern) }))
  const files: string[] = []
  walk(root, root, candidate => {
    const relativePath = relative(root, candidate).replaceAll('\\', '/')
    if (!globs.some(glob => glob.regex.test(relativePath))) return
    files.push(candidate)
    if (files.length > maxFiles) {
      throw new ContractIndexError(
        `contract-index matched more than maxFiles (${maxFiles}) under ${root}`,
        'CONTRACT_INDEX_SCAN_FAILED',
      )
    }
  })
  return files
}

function walk(root: string, current: string, visit: (file: string) => void): void {
  const children = readdirSync(current, { withFileTypes: true })
  for (const child of children) {
    if (child.name === '.git' || child.name === 'node_modules') continue
    const full = join(current, child.name)
    if (child.isDirectory()) walk(root, full, visit)
    else if (child.isFile()) visit(full)
  }
}

function scanOpenApiClient(
  project: ResolvedProject,
  files: readonly string[],
  maxFileBytes: number,
  warnings: string[],
): ContractEntry[] {
  const entries: ContractEntry[] = []
  for (const file of files) {
    const text = readText(file, maxFileBytes, warnings)
    if (text === undefined) continue
    const rel = relative(project.localPath, file).replaceAll('\\', '/')
    const ext = extname(file).toLowerCase()
    if (ext === '.json') {
      try {
        const parsed = JSON.parse(text) as { paths?: Record<string, Record<string, unknown>> }
        for (const [path, methods] of Object.entries(parsed.paths ?? {})) {
          for (const method of Object.keys(methods ?? {})) {
            const upper = method.toUpperCase()
            if (!HTTP_METHODS.has(upper)) continue
            entries.push(httpEntry(project, 'openapi-client', upper, path, rel, lineOf(text, `"${path}"`), 'scan'))
          }
        }
      } catch {
        warnings.push(`openapi-client ignored non-JSON file ${rel}`)
      }
      continue
    }
    if (ext === '.yaml' || ext === '.yml') {
      entries.push(...scanYamlOpenApi(project, rel, text))
      continue
    }
    const regex = /\.([a-z]+)\(\s*['"`]([^'"`]+)['"`]/g
    for (const match of text.matchAll(regex)) {
      const method = match[1]?.toUpperCase()
      const path = match[2]
      if (method === undefined || path === undefined || !HTTP_METHODS.has(method)) continue
      entries.push(httpEntry(project, 'openapi-client', method, path, rel, lineByIndex(text, match.index ?? 0), 'scan'))
    }
  }
  return dedupeEntries(entries)
}

function scanYamlOpenApi(project: ResolvedProject, file: string, text: string): ContractEntry[] {
  const entries: ContractEntry[] = []
  const lines = text.split(/\r?\n/)
  let inPaths = false
  let currentPath: string | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const trimmed = line.trim()
    if (trimmed === 'paths:') {
      inPaths = true
      currentPath = undefined
      continue
    }
    if (!inPaths) continue
    const pathMatch = /^\s{2}(['"]?)(\/[^:'"]+)\1:\s*$/.exec(line)
    if (pathMatch?.[2] !== undefined) {
      currentPath = pathMatch[2]
      continue
    }
    const methodMatch = /^\s{4}(get|post|put|patch|delete|head|options):\s*$/.exec(line)
    if (methodMatch?.[1] !== undefined && currentPath !== undefined) {
      entries.push(httpEntry(project, 'openapi-client', methodMatch[1].toUpperCase(), currentPath, file, index + 1, 'scan'))
      continue
    }
    if (/^\S/.test(line)) {
      inPaths = false
      currentPath = undefined
    }
  }
  return entries
}

function scanSpringRest(
  project: ResolvedProject,
  files: readonly string[],
  maxFileBytes: number,
  warnings: string[],
): ContractEntry[] {
  const entries: ContractEntry[] = []
  for (const file of files) {
    if (!file.endsWith('.java')) continue
    const text = readText(file, maxFileBytes, warnings)
    if (text === undefined) continue
    if (!text.includes('@RestController')) continue
    const rel = relative(project.localPath, file).replaceAll('\\', '/')
    const lines = text.split(/\r?\n/)
    const classBase = firstClassBasePath(lines)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? ''
      const mapMatch = /^\s*@(?:(Get|Post|Put|Patch|Delete)Mapping)\(([^)]*)\)/.exec(line)
      if (mapMatch?.[1] !== undefined) {
        const method = mapMatch[1].toUpperCase()
        const path = normalizePath(classBase, firstQuoted(mapMatch[2] ?? '') ?? '/')
        entries.push(httpEntry(project, 'spring-rest', method, path, rel, index + 1, 'scan'))
        continue
      }
      const requestMatch = /^\s*@RequestMapping\(([^)]*)\)/.exec(line)
      if (requestMatch?.[1] !== undefined) {
        const method = requestMethod(requestMatch[1])
        const path = firstQuoted(requestMatch[1])
        if (method !== undefined && path !== undefined) {
          entries.push(httpEntry(project, 'spring-rest', method, normalizePath(classBase, path), rel, index + 1, 'scan'))
        }
      }
    }
  }
  return dedupeEntries(entries)
}

function scanDubbo(
  project: ResolvedProject,
  files: readonly string[],
  maxFileBytes: number,
  warnings: string[],
): ContractEntry[] {
  const entries: ContractEntry[] = []
  for (const file of files) {
    if (!file.endsWith('.java')) continue
    const text = readText(file, maxFileBytes, warnings)
    if (text === undefined) continue
    if (!/@(?:DubboService|Service)\b/.test(text)) continue
    const rel = relative(project.localPath, file).replaceAll('\\', '/')
    const lines = text.split(/\r?\n/)
    const annotation = lines.find(line => /@(?:DubboService|Service)\b/.test(line)) ?? ''
    const service = dubboInterface(annotation)
      ?? /class\s+\w+\s+implements\s+([A-Za-z0-9_$.]+)/.exec(text)?.[1]
      ?? /class\s+([A-Za-z0-9_]+)/.exec(text)?.[1]
      ?? 'UnknownService'
    const group = namedArg(annotation, 'group')
    const version = namedArg(annotation, 'version')
    for (let index = 0; index < lines.length; index += 1) {
      const method = /^\s*public\s+[A-Za-z0-9_<>\[\], ?]+\s+([A-Za-z0-9_]+)\s*\(/.exec(lines[index] ?? '')?.[1]
      if (method === undefined || method === 'class') continue
      const operation = `${service}#${method}`
      entries.push({
        id: `${project.id}|dubbo|${operation}|${rel}|${index + 1}`,
        projectId: project.id,
        scanner: 'dubbo-annotation',
        kind: 'dubbo',
        operation,
        file: rel,
        line: index + 1,
        origin: 'scan',
        service,
        serviceMethod: method,
        ...group === undefined ? {} : { group },
        ...version === undefined ? {} : { version },
      })
    }
  }
  return dedupeEntries(entries)
}

function applyOverrides(
  project: ResolvedProject,
  scanner: string,
  scanned: readonly ContractEntry[],
  overrideFile: string,
  warnings: string[],
): ContractEntry[] {
  const file = join(project.localPath, overrideFile)
  if (!existsSync(file)) return [...scanned]
  const text = readFileSync(file, 'utf8')
  const overrides = parseOverrides(text, warnings)
  const entries = [...scanned]
  for (const override of overrides) {
    const normalized = normalizeOverride(project, scanner, override, overrideFile)
    if (override.action === 'remove') {
      const index = entries.findIndex(entry => sameContract(entry, normalized))
      if (index >= 0) entries.splice(index, 1)
      continue
    }
    entries.push(normalized)
  }
  return dedupeEntries(entries)
}

function parseOverrides(text: string, warnings: string[]): ContractOverride[] {
  const parsed = parseJsonOverrides(text, warnings) ?? parseYamlOverrides(text, warnings)
  return parsed ?? []
}

function parseJsonOverrides(text: string, warnings: string[]): ContractOverride[] | undefined {
  try {
    const parsed = JSON.parse(text) as { add?: Array<Record<string, unknown>>; remove?: Array<Record<string, unknown>> }
    return [
      ...materializeOverrides(parsed.add, 'add'),
      ...materializeOverrides(parsed.remove, 'remove'),
    ]
  } catch {
    warnings.push('dsh-contracts.yaml is not JSON; falling back to YAML-like parser')
    return undefined
  }
}

function parseYamlOverrides(text: string, warnings: string[]): ContractOverride[] | undefined {
  const lines = text.split(/\r?\n/)
  const rows: ContractOverride[] = []
  let mode: 'add' | 'remove' | undefined
  let current: Record<string, string> | undefined
  const flush = (): void => {
    if (mode === undefined || current === undefined) return
    rows.push(toOverride(current, mode))
    current = undefined
  }
  for (const line of lines) {
    const key = /^\s*(add|remove)\s*:\s*$/.exec(line)?.[1]
    if (key === 'add' || key === 'remove') {
      flush()
      mode = key
      continue
    }
    if (mode === undefined) continue
    if (/^\s*-\s*$/.test(line)) {
      flush()
      current = {}
      continue
    }
    const inline = /^\s*-\s*([A-Za-z0-9_]+)\s*:\s*(.+)\s*$/.exec(line)
    if (inline?.[1] !== undefined && inline[2] !== undefined) {
      flush()
      current = { [inline[1]]: stripQuoted(inline[2]) }
      continue
    }
    const pair = /^\s{2,}([A-Za-z0-9_]+)\s*:\s*(.+)\s*$/.exec(line)
    if (pair?.[1] !== undefined && pair[2] !== undefined) {
      current ??= {}
      current[pair[1]] = stripQuoted(pair[2])
    }
  }
  flush()
  if (rows.length === 0) warnings.push('dsh-contracts.yaml parsed with no overrides')
  return rows
}

function materializeOverrides(items: Array<Record<string, unknown>> | undefined, action: 'add' | 'remove'): ContractOverride[] {
  return (items ?? []).map(item => toOverride(Object.fromEntries(
    Object.entries(item).map(([key, value]) => [key, String(value)]),
  ), action))
}

function toOverride(item: Record<string, string>, action: 'add' | 'remove'): ContractOverride {
  const kind = item.kind === 'dubbo' ? 'dubbo' : 'http'
  if (kind === 'dubbo') {
    return {
      action,
      contract: {
        kind,
        operation: item.operation ?? `${item.service ?? 'UnknownService'}#${item.serviceMethod ?? 'unknown'}`,
        file: item.file ?? 'dsh-contracts.yaml',
        line: Number(item.line ?? 1),
        service: item.service ?? 'UnknownService',
        serviceMethod: item.serviceMethod ?? 'unknown',
        ...item.group === undefined ? {} : { group: item.group },
        ...item.version === undefined ? {} : { version: item.version },
      },
    }
  }
  const method = (item.method ?? 'GET').toUpperCase()
  const path = item.path ?? '/'
  return {
    action,
    contract: {
      kind,
      operation: item.operation ?? `${method} ${path}`,
      file: item.file ?? 'dsh-contracts.yaml',
      line: Number(item.line ?? 1),
      method,
      path,
    },
  }
}

function normalizeOverride(
  project: ResolvedProject,
  scanner: string,
  override: ContractOverride,
  overrideFile: string,
): ContractEntry {
  return {
    id: `${project.id}|${override.contract.kind}|${override.contract.operation}|${overrideFile}|${override.contract.line}`,
    projectId: project.id,
    scanner,
    origin: 'override',
    ...override.contract,
  }
}

function httpEntry(
  project: ResolvedProject,
  scanner: string,
  method: string,
  path: string,
  file: string,
  line: number,
  origin: 'scan' | 'override',
): ContractEntry {
  return {
    id: `${project.id}|http|${method} ${path}|${file}|${line}`,
    projectId: project.id,
    scanner,
    kind: 'http',
    operation: `${method} ${path}`,
    file,
    line,
    origin,
    method,
    path,
  }
}

function dedupeEntries(entries: readonly ContractEntry[]): ContractEntry[] {
  const map = new Map<string, ContractEntry>()
  for (const entry of entries) map.set(entry.id, entry)
  return [...map.values()].sort((a, b) => a.operation.localeCompare(b.operation) || a.file.localeCompare(b.file) || a.line - b.line)
}

function normalizePath(base: string, child: string): string {
  const left = base.startsWith('/') ? base : `/${base}`
  const right = child.startsWith('/') ? child : `/${child}`
  return `${left}/${right}`.replaceAll('//', '/')
}

function firstClassBasePath(lines: readonly string[]): string {
  const classIndex = lines.findIndex(line => /\bclass\b/.test(line))
  if (classIndex < 0) return '/'
  for (let index = Math.max(0, classIndex - 20); index < classIndex; index += 1) {
    const matched = /^\s*@RequestMapping\(([^)]*)\)/.exec(lines[index] ?? '')
    if (matched?.[1] === undefined) continue
    const path = firstQuoted(matched[1])
    if (path !== undefined) return path
  }
  return '/'
}

function requestMethod(text: string): string | undefined {
  const enumMethod = /RequestMethod\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)/.exec(text)?.[1]
  if (enumMethod !== undefined) return enumMethod
  return undefined
}

function firstQuoted(text: string): string | undefined {
  return /["']([^"']+)["']/.exec(text)?.[1]
}

function namedArg(text: string, name: string): string | undefined {
  return new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`).exec(text)?.[1]
}

function dubboInterface(annotation: string): string | undefined {
  const named = /interfaceClass\s*=\s*([A-Za-z0-9_$.]+)/.exec(annotation)?.[1]
  if (named !== undefined) return named
  return /interfaceName\s*=\s*["']([^"']+)["']/.exec(annotation)?.[1]
}

function readText(file: string, maxFileBytes: number, warnings: string[]): string | undefined {
  const stat = statSync(file)
  if (stat.size > maxFileBytes) {
    warnings.push(`skipped large file ${file} (${stat.size} bytes > maxFileBytes ${maxFileBytes})`)
    return undefined
  }
  return readFileSync(file, 'utf8')
}

function lineByIndex(text: string, index: number): number {
  return text.slice(0, index).split(/\r?\n/).length
}

function lineOf(text: string, token: string): number {
  const index = text.indexOf(token)
  return index < 0 ? 1 : lineByIndex(text, index)
}

function sameContract(left: ContractEntry, right: ContractEntry): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'http') return left.method === right.method && left.path === right.path
  return left.service === right.service && left.serviceMethod === right.serviceMethod
}

function globRegex(glob: string): RegExp {
  let pattern = '^'
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]
    const next = glob[index + 1]
    const after = glob[index + 2]
    if (char === '*' && next === '*' && after === '/') {
      pattern += '(?:.*/)?'
      index += 2
      continue
    }
    if (char === '*' && next === '*') {
      pattern += '.*'
      index += 1
      continue
    }
    if (char === '*') {
      pattern += '[^/]*'
      continue
    }
    if (char === '?') {
      pattern += '[^/]'
      continue
    }
    pattern += /[\\^$+?.()|[\]{}]/.test(char ?? '') ? `\\${char}` : char
  }
  pattern += '$'
  return new RegExp(pattern)
}

function stripQuoted(value: string): string {
  const trimmed = value.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])

export default ContractIndexService

