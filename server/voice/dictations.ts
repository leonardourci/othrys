// The voice server drops a recording that was not renewed for this long.
const LEASE_MS = 60_000
// A finished recording still has to travel from the page before its transcription starts.
const UPLOAD_MS = 10_000
// Longer recordings can't be transcribed, so none holds a restart past this.
const RECORDING_LIMIT_MS = 10 * 60_000

export function trackDictations() {
  const recordings = new Map<string, {
    since: number
    until: number
  }>()
  let transcriptions = 0

  return {
    recording({ lease }: { lease: string }) {
      const at = Date.now()
      recordings.set(
        lease,
        {
          since: recordings.get(lease)?.since ?? at,
          until: at + LEASE_MS,
        },
      )
    },
    recorded({
      lease,
      discarded,
    }: {
      lease: string
      discarded: boolean
    }) {
      const recording = recordings.get(lease)

      if (discarded) {
        recordings.delete(lease)
      } else if (recording) {
        recording.until = Date.now() + UPLOAD_MS
      }
    },
    transcribing() {
      transcriptions++

      return () => {
        transcriptions--
      }
    },
    active() {
      const at = Date.now()

      for (const [
        lease,
        { until },
      ] of recordings) {
        if (until <= at) {
          recordings.delete(lease)
        }
      }

      return transcriptions > 0
        || [...recordings.values()].some(({ since }) => at - since < RECORDING_LIMIT_MS)
    },
  }
}
