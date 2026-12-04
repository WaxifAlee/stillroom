<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ArrowDown, ArrowUp, Brain, Ellipsis, HardDrive, LoaderCircle, Menu, MessageSquare,
  Mic, PanelRight, Pencil, Plus, Search, Settings, Square, Trash2, X
} from '@lucide/vue'
import { readNdjson } from '../shared/ndjson.mjs'
import { api } from './api.js'
import { beginRecording } from './dictation.js'
import { recordTelemetry } from './telemetry.js'
import AccessGate from './AccessGate.vue'
import AccountSettings from './AccountSettings.vue'
import ChatMessage from './ChatMessage.vue'
import MemoryPanel from './MemoryPanel.vue'
import Welcome from './Welcome.vue'

const chats = ref([])
const memories = ref([])
const memoryEnabled = ref(true)
const memoryUpdating = ref(false)
const selected = ref(null)
const messages = ref([])
const query = ref('')
const draft = ref('')
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const announcement = ref('')
const health = ref({ connected: null, context: 262144 })
const menu = ref(null)
const dialog = ref(null)
const dialogAction = ref(null)
const dialogText = ref('')
const dialogError = ref('')
const dialogBusy = ref(false)
const sidebarOpen = ref(false)
const memoryOpen = ref(window.matchMedia('(min-width: 1100px)').matches)
const promptBox = ref(null)
const searchBox = ref(null)
const chatFeed = ref(null)
const pinned = ref(true)
const voice = ref('idle')
const phase = ref('loading')
const profile = ref(null)
const legacyAvailable = ref(false)
const authBusy = ref(false)
const authError = ref('')
const settingsDialog = ref(null)
const settingsBusy = ref(false)
const settingsError = ref('')
const theme = ref('light')
const microphoneAvailable = Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode)
let controller
let loadId = 0
let timer
let recording
let voiceTimer
let workspaceVersion = 0

function applyTheme(value) {
  theme.value = value === 'dark' ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme.value
  try { localStorage.setItem('stillroom:theme', theme.value) } catch { /* The profile also stores the theme. */ }
}

try { applyTheme(localStorage.getItem('stillroom:theme')) } catch { applyTheme('light') }

const activeChat = computed(() => chats.value.find(chat => chat.id === selected.value))
const modelLabel = computed(() => !health.value.model || health.value.model === 'qwen3.5:9b-q4_K_M' ? 'Qwen 3.5' : health.value.model.split(':')[0])
const modelDetail = computed(() => !health.value.model || health.value.model === 'qwen3.5:9b-q4_K_M' ? 'Qwen 3.5 · 9B' : health.value.model)
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return term ? chats.value.filter(chat => chat.title.toLowerCase().includes(term)) : chats.value
})
const today = new Date().toDateString()
const groups = computed(() => [
  { label: 'Today', chats: filtered.value.filter(chat => new Date(chat.updatedAt).toDateString() === today) },
  { label: 'Earlier', chats: filtered.value.filter(chat => new Date(chat.updatedAt).toDateString() !== today) }
].filter(group => group.chats.length))

async function checkModel() {
  if (phase.value !== 'ready') return
  try {
    health.value = await (await api('/api/health')).json()
  } catch {
    health.value.connected = false
  }
}

function rememberSelection(id) {
  if (!profile.value) return
  try {
    const key = 'stillroom:last-chat:' + profile.value.id
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
  } catch { /* History is on disk even when browser storage is unavailable. */ }
}

function scrollEnd(behavior = 'instant') {
  const feed = chatFeed.value
  if (feed) feed.scrollTo({ top: feed.scrollHeight, behavior })
}

function trackScroll() {
  const feed = chatFeed.value
  if (feed) pinned.value = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 72
}

