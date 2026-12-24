/**
 * @file Thin browser entrypoint shim for `/admin/accessibility` dashboard controls.
 */

import { initA11yDashboardClient } from '@/devtools/core/client/dashboardClient'

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initA11yDashboardClient)
} else {
  initA11yDashboardClient()
}
