/**
 * @file Unified browser & server Zod v4 schema builder compiled from `schema.json`.
 * Runs with `jitless: true` so it executes cleanly under strict CSP (no `'unsafe-eval'`).
 */

import { z } from 'zod'
import { evaluateFieldAccess } from '@/schemaEngine/fieldAccess'
import type {
  ContentTypeDefinition,
  EvaluationContext,
  FieldDefinition,
} from '@/schemaEngine/types'

// Enforce CSP-safe jitless mode (zero `new Function` / `eval` calls)
if (typeof globalThis !== 'undefined') {
  const g = globalThis as Record<string, unknown>
  g.__zod_globalConfig = {
    ...(typeof g.__zod_globalConfig === 'object' && g.__zod_globalConfig ? g.__zod_globalConfig : {}),
    jitless: true,
  }
}
z.config({ jitless: true })

/**
 * Normalized validation result returned by `validateSubmission`.
 */
export interface SubmissionValidationResult {
  success: boolean
  data: Record<string, unknown>
  fieldErrors: Record<string, string>
  errors: string[]
}

/**
 * Builds a single-field Zod v4 schema respecting required, length, numeric bounds, and pattern rules.
 *
 * @param field - FieldDefinition from `schema.json`
 * @param required - Whether the field is required in the target workflow state
 * @returns Compiled ZodType
 */
export function buildFieldZodSchema(field: FieldDefinition, required: boolean): z.ZodType {
  const v = field.validation
  const label = field.label

  if (field.type === 'file') {
    return z.unknown().optional()
  }

  if (field.type === 'boolean') {
    return z.preprocess((val) => val === true || val === 'true' || val === 'on' || val === '1', z.boolean())
  }

  if (field.type === 'number') {
    return z.preprocess(
      (val) => {
        if (val === undefined || val === null || String(val).trim() === '') {
          return undefined
        }
        const n = Number(val)
        return Number.isNaN(n) ? val : n
      },
      (() => {
        let numSchema = z.number({ error: v?.message || `${label} must be a valid number` })
        if (v?.min !== undefined) {
          numSchema = numSchema.min(v.min, v.message || `${label} must be at least ${v.min}`)
        }
        if (v?.max !== undefined) {
          numSchema = numSchema.max(v.max, v.message || `${label} must be at most ${v.max}`)
        }
        return required
          ? numSchema.refine((val) => val !== undefined, { message: v?.message || `${label} is required` })
          : numSchema.optional()
      })(),
    )
  }

  if (field.type === 'string[]') {
    return z.preprocess(
      (val) => {
        if (Array.isArray(val)) {
          return val.map((item) => String(item).trim()).filter(Boolean)
        }
        if (typeof val === 'string') {
          return val
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        }
        return []
      },
      required
        ? z.array(z.string()).min(1, v?.message || `${label} is required`)
        : z.array(z.string()),
    )
  }

  // Standard string field
  let strSchema = z.string()
  if (required) {
    strSchema = strSchema.refine((val) => val.trim().length > 0, {
      message: v?.message || `${label} is required`,
    })
  }
  if (v?.minLength !== undefined) {
    strSchema = strSchema.refine((val) => val.trim().length === 0 || val.trim().length >= v.minLength!, {
      message: v.message || `${label} must be at least ${v.minLength} characters`,
    })
  }
  if (v?.maxLength !== undefined) {
    strSchema = strSchema.max(v.maxLength, v.message || `${label} must be at most ${v.maxLength} characters`)
  }
  if (v?.pattern) {
    const regex = new RegExp(v.pattern)
    strSchema = strSchema.refine((val) => val.trim().length === 0 || regex.test(val.trim()), {
      message: v.message || `${label} format is invalid`,
    })
  }

  return z.preprocess((val) => (val === undefined || val === null ? '' : String(val)), strSchema)
}

/**
 * Builds a complete `z.object(...)` schema for a content type in a given `{ currentState, userRoles }` context.
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param ctx - Target workflow state and user roles
 * @returns ZodObject schema
 */
export function buildZodSchemaForContext(
  definition: ContentTypeDefinition,
  ctx: EvaluationContext,
): z.ZodObject<Record<string, z.ZodType>> {
  const shape: Record<string, z.ZodType> = {}

  for (const [fieldName, field] of Object.entries(definition.fields)) {
    const access = evaluateFieldAccess(field, ctx)
    if (!access.visible || access.readonly) {
      shape[fieldName] = z.unknown().optional()
      continue
    }
    shape[fieldName] = buildFieldZodSchema(field, access.required)
  }

  return z.object(shape)
}

/**
 * Validates raw form or JSON input against `schema.json` for the target workflow state and user roles.
 *
 * @param definition - ContentTypeDefinition
 * @param rawData - Submitted key/value map
 * @param ctx - Target EvaluationContext
 * @returns SubmissionValidationResult with per-field errors
 */
export function validateSubmission(
  definition: ContentTypeDefinition,
  rawData: Record<string, unknown>,
  ctx: EvaluationContext,
): SubmissionValidationResult {
  const schema = buildZodSchemaForContext(definition, ctx)
  const result = schema.safeParse(rawData)

  if (result.success) {
    return {
      success: true,
      data: result.data,
      fieldErrors: {},
      errors: [],
    }
  }

  const fieldErrors: Record<string, string> = {}
  const errors: string[] = []
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? '_form')
    if (!fieldErrors[key]) {
      fieldErrors[key] = issue.message
    }
    errors.push(issue.message)
  }

  return {
    success: false,
    data: rawData,
    fieldErrors,
    errors,
  }
}
