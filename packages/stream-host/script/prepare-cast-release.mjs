import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { castReleaseConfiguration, extractCastReleaseBundle, fetchCastReleaseBundle } from './cast-release-bundle.mjs';
import { mediaEngineExecutableName } from './media-engine-platform.mjs';

const hostDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDirectory = path.resolve(hostDirectory, '../../apps/cast');

/** Linux bundles may depend on the base C/C++ runtime, not runner-installed libraries. */
export function assertPortableLinuxDependencies(output) {
  const needed = [...output.matchAll(/\(NEEDED\)[^\n]*\[([^\]]+)\]/g)].map((match) => match[1]);
  const allowed = /^(lib(?:c|m|dl|rt|pthread|gcc_s|stdc\+\+)\.so(?:\.\d+)*|ld-linux[^/]*\.so(?:\.\d+)*)$/;
  const external = needed.filter((name) => !allowed.test(name));
  if (external.length) throw new Error(`The Linux media engine links non-system libraries: ${external.join(', ')}.`);
}

async function requireFile(filename) {
  let info;
  try { info = await stat(filename); } catch { /* Report the required bundle path below. */ }
  if (!info?.isFile() || !info.size) throw new Error(`The Cast release bundle is missing a nonempty ${filename}.`);
}

function runPreparation(script, environment) {
  const result = spawnSync(process.execPath, [path.join(hostDirectory, 'script', script)], {
    cwd: appDirectory, env: environment, stdio: 'inherit', windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${script} failed.`);
}

async function prepareCastRelease() {
  const platform = process.platform;
  const arch = process.arch;
  const config = castReleaseConfiguration(process.env, platform, arch);
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'cast-release-'));
  try {
    const archive = path.join(scratch, 'bundle.zip');
    const bundle = path.join(scratch, 'bundle');
    await fetchCastReleaseBundle(config, archive);
    await extractCastReleaseBundle(archive, bundle);
    const manifestPath = path.join(bundle, 'bundle.json');
    await requireFile(manifestPath);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.format !== 1 || manifest.platform !== platform || manifest.arch !== arch) {
      throw new Error(`The Cast release bundle must declare format 1 and match ${platform}-${arch}.`);
    }
    const engine = path.join(bundle, 'ffmpeg', 'bin', mediaEngineExecutableName(platform));
    const notices = path.join(bundle, 'ffmpeg', 'third-party');
    await requireFile(engine);
    for (const name of ['NOTICE.md', 'COPYING.LGPL', 'corresponding-source.tar.gz', 'build-materials.tar.gz']) {
      await requireFile(path.join(notices, name));
    }
    if (platform !== 'win32') await chmod(engine, 0o755);
    if (platform === 'linux') {
      const output = execFileSync('readelf', ['-d', engine], { encoding: 'utf8' });
      assertPortableLinuxDependencies(output);
    } else if (platform === 'darwin') {
      execFileSync('lipo', [engine, '-verify_arch', arch === 'arm64' ? 'arm64' : 'x86_64'], { stdio: 'pipe' });
    }
    const sdk = path.join(bundle, 'zoom-sdk', 'SDK');
    if (platform !== 'linux') await requireFile(path.join(bundle, 'zoom-sdk', 'OSS-LICENSE.pdf'));
    const environment = { ...process.env, LUMASTREAM_MEDIA_ENGINE: engine, ZOOM_MEETING_SDK_ROOT: sdk };
    // The asset token is only needed for the download.
    delete environment.CAST_RELEASE_BUNDLE_TOKEN;
    runPreparation('prepare-media-engine.mjs', environment);
    runPreparation('prepare-application-audio.mjs', environment);
    if (platform !== 'linux') runPreparation('prepare-zoom-native.mjs', environment);

    const destination = path.join(hostDirectory, 'vendor', 'ffmpeg', 'third-party');
    await rm(destination, { recursive: true, force: true });
    await cp(notices, destination, { recursive: true, verbatimSymlinks: true });
    console.log(`Prepared Cast release resources for ${platform}-${arch}.`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  prepareCastRelease().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