async function chooseChat(id) {
  if (busy.value || voice.value !== 'idle') return
  const request = ++loadId
  loading.value = true
  error.value = ''
  menu.value = null
  try {
    const data = await (await api(`/api/chats/${id}`)).json()
    if (request !== loadId) return
    selected.value = data.chat.id
    messages.value = data.messages
    rememberSelection(id)
    sidebarOpen.value = false
    draft.value = ''
    pinned.value = true
  } catch (err) {
    if (request === loadId) error.value = err.message
  } finally {
    if (request === loadId) {
      loading.value = false
      await nextTick()
      scrollEnd()
    }
  }
}

function newChat() {
  if (busy.value || voice.value !== 'idle') return
  loadId++
  loading.value = false
  selected.value = null
  rememberSelection(null)
  messages.value = []
  draft.value = ''
  error.value = ''
  sidebarOpen.value = false
  menu.value = null
  pinned.value = true
  nextTick(() => promptBox.value?.focus())
}

function usePrompt(value) {
  draft.value = value
  nextTick(() => promptBox.value?.focus())
}

function updateChat(chat, first = true) {
  const index = chats.value.findIndex(item => item.id === chat.id)
  if (!first && index >= 0) chats.value.splice(index, 1, chat)
  else chats.value = [chat, ...chats.value.filter(item => item.id !== chat.id)]
}

async function send() {
  const text = draft.value.trim()
  if (!text || busy.value || loading.value || voice.value !== 'idle') return
  const owner = workspaceVersion
  const start = performance.now()
  const signalController = new AbortController()
  controller = signalController
  const before = messages.value.slice()
  error.value = ''
  busy.value = true
  draft.value = ''
  menu.value = null
  pinned.value = true
  messages.value.push({ id: 'draft', role: 'user', content: text })
  messages.value.push({ id: 'responding', role: 'assistant', content: '' })
  announcement.value = 'Generating a reply.'
  nextTick(() => scrollEnd())
  let started = false
  let finished = false
  let firstToken = true
  let outcome = 'error'
  try {
    const response = await api('/api/chat', {
      method: 'POST', data: { chatId: selected.value, text }, signal: signalController.signal
    })
    for await (const event of readNdjson(response.body)) {
      if (owner !== workspaceVersion) return
      if (event.type === 'start') {
        started = true
        selected.value = event.chat.id
        rememberSelection(event.chat.id)
        updateChat(event.chat)
        messages.value[messages.value.length - 2] = event.user
        if (event.remembered) {
          memories.value = [event.remembered, ...memories.value.filter(item => item.id !== event.remembered.id)]
          announcement.value = 'Memory saved. Generating a reply.'
        }
      } else if (event.type === 'delta') {
        if (firstToken) recordTelemetry('chat_first_token', 'ok', performance.now() - start)
        firstToken = false
        messages.value.at(-1).content += event.text
        if (pinned.value) nextTick(() => scrollEnd())
      } else if (event.type === 'finish') {
        finished = true
        outcome = event.warning ? 'error' : 'ok'
        messages.value.pop()
        if (event.assistant) messages.value.push(event.assistant)
        updateChat(event.chat)
        error.value = event.warning || ''
        announcement.value = event.warning || 'Reply ready.'
      }
    }
    if (!finished) throw new Error('The connection closed before the reply finished.')
  } catch (err) {
    if (owner !== workspaceVersion) return
    if (!started) {
      messages.value = before
      draft.value = text
    } else if (!messages.value.at(-1)?.content) {
      messages.value.pop()
    }
    if (signalController.signal.aborted) announcement.value = 'Reply stopped.'
    else error.value = err.message
  } finally {
    if (owner === workspaceVersion) {
      recordTelemetry('chat_reply', signalController.signal.aborted ? 'stopped' : outcome, performance.now() - start)
      busy.value = false
      controller = null
      if (pinned.value) nextTick(() => scrollEnd())
    }
  }
}

function onComposerKey(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    send()
  }
}

