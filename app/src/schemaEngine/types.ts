/**
 * @file Core TypeScript definitions for recipeNeo's schema-driven content & workflow engine.
 * Shared across server rendering, Zod validation, and browser client-validation.
 */

export type BackendType = 'markdown' | 'sqlite'

/** Declares where a schema field is persisted in Markdown or SQLite storage. */
export type StorageRole = 'title' | 'category' | 'frontmatter' | 'section' | 'attachment' | 'column'

/** Primitive or collection value type for a schema field. */
export type FieldDataType = 'string' | 'number' | 'boolean' | 'string[]' | 'file'

/** Registered Pug widget template key for rendering a schema field. */
export type WidgetType =
  | 'text'
  | 'number'
  | 'email'
  | 'url'
  | 'date'
  | 'textarea'
  | 'select'
  | 'checkbox'
  | 'radio'
  | 'hidden'
  | 'file'
  | 'tag-chips'
  | 'category-select'
  | 'markdown'
  | 'tiptap'
  | 'image-dropzone'
  | 'image-gallery'
  | 'scale-presets'

/**
 * State/role conditional map, e.g. `{ "Published": ["*"], "Draft": ["Publisher", "Super User"] }`.
 * `"*"` as a state key matches any state; `"*"` in the role array matches any role.
 */
export type StateRoleCondition = Record<string, string[]>

/**
 * Field-level validation rules compiled into Zod v4 schemas on both server and browser.
 */
export interface FieldValidation {
  required?: boolean
  minLength?: number
  maxLength?: number
  min?: number
  max?: number
  pattern?: string
  message?: string
}

/**
 * Declarative definition for a single field in a module's `schema.json`.
 */
export interface FieldDefinition {
  label: string
  type: FieldDataType
  widget: WidgetType
  storage: StorageRole
  frontmatterKey?: string
  sectionHeading?: string
  columnName?: string
  placeholder?: string
  helpText?: string
  rows?: number
  options?: string[]
  defaultValue?: unknown
  validation?: FieldValidation
  visibleIf?: StateRoleCondition
  readonlyIf?: StateRoleCondition
  requiredIf?: StateRoleCondition
  widgetConfig?: Record<string, unknown>
}

/**
 * Metadata section of a content-type `schema.json`.
 */
export interface ContentTypeMetadata {
  backend: BackendType
  workflowFile?: string
  tableName?: string
  defaultStatus?: string
  contentTypeId?: string
  label?: string
  pluralLabel?: string
  defaultView?: string
  allowedViews?: string[]
  editorTemplate?: string
}

/**
 * Complete declarative definition for a content-type module (`src/modules/<id>/schema.json`).
 */
export interface ContentTypeDefinition {
  $schema?: string
  id: string
  name: string
  description?: string
  metadata: ContentTypeMetadata
  fields: Record<string, FieldDefinition>
}

/**
 * Single workflow transition rule parsed from `workflow.md`.
 */
export interface WorkflowRule {
  id: string
  currentState: string
  action: string
  roles: string[]
  nextState: string
  buttonVariant: 'primary' | 'outline' | 'secondary' | 'danger'
  condition?: string
}

/**
 * Parsed representation of a module's `workflow.md`.
 */
export interface WorkflowDefinition {
  name: string
  initialState: string
  statusField: string
  states: string[]
  rules: WorkflowRule[]
}

/**
 * Runtime evaluation context for conditional visibility, readonly, required, and workflow rules.
 */
export interface EvaluationContext {
  currentState: string
  userRoles: string[]
  data?: Record<string, unknown>
}
