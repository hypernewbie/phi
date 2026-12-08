import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPhiBinary, computeSourceIdentity } from './_server.js';

/** Build the phi server binary once per Playwright run so every spec fixture
 *  verifies and copies an identical binary instead of recompiling Go 100+ times. */
export default async function globalSetup() {
    const cwd = process.cwd();
    const buildDir = mkdtempSync(join(tmpdir(), 'phi-e2e-bin-'));
    const binPath = join(
        buildDir,
        process.platform === 'win32' ? 'phi.exe' : 'phi',
    );
    try {
        const identity = await computeSourceIdentity(cwd);
        await buildPhiBinary(cwd, binPath);
        process.env.PHI_E2E_PREBUILT_BIN = binPath;
        process.env.PHI_E2E_PREBUILT_REVISION = identity.revision;
        process.env.PHI_E2E_PREBUILT_FINGERPRINT = identity.fingerprint;
    } catch (error) {
        rmSync(buildDir, { recursive: true, force: true });
        throw error;
    }

    return () => {
        delete process.env.PHI_E2E_PREBUILT_BIN;
        delete process.env.PHI_E2E_PREBUILT_REVISION;
        delete process.env.PHI_E2E_PREBUILT_FINGERPRINT;
        rmSync(buildDir, { recursive: true, force: true });
    };
}