async function toggleDictation() {
  const owner = workspaceVersion
  const start = performance.now()
  if (voice.value === 'idle') {
    voice.value = 'connecting'
    error.value = ''
    try {
      const captured = await beginRecording()
      if (owner !== workspaceVersion) {
        await captured.cancel()
        return
      }
      recording = captured
      voice.value = 'listening'
      announcement.value = 'Recording. Press the microphone button again to finish.'
      voiceTimer = setTimeout(toggleDictation, 44000)
    } catch {
      if (owner !== workspaceVersion) return
      recordTelemetry('dictation', 'error', performance.now() - start)
      voice.value = 'idle'
      error.value = 'Couldn’t start the microphone. Check microphone permission in your browser.'
    }
    return
  }
  if (voice.value !== 'listening') return
  clearTimeout(voiceTimer)
  voice.value = 'transcribing'
  announcement.value = 'Transcribing on this PC.'
  try {
    const wave = await recording.stop()
    const response = await api('/api/transcribe', {
      method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wave
    })
    const { text } = await response.json()
    if (owner !== workspaceVersion) return
    if (!text) throw new Error('No speech was recognized. Try speaking clearly in English.')
    recordTelemetry('dictation', 'ok', performance.now() - start)
    draft.value = [draft.value.trimEnd(), text].filter(Boolean).join(' ')
    announcement.value = 'Dictation added to your draft.'
    nextTick(() => promptBox.value?.focus())
  } catch (err) {
    if (owner === workspaceVersion) {
      recordTelemetry('dictation', 'error', performance.now() - start)
      error.value = err.message
    }
  } finally {
    if (owner === workspaceVersion) {
      recording = null
      voice.value = 'idle'
    }
  }
}

async function toggleMemory() {
  if (memoryUpdating.value) return
  const owner = workspaceVersion
  memoryUpdating.value = true
  try {
    const res = await api('/api/settings', { method: 'PATCH', data: { memoryEnabled: !memoryEnabled.value } })
    const saved = await res.json()
    if (owner !== workspaceVersion) return
    memoryEnabled.value = saved.memoryEnabled
    announcement.value = memoryEnabled.value ? 'Memory enabled.' : 'Memory paused.'
  } catch (err) {
    if (owner === workspaceVersion) error.value = err.message
  } finally {
    if (owner === workspaceVersion) memoryUpdating.value = false
  }
}

function openDialog(kind, item) {
  menu.value = null
  dialogError.value = ''
  dialogText.value = item?.content ?? item?.title ?? ''
  dialogAction.value = { kind, item }
  dialog.value.showModal()
}

const modalTitle = computed(() => ({
  'add-memory': 'Add a memory', 'edit-memory': 'Edit memory',
  'rename-chat': 'Rename conversation', 'delete-chat': 'Delete conversation?'
})[dialogAction.value?.kind] || '')

async function saveDialog(remove = false) {
  const action = dialogAction.value
  const content = dialogText.value.trim()
  if (!action || dialogBusy.value) return
  const owner = workspaceVersion
  dialogError.value = ''
  dialogBusy.value = true
  try {
    if (action.kind === 'delete-chat') {
      await api(`/api/chats/${action.item.id}`, { method: 'DELETE' })
      if (owner !== workspaceVersion) return
      chats.value = chats.value.filter(chat => chat.id !== action.item.id)
      if (selected.value === action.item.id) newChat()
      announcement.value = 'Conversation deleted.'
    } else if (action.kind === 'rename-chat') {
      const response = await api(`/api/chats/${action.item.id}`, { method: 'PATCH', data: { title: content } })
      const chat = await response.json()
      if (owner !== workspaceVersion) return
      updateChat(chat, false)
      announcement.value = 'Conversation renamed.'
    } else if (remove) {
      await api(`/api/memories/${action.item.id}`, { method: 'DELETE' })
      if (owner !== workspaceVersion) return
      memories.value = memories.value.filter(item => item.id !== action.item.id)
      announcement.value = 'Memory deleted.'
    } else {
      const path = action.item ? `/api/memories/${action.item.id}` : '/api/memories'
      const response = await api(path, { method: action.item ? 'PATCH' : 'POST', data: { content } })
      const item = await response.json()
      if (owner !== workspaceVersion) return
      memories.value = [item, ...memories.value.filter(old => old.id !== item.id)]
      announcement.value = 'Memory saved.'
    }
    dialog.value.close()
  } catch (err) {
    if (owner === workspaceVersion) dialogError.value = err.message
  } finally {
    if (owner === workspaceVersion) dialogBusy.value = false
  }
}

