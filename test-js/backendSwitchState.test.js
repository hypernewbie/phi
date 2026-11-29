import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
    BACKEND_SWITCH_FIELDS,
    captureBackendSelection,
    restoreBackendSelection,
} from '../web/backend-switch-state.js';
import { BackendStore } from '../web/backend-store.js';

// The desktop shell and the Android shell are different runtimes, so the
// logic is duplicated where it must be native. The vectors that define
// "the same logic" live in one shared file; both test suites execute them.
const contract = JSON.parse(
    fs.readFileSync('testdata/backend-switch-contract.json', 'utf8'),
);

describe('backend-switch state contract', () => {
    it('owns exactly the fields both shells persist per backend', () => {
        expect([...BACKEND_SWITCH_FIELDS]).toEqual(contract.fields);
        const store = new BackendStore('fixture');
        for (const field of contract.fields) {
            expect(field in store).toBe(true);
        }
    });

    it.each(contract.restoreSelection.map((c) => [c.name, c]))(
        'restores: %s',
        (_name, testCase) => {
            expect(restoreBackendSelection(testCase.stored)).toEqual(
                testCase.want,
            );
        },
    );

    it.each(contract.captureSelection.map((c) => [c.name, c]))(
        'captures: %s',
        (_name, testCase) => {
            expect(captureBackendSelection(testCase.active)).toEqual(
                testCase.want,
            );
        },
    );

    it('never inherits another backend selection from live state', () => {
        const a = new BackendStore('a');
        const captured = captureBackendSelection({
            activeCwd: '/a/worktree',
            activeWorkspace: '/a',
        });
        a.activeCwd = captured.activeCwd;
        a.activeWorkspace = captured.activeWorkspace;

        const b = new BackendStore('b');
        // Restoring B must not read A's live values: B has none yet.
        expect(restoreBackendSelection(b)).toEqual({
            activeCwd: '',
            activeWorkspace: '',
        });
        expect(restoreBackendSelection(a)).toEqual({
            activeCwd: '/a/worktree',
            activeWorkspace: '/a',
        });
    });

    it('clears the selection when a backend store is evicted', () => {
        const store = new BackendStore('gone');
        store.activeCwd = '/repo/wt';
        store.activeWorkspace = '/repo';
        store.clear();
        expect(restoreBackendSelection(store)).toEqual({
            activeCwd: '',
            activeWorkspace: '',
        });
    });
});
