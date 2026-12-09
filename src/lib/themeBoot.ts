// Shared by the root layout (server) and lib/theme.ts (client).
export const THEME_STORAGE_KEY = "cobrai:theme";

/**
 * Runs before the page paints (see the root layout) so a dark-mode user
 * doesn't see a white flash. Only the signed-in app (/dashboard) goes dark.
 * Keep in step with resolveTheme in lib/theme.ts.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{if(location.pathname.indexOf("/dashboard")!==0)return;var p=localStorage.getItem("${THEME_STORAGE_KEY}");var d=p==="dark"||(p==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.documentElement.setAttribute("data-theme","dark");}catch(e){}})();`;
