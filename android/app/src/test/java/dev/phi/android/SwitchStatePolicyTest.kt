package dev.phi.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Runs the SAME vectors as the web suite in
 * `test-js/backendSwitchState.test.js`. The fixture is added to the unit-test
 * resources by build.gradle.kts, so drift between the two shells fails here.
 */
class SwitchStatePolicyTest {
    private fun contract(): JSONObject {
        val stream =
            javaClass.getResourceAsStream("/backend-switch-contract.json")
                ?: error("backend-switch-contract.json missing from test resources")
        return JSONObject(stream.bufferedReader().readText())
    }

    private fun storedValue(obj: JSONObject?, key: String): String? {
        if (obj == null) return null
        val value = obj.opt(key) ?: return null
        if (value == JSONObject.NULL) return null
        return value as? String
    }

    private fun want(obj: JSONObject): SwitchStatePolicy.Selection =
        SwitchStatePolicy.Selection(
            activeCwd = obj.getString("activeCwd"),
            activeWorkspace = obj.getString("activeWorkspace"),
        )

    @Test
    fun fieldsMatchTheSharedContract() {
        val fields = contract().getJSONArray("fields")
        val names = (0 until fields.length()).map { fields.getString(it) }
        assertEquals(SwitchStatePolicy.FIELDS, names)
    }

    @Test
    fun restoreSelectionMatchesEverySharedVector() {
        val cases = contract().getJSONArray("restoreSelection")
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val stored =
                if (case.isNull("stored")) null else case.getJSONObject("stored")
            val got =
                SwitchStatePolicy.restoreSelection(
                    storedValue(stored, "activeCwd"),
                    storedValue(stored, "activeWorkspace"),
                )
            assertEquals(case.getString("name"), want(case.getJSONObject("want")), got)
        }
    }

    @Test
    fun captureSelectionMatchesEverySharedVector() {
        val cases = contract().getJSONArray("captureSelection")
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val active = case.getJSONObject("active")
            val got =
                SwitchStatePolicy.captureSelection(
                    storedValue(active, "activeCwd"),
                    storedValue(active, "activeWorkspace"),
                )
            assertEquals(case.getString("name"), want(case.getJSONObject("want")), got)
        }
    }

    @Test
    fun loadCallbacksMatchEverySharedVector() {
        val cases = contract().getJSONArray("loadCallback")
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val activeOrigin =
                if (case.isNull("activeOrigin")) null else case.getString("activeOrigin")
            val got =
                SwitchStatePolicy.shouldApplyLoadCallback(
                    origin = case.getString("origin"),
                    activeOrigin = activeOrigin,
                    forMainFrame = case.getBoolean("forMainFrame"),
                )
            assertEquals(case.getString("name"), case.getBoolean("want"), got)
        }
    }

    @Test
    fun aLateCallbackFromTheServerSwitchedAwayNeverApplies() {
        assertFalse(
            SwitchStatePolicy.shouldApplyLoadCallback(
                "http://a:7070",
                "http://b:7070",
                true,
            ),
        )
        assertTrue(
            SwitchStatePolicy.shouldApplyLoadCallback(
                "http://b:7070",
                "http://b:7070",
                true,
            ),
        )
    }

    @Test
    fun restoringOneServerNeverInheritsAnother() {
        val a = SwitchStatePolicy.captureSelection("/a/worktree", "/a")
        val b = SwitchStatePolicy.restoreSelection(null, null)
        assertEquals("/a/worktree", a.activeCwd)
        assertEquals("/a", a.activeWorkspace)
        assertEquals("", b.activeCwd)
        assertEquals("", b.activeWorkspace)
    }

}
