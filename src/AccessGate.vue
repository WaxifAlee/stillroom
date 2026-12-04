<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowRight, KeyRound, LoaderCircle, LockKeyhole } from '@lucide/vue'

const props = defineProps({
  phase: { type: String, required: true },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' },
  legacyAvailable: { type: Boolean, default: false }
})
const emit = defineEmits(['access', 'login', 'signup', 'lock'])

const signingUp = ref(false)
const token = ref('')
const username = ref('')
const displayName = ref('')
const password = ref('')
const importLegacy = ref(false)
const firstField = ref(null)
const showError = ref(true)
const submitLabel = computed(() => {
  if (props.phase === 'token') return props.busy ? 'Unlocking…' : 'Unlock'
  if (signingUp.value) return props.busy ? 'Creating account…' : 'Create account'
  return props.busy ? 'Signing in…' : 'Sign in'
})

watch(() => props.phase, (phase) => {
  token.value = ''
  password.value = ''
  if (phase === 'token') {
    signingUp.value = false
    username.value = ''
    displayName.value = ''
    importLegacy.value = false
  }
  nextTick(() => firstField.value?.focus())
})
watch(() => props.error, () => { showError.value = true })

function switchMode() {
  signingUp.value = !signingUp.value
  password.value = ''
  showError.value = false
  nextTick(() => firstField.value?.focus())
}

function submit() {
  if (props.busy) return
  showError.value = true
  if (props.phase === 'token') {
    if (token.value) emit('access', token.value)
    return
  }
  if (props.phase !== 'account' || !username.value || !password.value) return
  const credentials = { username: username.value, password: password.value }
  if (signingUp.value) {
    emit('signup', { ...credentials, displayName: displayName.value, importLegacy: props.legacyAvailable && importLegacy.value })
  } else {
    emit('login', credentials)
  }
}
</script>

<template>
  <main class="access-gate" aria-labelledby="access-title">
    <div class="access-card">
      <div class="access-brand">
        <img class="brand-icon" src="/assets/stillroom-logo.png" width="43" height="43" alt="">
        <span>Stillroom</span>
      </div>

      <div v-if="phase === 'loading'" class="access-loading" role="status">
        <LoaderCircle class="voice-spinner" :size="20" aria-hidden="true" />
        <h1 id="access-title">Opening your workspace…</h1>
      </div>

      <template v-else>
        <header class="access-heading">
          <h1 id="access-title">{{ phase === 'token' ? 'Unlock the workspace' : signingUp ? 'Create an account' : 'Sign in' }}</h1>
          <p v-if="phase === 'token'">Enter the access token for this Stillroom installation.</p>
          <p v-else-if="signingUp">Create a place for your own conversations and memories.</p>
          <p v-else>Open your conversations and saved memories.</p>
        </header>

        <form class="access-form" :aria-busy="busy" @submit.prevent="submit">
          <label v-if="phase === 'token'" class="access-field">
            <span>Access token</span>
            <input ref="firstField" v-model.trim="token" name="access-token" type="password"
              autocomplete="off" autocapitalize="none" spellcheck="false" :readonly="busy" required>
          </label>

          <template v-else>
            <label class="access-field">
              <span>Username</span>
              <input ref="firstField" v-model.trim="username" name="username" autocomplete="username"
                autocapitalize="none" spellcheck="false" :pattern="signingUp ? '[A-Za-z0-9_\\-]{3,32}' : undefined"
                :aria-describedby="signingUp ? 'signup-username-help' : undefined" :readonly="busy" required>
            </label>
            <p v-if="signingUp" id="signup-username-help" class="access-hint">3–32 letters, numbers, underscores, or hyphens.</p>

            <label v-if="signingUp" class="access-field">
              <span>Display name <small>Optional</small></span>
              <input v-model.trim="displayName" name="display-name" autocomplete="nickname" :readonly="busy">
            </label>

            <label class="access-field">
              <span>Password</span>
              <input v-model="password" name="password" type="password"
                :autocomplete="signingUp ? 'new-password' : 'current-password'" :minlength="signingUp ? 12 : undefined"
                :aria-describedby="signingUp ? 'signup-password-help' : undefined" :readonly="busy" required>
            </label>
            <p v-if="signingUp" id="signup-password-help" class="access-hint">Use 12–256 characters.</p>

            <label v-if="signingUp && legacyAvailable" class="access-import">
              <input v-model="importLegacy" name="import-legacy" type="checkbox" :disabled="busy">
              <span>
                <strong>Bring over existing chats and memories</strong>
                <small>Add the data already saved on this PC to your new account.</small>
              </span>
            </label>
          </template>

          <p v-if="error && showError" class="access-error" role="alert">{{ error }}</p>
          <button type="submit" class="primary-button access-submit" :disabled="busy">
            <LoaderCircle v-if="busy" class="voice-spinner" :size="17" aria-hidden="true" />
            <KeyRound v-else-if="phase === 'token'" :size="17" aria-hidden="true" />
            <span>{{ submitLabel }}</span>
            <ArrowRight v-if="!busy && phase === 'account'" :size="17" aria-hidden="true" />
          </button>
        </form>

        <footer v-if="phase === 'account'" class="access-footer">
          <div class="access-alternative">
            <span>{{ signingUp ? 'Already have an account?' : 'New to Stillroom?' }}</span>
            <button type="button" :disabled="busy" @click="switchMode">{{ signingUp ? 'Sign in' : 'Create an account' }}</button>
          </div>
          <button type="button" class="access-lock" :disabled="busy" @click="$emit('lock')">
            <LockKeyhole :size="14" aria-hidden="true" /> Lock workspace
          </button>
        </footer>
      </template>
    </div>
  </main>
