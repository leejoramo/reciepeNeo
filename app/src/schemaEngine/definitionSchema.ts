/**
 * @file Zod v4 meta-schema validating `src/modules/<type>/schema.json` files
 * and powering `bun run gen:schema` JSON Schema IntelliSense generation.
 */

import { z } from 'zod'

const stateRoleConditionSchema = z.record(z.string(), z.array(z.string()))

const fieldValidationSchema = z.object({
  required: z.boolean().optional(),
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().optional(),
  message: z.string().optional(),
})

const fieldDefinitionSchema = z.object({
  label: z.string().min(1),
  type: z.enum(['string', 'number', 'boolean', 'string[]', 'file']),
  widget: z.enum([
    'text',
    'number',
    'email',
    'url',
    'date',
    'textarea',
    'select',
    'checkbox',
    'radio',
    'hidden',
    'file',
    'tag-chips',
    'category-select',
    'markdown',
    'tiptap',
    'image-dropzone',
    'image-gallery',
    'scale-presets',
  ]),
  storage: z.enum(['title', 'category', 'frontmatter', 'section', 'attachment', 'column']),
  frontmatterKey: z.string().optional(),
  sectionHeading: z.string().optional(),
  columnName: z.string().optional(),
  placeholder: z.string().optional(),
  helpText: z.string().optional(),
  rows: z.number().int().positive().optional(),
  options: z.array(z.string()).optional(),
  validation: fieldValidationSchema.optional(),
  visibleIf: stateRoleConditionSchema.optional(),
  readonlyIf: stateRoleConditionSchema.optional(),
  requiredIf: stateRoleConditionSchema.optional(),
  widgetConfig: z.record(z.string(), z.unknown()).optional(),
})

/**
 * Authoritative Zod v4 schema for content-type `schema.json` files.
 */
export const contentTypeDefinitionSchema = z.object({
  $schema: z.string().optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  metadata: z.object({
    backend: z.enum(['markdown', 'sqlite']),
    workflowFile: z.string().optional(),
    tableName: z.string().optional(),
    defaultStatus: z.string().optional(),
    contentTypeId: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    pluralLabel: z.string().min(1).optional(),
    defaultView: z.string().min(1).optional(),
    allowedViews: z.array(z.string().min(1)).optional(),
    editorTemplate: z.string().min(1).optional(),
  }),
  fields: z.record(z.string(), fieldDefinitionSchema),
})
