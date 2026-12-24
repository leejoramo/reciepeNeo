/**
 * @file Thin browser entrypoint shim launching the portable Devtools & A11y lazy loader.
 */

import { initDevtoolsLoader } from '@/devtools/core/client/loader'

initDevtoolsLoader(() => import('./devtools-overlay.js'))