function handleShortcuts(event) {
  if (phase.value !== 'ready' || dialog.value?.open || settingsDialog.value?.open) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    sidebarOpen.value = true
    memoryOpen.value = window.matchMedia('(min-width: 1100px)').matches && memoryOpen.value
    nextTick(() => searchBox.value?.focus())
  }
  if (event.key === 'Escape') {
    menu.value = null
    sidebarOpen.value = false
    if (window.matchMedia('(max-width: 1099px)').matches) memoryOpen.value = false
  }
}

async function loadWorkspace() {
  const user = profile.value.id
  checkModel()
  try {
    const state = await (await api('/api/state')).json()
    if (profile.value?.id !== user) return
    chats.value = state.chats
    memories.value = state.memories
    memoryEnabled.value = state.memoryEnabled
    applyTheme(state.theme)
    let last
    try { last = localStorage.getItem('stillroom:last-chat:' + user) } catch { /* Optional selection. */ }
    if (last && chats.value.some(chat => chat.id === last)) await chooseChat(last)
  } catch (err) {
    error.value = err.message
  }
}

function lockWorkspace() {
  if (phase.value !== 'ready') return
  workspaceVersion++
  settingsDialog.value?.close()
  dialog.value?.close()
  controller?.abort()
  controller = null
  busy.value = false
  memoryUpdating.value = false
  dialogBusy.value = false
  settingsBusy.value = false
  clearTimeout(voiceTimer)
  recording?.cancel()
  recording = null
  voice.value = 'idle'
  profile.value = null
  loadId++
  loading.value = false
  selected.value = null
  chats.value = []
  messages.value = []
  memories.value = []
  draft.value = ''
  query.value = ''
  error.value = ''
  menu.value = null
  announcement.value = ''
  phase.value = 'token'
}

async function updateSession(path = '/api/session', data) {
  if (authBusy.value) return
  authBusy.value = true
  authError.value = ''
  try {
    const status = await (await api(path, data === undefined ? {} : { method: 'POST', data })).json()
    if (status.phase !== 'ready') lockWorkspace()
    phase.value = status.phase
    legacyAvailable.value = Boolean(status.legacyAvailable)
    profile.value = status.profile || null
    if (phase.value === 'ready') await loadWorkspace()
  } catch (err) {
    authError.value = err.message
    if (phase.value === 'loading') phase.value = 'token'
    if (path.endsWith('/logout')) settingsError.value = err.message
  } finally {
    authBusy.value = false
  }
}

function sessionExpired() {
  if (phase.value !== 'ready') return
  lockWorkspace()
  updateSession()
}

function openSettings() {
  settingsError.value = ''
  settingsDialog.value.showModal()
}

async function chooseTheme(value) {
  if (settingsBusy.value || theme.value === value) return
  const owner = workspaceVersion
  const prior = theme.value
  applyTheme(value)
  settingsBusy.value = true
  settingsError.value = ''
  try {
    const saved = await (await api('/api/settings', { method: 'PATCH', data: { theme: value } })).json()
    if (owner === workspaceVersion) applyTheme(saved.theme)
  } catch (err) {
    if (owner === workspaceVersion) {
      applyTheme(prior)
      settingsError.value = err.message
    }
  } finally { if (owner === workspaceVersion) settingsBusy.value = false }
}

