import { releaseManifests, versionDownloads } from './release-manifests.ts'

const [
  directory,
  version,
  baseUrl,
] = process.argv.slice(2)

if (!directory || !version || !baseUrl) {
  throw new Error('Usage: prepare-release.ts <directory> <version> <release-download-url>')
}

console.log((await releaseManifests({
  directory,
  version,
  baseUrl,
})).join('\n'))
await versionDownloads({
  directory,
  version,
})
