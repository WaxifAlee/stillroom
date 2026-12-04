import worklet from './capture-worklet.js?url&no-inline'
import { encodeWave } from '../shared/wav.mjs'

export async function beginRecording() {
  const context = new AudioContext()
  let stream
  try {
    await context.resume()
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
    await context.audioWorklet.addModule(worklet)
    const source = context.createMediaStreamSource(stream)
    const recorder = new AudioWorkletNode(context, 'stillroom-recorder')
    source.connect(recorder).connect(context.destination)
    const chunks = []
    let flush
    recorder.port.onmessage = ({ data }) => {
      if (data) chunks.push(data)
      else flush?.()
    }
    function release() {
      stream.getTracks().forEach(track => track.stop())
      if (context.state !== 'closed') return context.close()
    }
    return {
      cancel: release,
      async finish() {
        await new Promise(resolve => {
          const deadline = setTimeout(resolve, 250)
          flush = () => { clearTimeout(deadline); resolve() }
          recorder.port.postMessage('finish')
        })
        await release()
        const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
        if (length < context.sampleRate / 4) throw new Error('Record a little more audio before stopping.')
        const clip = new AudioBuffer({ length, numberOfChannels: 1, sampleRate: context.sampleRate })
        let offset = 0
        for (const chunk of chunks) {
          clip.copyToChannel(chunk, 0, offset)
          offset += chunk.length
        }
        const frames = Math.min(45 * 16000, Math.floor(length * 16000 / context.sampleRate))
        const output = new OfflineAudioContext(1, frames, 16000)
        const player = output.createBufferSource()
        player.buffer = clip
        player.connect(output.destination)
        player.start()
        const result = await output.startRendering()
        return encodeWave(result.getChannelData(0))
      }
    }
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop())
    await context.close()
    throw error
  }
}
