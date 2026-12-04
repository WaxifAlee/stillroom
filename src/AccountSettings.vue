<script setup>
import { computed, ref, watch } from 'vue'
import { LogOut, Moon, Sun, UserRound, X } from '@lucide/vue'

const props = defineProps({
  profile: { type: Object, required: true },
  theme: { type: String, required: true },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' }
})
const emit = defineEmits(['close', 'theme', 'save', 'sign-out'])

const displayName = ref('')
const canSave = computed(() => !props.busy && displayName.value !== '' && displayName.value !== props.profile?.displayName)

watch(() => props.profile?.displayName, (name) => { displayName.value = name ?? '' }, { immediate: true })

function save() {
  if (canSave.value) emit('save', displayName.value)
}
</script>

<template>
  <section class="account-settings" aria-labelledby="settings-title" :aria-busy="busy">
    <header class="settings-heading">
      <h2 id="settings-title">Settings</h2>
      <button type="button" class="icon-button settings-close" aria-label="Close settings" autofocus @click="$emit('close')">
        <X :size="19" aria-hidden="true" />
      </button>
    </header>

    <section v-if="profile" class="settings-section" aria-labelledby="profile-title">
      <div class="settings-profile">
        <span class="settings-avatar"><UserRound :size="18" aria-hidden="true" /></span>
        <div>
          <h3 id="profile-title">Profile</h3>
          <p>@{{ profile.username }}</p>
        </div>
      </div>
      <form class="settings-profile-form" @submit.prevent="save">
        <label class="settings-field">
          <span>Display name</span>
          <input v-model.trim="displayName" name="display-name" autocomplete="nickname" :readonly="busy" required>
        </label>
        <button type="submit" class="primary-button settings-action" :disabled="!canSave">Save name</button>
      </form>
    </section>

    <section class="settings-section" aria-labelledby="appearance-title">
      <h3 id="appearance-title">Appearance</h3>
      <div class="settings-themes" role="group" aria-label="Color theme">
        <button type="button" class="settings-theme" :aria-pressed="theme === 'light'" :disabled="busy" @click="$emit('theme', 'light')">
          <Sun :size="17" aria-hidden="true" /> Light
        </button>
        <button type="button" class="settings-theme" :aria-pressed="theme === 'dark'" :disabled="busy" @click="$emit('theme', 'dark')">
          <Moon :size="17" aria-hidden="true" /> Dark
        </button>
      </div>
    </section>

    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>

    <footer v-if="profile" class="settings-footer">
      <button type="button" class="secondary-button settings-action settings-sign-out" :disabled="busy" @click="$emit('sign-out')">
        <LogOut :size="16" aria-hidden="true" /> Sign out
      </button>
    </footer>
  </section>
</template>

<style scoped>
.settings-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 15px; }
.settings-heading h2 { margin: 0; font: 570 25px/1.1 var(--heading); }
.settings-close { width: 38px; height: 38px; }
.settings-section { display: grid; gap: 12px; padding: 15px 0; border-top: 1px solid var(--border); }
.settings-section h3 { font: 570 16px/1.2 var(--heading); }
.settings-profile { display: flex; align-items: center; min-width: 0; gap: 10px; }
.settings-profile p { color: var(--muted); margin-top: 1px; font-size: 12px; overflow-wrap: anywhere; }
.settings-avatar { display: grid; place-items: center; flex: 0 0 36px; height: 36px; border-radius: 10px; background: var(--lavender); color: var(--purple-deep); }
.settings-profile-form { display: flex; gap: 8px; align-items: flex-end; }
.settings-field { flex: 1; display: grid; gap: 6px; min-width: 0; margin: 0; color: var(--ink); font: 550 14px/1.2 var(--heading); }
.settings-field input {
  width: 100%;
  min-width: 0;
  min-height: 42px;
  border: 1px solid var(--field-border, #d8c9e7);
  border-radius: 9px;
  padding: 8px 10px;
  color: var(--ink);
  background: var(--field, #fcfaff);
  font: 400 16px/1.35 'Work Sans Variable', sans-serif;
}
.settings-themes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.settings-theme { display: flex; justify-content: center; align-items: center; gap: 7px; min-height: 42px; padding: 5px; border: 1px solid var(--border); border-radius: 9px; background: var(--white); color: var(--muted); font: 540 14px var(--heading); }
.settings-theme:hover:not(:disabled) { background: var(--side); color: var(--ink); }
.settings-theme[aria-pressed=true] { background: var(--lavender); border-color: var(--accent-border, #b39adf); color: var(--purple-deep); }
.settings-action { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 42px; padding: 6px 10px; border-radius: 9px; font: 550 14px var(--heading); }
.settings-footer { border-top: 1px solid var(--border); padding-top: 14px; }
.settings-sign-out { color: var(--danger); }
.settings-sign-out:disabled { opacity: .55; }
.settings-error[role=alert] { border: 1px solid var(--error-border, #f0cbd0); border-radius: 8px; padding: 8px 10px; margin: 0 0 12px; color: var(--danger); background: var(--error-background, #fff0f0); font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; }
@media (max-width: 340px) {
  .settings-profile-form { flex-wrap: wrap; }
  .settings-field { flex-basis: 100%; }
}
</style>
