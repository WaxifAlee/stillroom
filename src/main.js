import { createApp } from 'vue'
import '@fontsource-variable/outfit'
import '@fontsource-variable/work-sans'
import '@fontsource/instrument-serif/400.css'
import '@fontsource/instrument-serif/400-italic.css'
import App from './App.vue'
import { installTelemetry, recordTelemetry } from './telemetry.js'
import './style.css'
import './dark.css'

installTelemetry()
createApp(App).mount('#app')
recordTelemetry('page_ready', 'ok')
