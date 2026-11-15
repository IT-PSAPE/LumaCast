import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { dng } from '../tests/packages/photo-library/src/synthetic-dng.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imagingDir = path.join(repoRoot, 'packages/photo-imaging');
const modelDir = path.join(repoRoot, 'packages/photo-model');
const compiler = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
const rootRequire = createRequire(path.join(repoRoot, 'package.json'));
// esbuild is Vite's existing, lockfile-pinned bundler dependency.
const { build } = createRequire(rootRequire.resolve('vite'))('esbuild');
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check using npm run verify:portable');

const { values } = parseArgs({
  options: { 'pack-destination': { type: 'string' } },
});
const destination =
  values['pack-destination'] === undefined
    ? null
    : path.resolve(process.env.INIT_CWD ?? process.cwd(), values['pack-destination']);
const sourceImaging = JSON.parse(
  await readFile(path.join(imagingDir, 'package.json'), 'utf8'),
);
const sourceModel = JSON.parse(
  await readFile(path.join(modelDir, 'package.json'), 'utf8'),
);
const rootLock = JSON.parse(
  await readFile(path.join(repoRoot, 'package-lock.json'), 'utf8'),
);
const tempDir = await mkdtemp(path.join(os.tmpdir(), 'lumaflux-photo-portable-'));
const modelPackageDir = path.join(tempDir, 'model-package');
const imagingPackageDir = path.join(tempDir, 'imaging-package');
const modelTypesDir = path.join(tempDir, 'model-types');
const imagingTypesDir = path.join(tempDir, 'imaging-types');
const consumerDir = path.join(tempDir, 'consumer');
const tarballDir = path.join(tempDir, 'tarballs');
const fixtureDir = path.join(tempDir, 'fixtures');
const npmEnv = { ...process.env };

function copyDeclarations(from, to) {
  return readdir(from).then(async (files) => {
    await Promise.all(
      files
        .filter((name) => name.endsWith('.d.ts'))
        .map((name) => copyFile(path.join(from, name), path.join(to, name))),
    );
  });
}

