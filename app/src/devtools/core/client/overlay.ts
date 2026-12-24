/**
 * @file Unified Overlay Entrypoint (`overlay.ts`) combining `InspectorShell`,
 * `DevInspectorTab`, and `A11yInspectorTab` into one lazy-loaded chunk.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'
import { mountA11yInspectorTab } from './a11yInspectorTab'
import { mountDevInspectorTab } from './devInspectorTab'
import { createInspectorShell, type InspectorTabId } from './inspectorShell'

/** Options passed to `mountDevtoolsOverlay()`. */
export interface MountDevtoolsOverlayOptions {
  initialTab: InspectorTabId
  initialRuleFilter?: string | null
  onDisable: () => void
}

/** Controller returned by `mountDevtoolsOverlay()`. */
export interface DevtoolsOverlayController {
  setActiveTab: (tab: InspectorTabId) => void
  destroy: () => void
}

/**
 * Mounts the unified Dev & A11y Inspector floating dock overlay.
 *
 * @param config - Server-injected runtime config
 * @param options - Initial tab, optional rule filter, and disable callback
 * @returns Controller handle
 */
export function mountDevtoolsOverlay(
  config: DevtoolsClientRuntimeConfig,
  options: MountDevtoolsOverlayOptions,
): DevtoolsOverlayController {
  const shell = createInspectorShell(config, {
    initialTab: options.initialTab,
    onDisable: () => {
      devHandle.destroy()
      a11yHandle.destroy()
      options.onDisable()
    },
  })

  const devHandle = mountDevInspectorTab(shell, config)
  const a11yHandle = mountA11yInspectorTab(shell, config, options.initialRuleFilter ?? null)

  const syncTab = (tab: InspectorTabId): void => {
    if (tab === 'dev') {
      a11yHandle.deactivate()
      devHandle.activate()
    } else {
      devHandle.deactivate()
      a11yHandle.activate()
    }
  }

  shell.onTabChange(syncTab)
  syncTab(shell.getActiveTab())

  return {
    setActiveTab: (tab) => {
      shell.setActiveTab(tab)
    },
    destroy: () => {
      devHandle.destroy()
      a11yHandle.destroy()
      shell.destroy()
    },
  }
}