</template>

<style scoped>
.access-gate {
  display: grid;
  place-items: center;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 24px 16px;
  background: radial-gradient(ellipse at 50% 6%, var(--access-glow, #eee1fa), transparent 65%), var(--paper);
}
.access-card {
  width: min(100%, 430px);
  padding: clamp(23px, 6vw, 38px);
  border: 1px solid var(--border);
  border-radius: 23px;
  background: var(--white);
  box-shadow: 0 18px 56px var(--surface-shadow, #29164719);
}
.access-brand { display: flex; align-items: center; gap: 11px; font: 600 22px/1 var(--heading); letter-spacing: -.55px; }
.access-heading { margin: 27px 0 21px; }
.access-heading h1 { font: 400 clamp(37px, 8vw, 49px)/.97 var(--display); letter-spacing: -.025em; }
.access-heading p { margin-top: 9px; color: var(--muted); font-size: 13px; line-height: 1.5; }
.access-loading { display: flex; align-items: center; gap: 10px; margin-top: 24px; color: var(--purple-deep); }
.access-loading h1 { color: var(--ink); font: 530 17px/1.2 var(--heading); }
.access-form { display: grid; gap: 13px; }
.access-field { display: grid; gap: 6px; min-width: 0; font: 550 14px/1.2 var(--heading); }
.access-field small { margin-left: 3px; color: var(--muted); font: 400 11px 'Work Sans Variable', sans-serif; }
.access-field input {
  min-height: 44px;
  min-width: 0;
  width: 100%;
  border: 1px solid var(--field-border, #d8c9e7);
  border-radius: 9px;
  padding: 9px 11px;
  background: var(--field, #fcfaff);
  color: var(--ink);
  font: 400 16px/1.3 'Work Sans Variable', sans-serif;
}
.access-hint { margin-top: -8px; color: var(--muted); font-size: 11.5px; line-height: 1.45; }
.access-import {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--side);
  cursor: pointer;
}
.access-import input { width: 15px; height: 15px; margin: 2px 0 0; accent-color: var(--purple); flex-shrink: 0; }
.access-import span { display: grid; gap: 3px; }
.access-import strong { font: 550 13px/1.25 var(--heading); }
.access-import small { color: var(--muted); font: 400 11.5px/1.4 'Work Sans Variable', sans-serif; }
.access-error { border: 1px solid var(--error-border, #f0cbd0); border-radius: 8px; padding: 8px 10px; color: var(--danger); background: var(--error-background, #fff0f0); font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; }
.access-submit { display: flex; justify-content: center; align-items: center; gap: 8px; min-height: 45px; border-radius: 10px; font: 560 15px var(--heading); }
.access-footer { display: grid; justify-items: center; margin-top: 15px; color: var(--muted); font-size: 13px; }
.access-alternative { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 3px 5px; }
.access-footer button { min-height: 32px; padding: 4px 3px; border: 0; border-radius: 5px; background: transparent; }
.access-footer button:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
.access-alternative button { color: var(--purple-deep); font-weight: 600; }
.access-lock { display: inline-flex; align-items: center; gap: 5px; }
</style>
