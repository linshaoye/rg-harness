/**
 * Durable managed-project records for `ctx.projectCatalog`: one `managed` table
 * in the `project_catalog` domain, keyed by managed project id.
 * @module @deepseek-ai/dsh-project-catalog/store
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { ManagedProject } from './types.ts'

/** Stored record shape; validation runs when a durable read loads the table. */
const managedProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().exactOptional(),
  repositoryUrl: z.string().min(1),
  localPath: z.string().min(1),
  defaultBranch: z.string().min(1),
  tokenRef: z.string().min(1),
}).strict()

/** Records saved from the Admin console survive process restarts through this domain. */
export const projectCatalogDomain = defineDomain({
  name: 'project_catalog',
  version: 1,
  tables: { managed: domainTable<string, ManagedProject>(managedProjectSchema) },
})
