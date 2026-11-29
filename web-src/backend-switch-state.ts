/**
 * Backend-switch state contract.
 *
 * One switch must be seamless: a backend keeps its own selection and never
 * inherits another backend's. These rules are pure and platform-neutral so
 * the desktop shell and the Android shell can be checked against the same
 * vectors in `testdata/backend-switch-contract.json`.
 */

export interface BackendSelection {
    activeCwd: string;
    activeWorkspace: string;
}

/** The store slice this contract owns. Both hosts persist it per profile. */
export const BACKEND_SWITCH_FIELDS = ['activeCwd', 'activeWorkspace'] as const;

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

/** The one selection rule both capture and restore use. */
function selectionFrom(cwd: unknown, workspace: unknown): BackendSelection {
    const activeWorkspace = text(workspace);
    const activeCwd = text(cwd);
    return {
        activeWorkspace,
        // A workspace selection can supply the cwd when none was recorded;
        // a worktree cwd is preserved as its own field.
        activeCwd: activeCwd || activeWorkspace,
    };
}

/** Captures the selection belonging to the backend being left. */
export function captureBackendSelection(state: {
    activeCwd?: unknown;
    activeWorkspace?: unknown;
}): BackendSelection {
    return selectionFrom(state?.activeCwd, state?.activeWorkspace);
}

/**
 * Restores the selection for the backend being entered. The current
 * selection is deliberately not an input: inheriting it would leak the
 * previous backend's workspace whenever the target has no cached value.
 * The target keeps its own captured values, or starts empty until its
 * config arrives.
 */
export function restoreBackendSelection(
    store:
        | {
              activeCwd?: unknown;
              activeWorkspace?: unknown;
          }
        | null
        | undefined,
): BackendSelection {
    return selectionFrom(store?.activeCwd, store?.activeWorkspace);
}