async function emitDeclarations({
  name,
  entryPoint,
  rootDir,
  outDir,
  paths,
  resolveJsonModule = false,
}) {
  const configFile = path.join(tempDir, `${name}-types.json`);
  await writeFile(
    configFile,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ES2022',
          moduleResolution: 'Bundler',
          strict: true,
          declaration: true,
          emitDeclarationOnly: true,
          skipLibCheck: true,
          resolveJsonModule,
          rootDir,
          outDir,
          ...(paths ? { baseUrl: repoRoot, paths } : {}),
        },
        files: [entryPoint],
      },
      null,
      2,
    )}\n`,
  );
  execFileSync(
    process.execPath,
    [compiler, '--project', configFile],
    { cwd: repoRoot, stdio: 'inherit' },
  );
}

function portableManifest(source, { exports, files, dependencies, engines }) {
  return {
    name: source.name,
    version: source.version,
    description: source.description,
    license: source.license,
    private: true,
    type: 'module',
    main: './index.js',
    types: './index.d.ts',
    exports,
    files,
    dependencies,
    ...(engines ? { engines } : {}),
  };
}

async function packPackage(packageDir) {
  const output = execFileSync(
    process.execPath,
    [
      npmCli,
      'pack',
      '--offline',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      tarballDir,
      packageDir,
    ],
    { cwd: repoRoot, env: npmEnv, encoding: 'utf8' },
  );
  const [artifact] = JSON.parse(output);
  assert.ok(artifact?.filename, `Package at ${packageDir} should produce a tarball`);
  return artifact;
}

function resolveLockKey(parentKey, dependency) {
  let current = parentKey;
  while (current) {
    const candidate = `${current}/node_modules/${dependency}`;
    if (rootLock.packages[candidate]) return candidate;
    const marker = current.lastIndexOf('/node_modules/');
    if (marker >= 0) current = current.slice(0, marker);
    else if (current.startsWith('node_modules/')) current = '';
    else current = path.posix.dirname(current);
  }
  const rootCandidate = `node_modules/${dependency}`;
  if (rootLock.packages[rootCandidate]) return rootCandidate;
  throw new Error(`No root lock entry for ${dependency} from ${parentKey}`);
}

function createConsumerLock({
  packageManifests,
  packedPackages,
  consumerManifest,
}) {
  const packages = {};
  const localPackages = new Map();
  const queue = [];

  for (const [name, manifest] of packageManifests) {
    const artifact = packedPackages.get(name);
    assert.ok(artifact?.filename, `Missing packed artifact for ${name}`);
    const relativeTarball = `../tarballs/${artifact.filename}`;
    const key = `node_modules/${name}`;
    const dependencies = manifest.dependencies ?? {};
    packages[key] = {
      version: manifest.version,
      resolved: `file:${relativeTarball}`,
      integrity: artifact.integrity,
      license: manifest.license,
      dependencies,
      engines: manifest.engines,
    };
    localPackages.set(name, key);
    for (const dependency of Object.keys(dependencies)) {
      if (!packageManifests.has(dependency))
        queue.push({ name: dependency, parent: key });
    }
  }

  for (const name of Object.keys(consumerManifest.dependencies ?? {})) {
    if (!packageManifests.has(name)) queue.push({ name, parent: '' });
  }
  for (const name of Object.keys(consumerManifest.devDependencies ?? {}))
    queue.push({ name, parent: '' });

  const added = new Set();
  while (queue.length) {
    const { name, parent } = queue.shift();
    if (localPackages.has(name)) continue;
    const key = parent ? resolveLockKey(parent, name) : `node_modules/${name}`;
    if (added.has(key)) continue;
    const entry = rootLock.packages[key];
    assert.ok(entry, `Missing root lock entry ${key}`);
    added.add(key);
    packages[key] = entry;
    for (const dependency of Object.keys(entry.dependencies ?? {}))
      queue.push({ name: dependency, parent: key });
    for (const dependency of Object.keys(entry.optionalDependencies ?? {}))
      queue.push({ name: dependency, parent: key });
  }

  const rootDependencies = Object.fromEntries(
    Object.entries(consumerManifest.dependencies ?? {}).map(([name, spec]) => [
      name,
      spec,
    ]),
  );
  const rootDevDependencies = consumerManifest.devDependencies ?? {};
  return {
    name: consumerManifest.name,
    version: consumerManifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': {
        name: consumerManifest.name,
        version: consumerManifest.version,
        dependencies: rootDependencies,
        devDependencies: rootDevDependencies,
      },
      ...packages,
    },
  };
}

try {
  await Promise.all([
    mkdir(modelPackageDir, { recursive: true }),
    mkdir(imagingPackageDir, { recursive: true }),
    mkdir(consumerDir, { recursive: true }),
    mkdir(tarballDir, { recursive: true }),
    mkdir(fixtureDir, { recursive: true }),
  ]);

  const modelVersion = sourceModel.version;
  await Promise.all([
    emitDeclarations({
      name: 'model',
      entryPoint: path.join(modelDir, 'src/index.ts'),
      rootDir: path.join(modelDir, 'src'),
      outDir: modelTypesDir,
    }),
    emitDeclarations({
      name: 'imaging',
      entryPoint: path.join(imagingDir, 'src/index.ts'),
      rootDir: path.join(repoRoot, 'packages'),
      outDir: imagingTypesDir,
      resolveJsonModule: true,
      paths: {
        '@lumacast/photo-model': ['packages/photo-model/src/index.ts'],
      },
    }),
  ]);

  const bundlerOptions = {
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    logLevel: 'silent',
  };
  const [, imagingBuildResult] = await Promise.all([
    build({
      ...bundlerOptions,
      entryPoints: [path.join(modelDir, 'src/index.ts')],
      outfile: path.join(modelPackageDir, 'index.js'),
    }),
    build({
      ...bundlerOptions,
      entryPoints: {
        index: path.join(imagingDir, 'src/index.ts'),
        worker: path.join(imagingDir, 'src/worker.ts'),
      },
      outdir: imagingPackageDir,
      entryNames: '[name]',
      chunkNames: '[name]-[hash]',
      splitting: true,
      metafile: true,
    }),
  ]);
  await copyDeclarations(modelTypesDir, modelPackageDir);
  await copyDeclarations(
    path.join(imagingTypesDir, 'photo-imaging/src'),
    imagingPackageDir,
  );

  const imagingDependencies = {
    ...sourceImaging.dependencies,
    '@lumacast/photo-model': modelVersion,
  };
  const modelManifest = portableManifest(sourceModel, {
    exports: {
      '.': {
        types: './index.d.ts',
        import: './index.js',
        default: './index.js',
      },
    },
    files: ['*.js', '*.d.ts', 'LICENSE'],
    dependencies: sourceModel.dependencies,
  });
  const imagingManifest = portableManifest(sourceImaging, {
    exports: {
      '.': {
        types: './index.d.ts',
        import: './index.js',
        default: './index.js',
      },
      './raw-decoder.mjs': './raw-decoder.mjs',
    },
    files: [
      '*.js',
      '*.d.ts',
      'worker.js',
      'raw-decoder.mjs',
      'LICENSE',
      'README.md',
      'THIRD_PARTY_NOTICES.md',
      'src/lensfun/COPYING',
      'src/lensfun/README.md',
    ],
    dependencies: imagingDependencies,
    engines: { node: '>=22.18.0' },
  });
  await Promise.all([
    writeFile(
      path.join(modelPackageDir, 'package.json'),
      `${JSON.stringify(modelManifest, null, 2)}\n`,
    ),
    writeFile(
      path.join(imagingPackageDir, 'package.json'),
      `${JSON.stringify(imagingManifest, null, 2)}\n`,
    ),
    copyFile(path.join(modelDir, 'LICENSE'), path.join(modelPackageDir, 'LICENSE')),
    copyFile(
      path.join(imagingDir, 'LICENSE'),
      path.join(imagingPackageDir, 'LICENSE'),
    ),
    copyFile(
      path.join(imagingDir, 'README.md'),
      path.join(imagingPackageDir, 'README.md'),
    ),
    copyFile(
      path.join(imagingDir, 'THIRD_PARTY_NOTICES.md'),
      path.join(imagingPackageDir, 'THIRD_PARTY_NOTICES.md'),
    ),
    copyFile(
      path.join(imagingDir, 'src/raw-decoder.mjs'),
      path.join(imagingPackageDir, 'raw-decoder.mjs'),
    ),
    mkdir(path.join(imagingPackageDir, 'src/lensfun'), { recursive: true }),
  ]);
  await Promise.all(
    ['COPYING', 'README.md'].map((name) =>
      copyFile(
        path.join(imagingDir, 'src/lensfun', name),
        path.join(imagingPackageDir, 'src/lensfun', name),
      ),
    ),
  );

  const imageDeclarations = await Promise.all(
    (await readdir(imagingPackageDir))
      .filter((name) => name.endsWith('.d.ts'))
      .map((name) => readFile(path.join(imagingPackageDir, name), 'utf8')),
  );
  assert.ok(
    imageDeclarations.some((declaration) =>
      /from ['"]@lumacast\/photo-model['"]/.test(declaration),
    ),
    'imaging declarations should retain their companion model contract',
  );
  assert.ok(
    imageDeclarations.every(
      (declaration) =>
        !/(?:from\s+|import\s*\(|reference types=)["']@lumacast\/(?!photo-model["'])/.test(
          declaration,
        ),
    ),
    'imaging declarations must not leak workspace-only package edges',
  );

  const packageSpecs = [
    {
      source: sourceModel,
      directory: modelPackageDir,
      manifest: modelManifest,
    },
    {
      source: sourceImaging,
      directory: imagingPackageDir,
      manifest: imagingManifest,
    },
  ];
  const [modelArtifact, imagingArtifact] = await Promise.all(
    packageSpecs.map(({ directory }) => packPackage(directory)),
  );
  const packedPackages = new Map(
    packageSpecs.map(({ source }, index) => [source.name, [modelArtifact, imagingArtifact][index]]),
  );
  const packageManifests = new Map(
    packageSpecs.map(({ source, manifest }) => [source.name, manifest]),
  );
  const generatedChunks = (await readdir(imagingPackageDir)).filter(
    (name) =>
      name.endsWith('.js') && !['index.js', 'worker.js'].includes(name),
  );
  assert.ok(generatedChunks.length, 'imaging bundle should emit shared chunks');
  const imagingBundleBytes = Object.values(
    imagingBuildResult.metafile.outputs,
  ).reduce((total, output) => total + output.bytes, 0);
  const requiredImagingFiles = [
    'index.js',
    'index.d.ts',
    'worker.js',
    ...generatedChunks,
    'raw-decoder.mjs',
    'LICENSE',
    'README.md',
    'THIRD_PARTY_NOTICES.md',
    'src/lensfun/COPYING',
    'src/lensfun/README.md',
  ];
  const imagingFiles = new Set(imagingArtifact.files.map((file) => file.path));
  for (const required of requiredImagingFiles)
    assert.ok(imagingFiles.has(required), `imaging tarball is missing ${required}`);
  assert.ok(
    imagingArtifact.files.some((file) => file.path.endsWith('.d.ts')),
    'imaging tarball should contain declarations',
  );
  assert.ok(
    modelArtifact.files.some((file) => file.path.endsWith('.d.ts')),
    'model tarball should contain declarations',
  );

  const compilerVersion = rootLock.packages['node_modules/typescript'].version;
  const nodeTypesVersion = rootLock.packages['node_modules/@types/node'].version;
  const consumerManifest = {
    name: 'lumaflux-photo-imaging-portable-consumer',
    version: '1.0.0',
    private: true,
    type: 'module',
    dependencies: {
      '@lumacast/photo-imaging': `file:../tarballs/${imagingArtifact.filename}`,
      '@lumacast/photo-model': `file:../tarballs/${modelArtifact.filename}`,
      sharp: imagingDependencies.sharp,
    },
    devDependencies: {
      '@types/node': nodeTypesVersion,
      typescript: compilerVersion,
    },
  };
  const consumerLock = createConsumerLock({
    packageManifests,
    packedPackages,
    consumerManifest,
  });
  await writeFile(
    path.join(consumerDir, 'package.json'),
    `${JSON.stringify(consumerManifest, null, 2)}\n`,
  );
  await writeFile(
    path.join(consumerDir, 'package-lock.json'),
    `${JSON.stringify(consumerLock, null, 2)}\n`,
  );
  await Promise.all([
    copyFile(
      path.join(repoRoot, 'tool/fixtures/photo-imaging-portable/runtime.mjs'),
      path.join(consumerDir, 'runtime.mjs'),
    ),
    copyFile(
      path.join(repoRoot, 'tool/fixtures/photo-imaging-portable/types.mts'),
      path.join(consumerDir, 'types.mts'),
    ),
  ]);
  await writeFile(
    path.join(consumerDir, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          types: ['node'],
        },
        files: ['./types.mts'],
      },
      null,
      2,
    )}\n`,
  );
  const rawFile = path.join(fixtureDir, 'sensor.DNG');
  await writeFile(rawFile, dng());

  execFileSync(
    process.execPath,
    [npmCli, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: consumerDir, env: npmEnv, stdio: 'inherit' },
  );
  execFileSync(
    process.execPath,
    ['runtime.mjs', rawFile],
    { cwd: consumerDir, stdio: 'inherit' },
  );
  execFileSync(
    process.execPath,
    [
      path.join(consumerDir, 'node_modules/typescript/bin/tsc'),
      '--project',
      path.join(consumerDir, 'tsconfig.json'),
    ],
    { cwd: consumerDir, stdio: 'inherit' },
  );

  process.stdout.write(
    `Verified ${modelArtifact.filename} + ${imagingArtifact.filename}: offline consumer install, actual raster/RAW runtime, and strict NodeNext declarations (${imagingBundleBytes} imaging bundle bytes across shared entries/chunks).\n`,
  );
  if (destination !== null) {
    await mkdir(destination, { recursive: true });
    const savedTarballs = path.join(destination, 'tarballs');
    await mkdir(savedTarballs, { recursive: true });
    for (const artifact of [modelArtifact, imagingArtifact])
      await copyFile(
        path.join(tarballDir, artifact.filename),
        path.join(savedTarballs, artifact.filename),
        constants.COPYFILE_EXCL,
      );
    const savedConsumer = path.join(destination, 'consumer');
    const savedFixtures = path.join(destination, 'fixtures');
    await Promise.all([
      mkdir(savedConsumer, { recursive: true }),
      mkdir(savedFixtures, { recursive: true }),
    ]);
    for (const name of [
      'package.json',
      'package-lock.json',
      'runtime.mjs',
      'types.mts',
      'tsconfig.json',
    ])
      await copyFile(
        path.join(consumerDir, name),
        path.join(savedConsumer, name),
        constants.COPYFILE_EXCL,
      );
    await copyFile(
      rawFile,
      path.join(savedFixtures, 'sensor.DNG'),
      constants.COPYFILE_EXCL,
    );
    await writeFile(
      path.join(destination, 'portable-proof.json'),
      `${JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          architecture: process.arch,
          offlineInstall: 'passed using the repo-pinned lock and warm npm cache',
          runtime: 'passed: direct and pooled raster + synthetic DNG',
          typecheck: 'passed: strict NodeNext',
          imagingBundleBytes,
          imagingSharedChunks: generatedChunks,
          artifacts: [modelArtifact, imagingArtifact].map((artifact) => ({
            filename: artifact.filename,
            size: artifact.size,
            unpackedSize: artifact.unpackedSize,
            declarations: artifact.files
              .map((file) => file.path)
              .filter((name) => name.endsWith('.d.ts')),
            files: artifact.files.map((file) => file.path),
          })),
        },
        null,
        2,
      )}\n`,
      { flag: 'wx' },
    );
    await writeFile(
      path.join(destination, 'README.md'),
      '# Photo imaging portable proof\n\nInstall the saved consumer offline with npm ci --offline from the consumer directory. This proof uses the repository lockfile and a warm npm cache; it does not establish a cold-cache offline install. Run node runtime.mjs ../fixtures/sensor.DNG and ./node_modules/.bin/tsc --project tsconfig.json to repeat the runtime and declaration checks. The package archives are under tarballs/; their source versions are recorded in portable-proof.json.\n',
      { flag: 'wx' },
    );
    process.stdout.write(`Saved package and consumer proof to ${destination}\n`);
  }
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
