// Packages the built app (out/) into "release/Paper Mentor <version>/".
// Run through `npm run package`, which builds first.
//
// Each version gets its own folder, so packaging a new version works even
// while an older one is running (Windows locks the files of a running app).
import { packager } from '@electron/packager'
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const { version } = readJson(join(root, 'package.json'))
const electronVersion = readJson(join(root, 'node_modules', 'electron', 'package.json')).version

const release = join(root, 'release')
const staging = join(release, '.staging')
const target = join(release, `Paper Mentor ${version}`)

const [built] = await packager({
  dir: root,
  out: staging,
  name: 'Paper Mentor',
  executableName: 'PaperMentor',
  platform: 'win32',
  arch: 'x64',
  electronVersion,
  overwrite: true,
  asar: true,
  // Everything the app needs at runtime is bundled into out/.
  prune: false,
  ignore: (path) => path !== '' && path !== '/package.json' && !path.startsWith('/out'),
  download: {
    mirrorOptions: { mirror: process.env.ELECTRON_MIRROR ?? 'https://npmmirror.com/mirrors/electron/' }
  },
  win32metadata: { ProductName: 'Paper Mentor', FileDescription: 'Paper Mentor' }
})

if (existsSync(target)) {
  try {
    rmSync(target, { recursive: true, force: true })
  } catch (error) {
    if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error
    console.error(
      `\nPaper Mentor ${version} is running from ${target}.\n` +
        `Close it and run this again, or raise "version" in package.json.\n` +
        `The new build was left in ${built}`
    )
    process.exit(1)
  }
}
renameSync(built, target)
rmSync(staging, { recursive: true, force: true })

console.log(`\nPackaged: ${join(target, 'PaperMentor.exe')}`)
