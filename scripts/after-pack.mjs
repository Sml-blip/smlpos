import { join, dirname } from 'path'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { fileURLToPath } from 'url'
import * as PELibrary from 'pe-library'
import * as ResEdit from 'resedit'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Force SMLPOS icon into the Windows exe when signAndEditExecutable is disabled. */
export default async function afterPack(context) {
  if (process.env.SMLPOS_TEST_BUILD === '1' || process.env.SMLPOS_TEAM_LOCKED === '1') {
    const updateYml = join(context.appOutDir, 'resources', 'app-update.yml')
    if (existsSync(updateYml)) rmSync(updateYml, { force: true })
    console.log('[after-pack] Removed resources/app-update.yml (test build)')
  }
  if (context.electronPlatformName !== 'win32') return

  const unpackedRoot = join(context.appOutDir, 'resources', 'app.asar.unpacked')
  // Builder can omit transitive WASM packages when the dependency tree is hoisted.
  const core = join(unpackedRoot, 'node_modules', 'tesseract.js-core')
  if (!existsSync(join(core, 'tesseract-core.wasm.js'))) {
    const { cpSync } = await import('node:fs')
    cpSync(join(root, 'node_modules', 'tesseract.js-core'), core, { recursive: true, force: false })
  }
  const requiredOcrFiles = [
    join(unpackedRoot, 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js'),
    join(unpackedRoot, 'node_modules', 'tesseract.js-core', 'tesseract-core.wasm.js'),
    join(unpackedRoot, 'node_modules', 'regenerator-runtime', 'runtime.js'),
    join(unpackedRoot, 'node_modules', 'wasm-feature-detect', 'dist', 'cjs', 'index.cjs'),
    join(
      unpackedRoot,
      'node_modules',
      '@tesseract.js-data',
      'fra',
      '4.0.0_best_int',
      'fra.traineddata.gz'
    ),
  ]
  const missingOcrFiles = requiredOcrFiles.filter((path) => !existsSync(path))
  if (missingOcrFiles.length > 0) {
    throw new Error(
      `Incomplete OCR package. Missing unpacked runtime files:\n${missingOcrFiles.join('\n')}`
    )
  }

  const iconPath = join(root, 'resources', 'icon.ico')
  if (!existsSync(iconPath)) {
    throw new Error(`Missing Windows icon: ${iconPath}`)
  }

  const exeName = `${context.packager.appInfo.productFilename}.exe`
  const exePath = join(context.appOutDir, exeName)
  if (!existsSync(exePath)) {
    throw new Error(`Missing packaged executable: ${exePath}`)
  }

  const version = context.packager.appInfo.version
  const productName = context.packager.appInfo.productName
  const companyName = context.packager.appInfo.companyName ?? 'SMLPOS'
  const copyright = context.packager.appInfo.copyright ?? 'Copyright © 2026 SMLPOS'

  const data = readFileSync(exePath)
  const exe = PELibrary.NtExecutable.from(data, { ignoreCert: true })
  const res = PELibrary.NtExecutableResource.from(exe)
  const iconFile = ResEdit.Data.IconFile.from(readFileSync(iconPath))
  const iconItems = iconFile.icons.map((item) => item.data)

  const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)
  if (iconGroups.length === 0) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconItems)
  } else {
    for (const group of iconGroups) {
      ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
        res.entries,
        group.id,
        group.lang,
        iconItems
      )
    }
  }

  const versionParts = version.split('.').map((part) => parseInt(part, 10) || 0)
  while (versionParts.length < 4) versionParts.push(0)

  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries)
  if (viList.length > 0) {
    const vi = viList[0]
    vi.setFileVersion(...versionParts, 1033)
    vi.setProductVersion(...versionParts, 1033)
    vi.setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        FileDescription: productName,
        ProductName: productName,
        CompanyName: companyName,
        LegalCopyright: copyright,
      }
    )
    vi.outputToResourceEntries(res.entries)
  }

  res.outputResource(exe)
  writeFileSync(exePath, Buffer.from(exe.generate()))

  console.log(`[after-pack] Embedded SMLPOS icon in ${exePath} (${iconGroups.length || 1} icon group(s))`)
}
