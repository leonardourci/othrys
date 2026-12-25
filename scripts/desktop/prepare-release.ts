import { prepareRelease } from './release-manifests.ts'

const [
  directory,
  version,
  baseUrl,
] = process.argv.slice(2)

if (!directory || !version || !baseUrl) {
  throw new Error('Usage: prepare-release.ts <directory> <version> <release-download-url>')
}

const manifests = await prepareRelease({
  directory,
  version,
  baseUrl,
})
console.log(manifests.join('\n'))