async function saveProfile(displayName) {
  if (settingsBusy.value) return
  const owner = workspaceVersion
  settingsBusy.value = true
  settingsError.value = ''
  try {
    const saved = await (await api('/api/profile', { method: 'PATCH', data: { displayName } })).json()
    if (owner !== workspaceVersion) return
    profile.value = saved
    announcement.value = 'Profile updated.'
  } catch (err) {
    if (owner === workspaceVersion) settingsError.value = err.message
  } finally { if (owner === workspaceVersion) settingsBusy.value = false }
}

onMounted(() => {
  window.addEventListener('keydown', handleShortcuts)
  window.addEventListener('stillroom:locked', sessionExpired)
  timer = setInterval(checkModel, 30000)
  updateSession()
})
onBeforeUnmount(() => {
  controller?.abort()
  clearTimeout(voiceTimer)
  recording?.cancel()
  clearInterval(timer)
  window.removeEventListener('keydown', handleShortcuts)
  window.removeEventListener('stillroom:locked', sessionExpired)
})
</script>

<template>
  <AccessGate v-if="phase !== 'ready'" :phase="phase" :busy="authBusy" :error="authError"
    :legacy-available="legacyAvailable" @access="updateSession('/api/access', { token: $event })"
    @login="updateSession('/api/auth/login', $event)" @signup="updateSession('/api/auth/signup', $event)"
    @lock="updateSession('/api/auth/logout', {})" />
  <div v-else class="workspace" :class="{ 'has-memory': memoryOpen }" @click.self="menu = null">
    <button v-if="sidebarOpen || memoryOpen" type="button" class="mobile-scrim" aria-label="Close side panel"
      :class="{ 'history-scrim': sidebarOpen, 'memory-scrim': memoryOpen }"
      @click="sidebarOpen = false; memoryOpen = false"></button>
    <aside class="history" :class="{ 'history-open': sidebarOpen }" aria-label="Conversations">
      <div class="brand">
        <img class="brand-icon" src="/assets/stillroom-logo.png" width="43" height="43" alt="">
        <div><strong>Stillroom</strong><span>Local workspace</span></div>
        <button type="button" class="icon-button close-history" aria-label="Close conversations" @click="sidebarOpen = false"><X :size="19" aria-hidden="true" /></button>
      </div>
      <button type="button" class="new-chat" :disabled="busy || voice !== 'idle'" @click="newChat"><Plus :size="20" aria-hidden="true" /> New chat</button>
      <label class="chat-search">
        <Search :size="16" aria-hidden="true" />
        <input ref="searchBox" v-model="query" placeholder="Search chats" aria-label="Search chats" type="search">
        <kbd>Ctrl K</kbd>
      </label>
      <div class="chat-list">
        <h2 class="side-label">Conversations</h2>
        <template v-if="groups.length">
          <section v-for="group in groups" :key="group.label" class="history-group" :aria-label="group.label">
            <h3>{{ group.label }}</h3>
            <div v-for="chat in group.chats" :key="chat.id" class="chat-row" :class="{ selected: chat.id === selected }">
              <button type="button" class="chat-select" :aria-current="chat.id === selected ? 'page' : undefined" :title="chat.title" :disabled="busy || voice !== 'idle'"
                @click="chooseChat(chat.id)">
                <MessageSquare :size="15" aria-hidden="true" /><span>{{ chat.title }}</span>
              </button>
              <button type="button" class="icon-button row-menu" :aria-label="'Options for ' + chat.title"
                :disabled="busy || voice !== 'idle'"
                :aria-expanded="menu === chat.id" @click.stop="menu = menu === chat.id ? null : chat.id"><Ellipsis :size="17" aria-hidden="true" /></button>
              <div v-if="menu === chat.id" class="chat-menu" aria-label="Conversation actions">
                <button type="button" @click="openDialog('rename-chat', chat)"><Pencil :size="15" aria-hidden="true" /> Rename</button>
                <button type="button" class="danger-text" :disabled="busy && selected === chat.id" @click="openDialog('delete-chat', chat)"><Trash2 :size="15" aria-hidden="true" /> Delete</button>
              </div>
            </div>
          </section>
        </template>
        <div v-else class="history-empty">
          <MessageSquare :size="17" aria-hidden="true" /><span>{{ query.trim() ? 'No matching chats' : 'Your saved chats will appear here.' }}</span>
        </div>
      </div>
      <div class="local-footer"><HardDrive :size="16" aria-hidden="true" /><span>Stored on this PC</span></div>
    </aside>

    <main class="chat-main" aria-label="Chat workspace" @click="menu = null">
      <header class="topbar">
        <button type="button" class="icon-button open-history" aria-label="Open conversations"
          @click="sidebarOpen = true; memoryOpen = false"><Menu :size="21" aria-hidden="true" /></button>
        <h1 class="conversation-title">{{ activeChat?.title || 'New conversation' }}</h1>
        <div class="topbar-actions">
          <button type="button" class="model-status" :class="{ offline: health.connected === false }" title="Check model connection" @click="checkModel">
            <span class="status-dot" :class="{ pending: health.connected === null }"></span><span class="model-name">{{ modelLabel }}</span>
            <span class="model-status-detail">{{ health.connected === false ? 'Offline' : health.connected === null ? 'Checking' : 'Local' }}</span>
          </button>
          <button type="button" class="icon-button memory-toggle" :class="{ 'control-active': memoryOpen }"
            :aria-label="memoryOpen ? 'Close memory' : 'Open memory'" :aria-controls="memoryOpen ? 'memory-panel' : undefined"
            :aria-expanded="memoryOpen" @click="memoryOpen = !memoryOpen; sidebarOpen = false">
            <PanelRight :size="19" aria-hidden="true" />
          </button>
          <button type="button" class="icon-button memory-toggle" aria-label="Settings" title="Settings" @click="openSettings">
            <Settings :size="18" aria-hidden="true" />
          </button>
        </div>
      </header>
      <div ref="chatFeed" class="chat-feed" :class="{ 'has-messages': messages.length }" @scroll="trackScroll">
        <div v-if="loading" class="feed-loading" role="status">Loading conversation…</div>
        <Welcome v-else-if="!messages.length" @choose="usePrompt" />
        <div v-else class="message-list">
          <ChatMessage v-for="message in messages" :key="message.id" :message="message"
            :streaming="busy && message.id === 'responding'" />
        </div>
      </div>
      <div class="composer-area">
        <button v-if="busy && !pinned" type="button" class="jump-button icon-button" aria-label="Jump to latest reply" @click="scrollEnd()"><ArrowDown :size="18" aria-hidden="true" /></button>
        <div v-if="error" class="inline-error" role="alert">
          <span>{{ error }}</span><button type="button" class="icon-button" aria-label="Dismiss error" @click="error = ''"><X :size="16" aria-hidden="true" /></button>
        </div>
        <form class="composer" aria-label="Send a message" @submit.prevent="send">
          <textarea ref="promptBox" v-model="draft" rows="1" aria-label="Message Stillroom" placeholder="Message Stillroom…"
            maxlength="1000000" @keydown="onComposerKey"></textarea>
          <div class="composer-controls">
            <button type="button" class="composer-memory" :class="{ 'memory-paused': !memoryEnabled }"
              :aria-pressed="memoryEnabled" aria-label="Use saved memory"
              :title="memoryEnabled ? 'Pause saved memory' : 'Turn on saved memory'"
              :disabled="memoryUpdating" @click="toggleMemory">
              <Brain :size="16" aria-hidden="true" /> Memory {{ memoryEnabled ? 'on' : 'off' }}
            </button>
            <div class="send-controls">
              <span v-if="voice === 'listening'" class="voice-note">Recording…</span>
              <span v-else-if="voice === 'transcribing'" class="voice-note">Transcribing…</span>
              <span v-else class="keyboard-note"><kbd>Enter</kbd> to send</span>
              <button v-if="health.dictation && microphoneAvailable" type="button" class="icon-button voice-button"
                :class="{ recording: voice === 'listening' }" :disabled="busy || voice === 'connecting' || voice === 'transcribing'"
                :aria-label="voice === 'listening' ? 'Stop dictation' : 'Dictate in English'"
                :title="voice === 'listening' ? 'Stop dictation' : 'Dictate in English (on this PC)'"
                @click="toggleDictation">
                <Square v-if="voice === 'listening'" :size="14" fill="currentColor" aria-hidden="true" />
                <LoaderCircle v-else-if="voice === 'transcribing'" class="voice-spinner" :size="18" aria-hidden="true" />
                <Mic v-else :size="19" aria-hidden="true" />
              </button>
              <button v-if="busy" type="button" class="send-button" aria-label="Stop generating" title="Stop generating" @click="controller?.abort()"><Square :size="16" fill="currentColor" aria-hidden="true" /></button>
              <button v-else type="submit" class="send-button" :disabled="!draft.trim() || loading || voice !== 'idle'" aria-label="Send message" title="Send message"><ArrowUp :size="21" aria-hidden="true" /></button>
            </div>
          </div>
        </form>
        <p class="model-footnote"><span>{{ modelDetail }}</span><span class="footnote-dot"></span><span>{{ Number(health.context).toLocaleString() }} token context</span></p>
      </div>
    </main>

    <MemoryPanel v-if="memoryOpen" :memories="memories" :enabled="memoryEnabled" :updating="memoryUpdating"
      @close="memoryOpen = false" @toggle="toggleMemory" @add="openDialog('add-memory')" @edit="openDialog('edit-memory', $event)" />

    <dialog ref="dialog" class="action-dialog" aria-labelledby="dialog-title" @cancel="dialogError = ''">
      <form @submit.prevent="saveDialog()">
        <h2 id="dialog-title">{{ modalTitle }}</h2>
        <p v-if="dialogAction?.kind === 'delete-chat'">This removes the conversation and its messages from this PC.</p>
        <template v-else>
          <label for="dialog-field">{{ dialogAction?.kind === 'rename-chat' ? 'Conversation title' : 'What should Stillroom remember?' }}</label>
          <input v-if="dialogAction?.kind === 'rename-chat'" id="dialog-field" v-model="dialogText" required maxlength="100" autofocus>
          <textarea v-else id="dialog-field" v-model="dialogText" rows="3" required maxlength="1000"
            placeholder="I prefer concise answers." autofocus></textarea>
        </template>
        <p v-if="dialogError" role="alert" class="danger-text">{{ dialogError }}</p>
        <div class="dialog-actions">
          <button v-if="dialogAction?.kind === 'edit-memory'" type="button" :disabled="dialogBusy" class="delete-memory danger-text" @click="saveDialog(true)">Delete memory</button>
          <button type="button" class="secondary-button" :disabled="dialogBusy" @click="dialog.close()">Cancel</button>
          <button type="submit" class="primary-button" :class="{ 'critical-button': dialogAction?.kind === 'delete-chat' }"
            :disabled="dialogBusy || (dialogAction?.kind !== 'delete-chat' && !dialogText.trim())">{{ dialogAction?.kind === 'delete-chat' ? 'Delete' : 'Save' }}</button>
        </div>
      </form>
    </dialog>
    <dialog ref="settingsDialog" class="action-dialog settings-dialog" aria-labelledby="settings-title">
      <AccountSettings :profile="profile" :theme="theme" :busy="settingsBusy || authBusy" :error="settingsError"
        @theme="chooseTheme" @save="saveProfile" @close="settingsDialog.close()" @sign-out="updateSession('/api/auth/logout', {})" />
    </dialog>
    <span class="sr-only" role="status" aria-live="polite">{{ announcement }}</span>
  </div>
</template>
