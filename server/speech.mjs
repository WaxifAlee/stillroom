import { execFile } from 'node:child_process'
import { join } from 'node:path'

const recognize = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$available = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
$recognizer = $available | Where-Object {$_.Culture.Name -eq 'en-US'} | Select-Object -First 1
if (!$recognizer) { throw 'English (US) Windows Speech Recognition is unavailable.' }
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizer)
$stream = [IO.MemoryStream]::new([Convert]::FromBase64String([Console]::In.ReadToEnd()))
try {
  $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $engine.SetInputToWaveStream($stream)
  $lines = while ($phrase = $engine.Recognize()) { $phrase.Text }
  [Console]::Write(($lines -join ' '))
} finally {
  $engine.Dispose()
  $stream.Dispose()
}
`

export function transcribeOnWindows(wave) {
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve, reject) => {
    const child = execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', recognize], {
      windowsHide: true, timeout: 35000, maxBuffer: 256 * 1024
    }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()))
    child.stdin.on('error', () => { /* execFile reports failure if the recognizer exits. */ })
    child.stdin.end(wave.toString('base64'))
  })
}
