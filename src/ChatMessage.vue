<script setup>
import { computed, ref } from 'vue'
import { Check, Copy, UserRound } from '@lucide/vue'
import MarkdownIt from 'markdown-it'

const props = defineProps({
  message: { type: Object, required: true },
  streaming: { type: Boolean, default: false }
})
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).disable('image')
const defaultLink = markdown.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet('target', '_blank')
  tokens[idx].attrSet('rel', 'noopener noreferrer')
  return defaultLink(tokens, idx, options, env, self)
}
const isUser = computed(() => props.message.role === 'user')
const rendered = computed(() => props.streaming || isUser.value ? '' : markdown.render(props.message.content))
const copied = ref(false)
const copyError = ref(false)
let reset

async function copy() {
  copyError.value = false
  try {
    await navigator.clipboard.writeText(props.message.content)
    copied.value = true
    clearTimeout(reset)
    reset = setTimeout(() => { copied.value = false }, 1500)
  } catch {
    copyError.value = true
  }
}
</script>

<template>
  <article class="chat-message" :class="{ outgoing: isUser }">
    <div class="message-meta">
      <span class="message-avatar" :class="{ 'user-avatar': isUser }">
        <UserRound v-if="isUser" :size="15" aria-hidden="true" /><img v-else src="/assets/stillroom-icon-32.png" width="30" height="30" alt="">
      </span>
      <strong>{{ isUser ? 'You' : 'Stillroom' }}</strong>
    </div>
    <div v-if="isUser || streaming" class="message-text" :class="{ 'stream-text': streaming }">
      {{ message.content }}
      <span v-if="streaming" class="stream-caret" aria-hidden="true"></span>
    </div>
    <div v-else class="message-markdown" v-html="rendered"></div>
    <div v-if="!streaming && !isUser && message.content" class="message-actions">
      <button type="button" class="icon-button" :aria-label="copied ? 'Copied' : 'Copy reply'" :title="copied ? 'Copied' : 'Copy reply'" @click="copy">
        <Check v-if="copied" :size="16" aria-hidden="true" /><Copy v-else :size="15" aria-hidden="true" />
      </button>
      <span v-if="copyError" role="status">Clipboard unavailable</span>
    </div>
  </article>
</template>
