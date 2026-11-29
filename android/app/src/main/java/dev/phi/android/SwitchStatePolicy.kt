package dev.phi.android

/**
 * The backend-switch state rules the Android shell shares with the desktop
 * shell. Values are per-server: a switch must never inherit the previous
 * server's workspace/cwd, and a late load callback from a server that is no
 * longer active must never paint its error over the active one.
 *
 * The executable vectors live in `testdata/backend-switch-contract.json`
 * and are run by both this module's unit test and the web test suite.
 */
object SwitchStatePolicy {
    val FIELDS = listOf("activeCwd", "activeWorkspace")

    data class Selection(val activeCwd: String, val activeWorkspace: String)

    private fun text(value: String?): String = value.orEmpty()

    /** One rule for capture and restore, matching backend-switch-state.ts. */
    private fun selection(cwd: String?, workspace: String?): Selection {
        val activeWorkspace = text(workspace)
        val activeCwd = text(cwd).ifEmpty { activeWorkspace }
        return Selection(activeCwd = activeCwd, activeWorkspace = activeWorkspace)
    }

    fun captureSelection(activeCwd: String?, activeWorkspace: String?): Selection =
        selection(activeCwd, activeWorkspace)

    fun restoreSelection(storedCwd: String?, storedWorkspace: String?): Selection =
        selection(storedCwd, storedWorkspace)

    /**
     * A load success/failure may only touch the active server's surface, and
     * only for a main-frame navigation. Background servers keep their own
     * health without clearing or replacing the active server's error view.
     */
    fun shouldApplyLoadCallback(
        origin: String,
        activeOrigin: String?,
        forMainFrame: Boolean,
    ): Boolean = forMainFrame && activeOrigin != null && origin == activeOrigin
}
