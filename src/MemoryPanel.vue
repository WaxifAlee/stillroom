<script setup>
import { Bookmark, Brain, ChevronRight, Pencil, Plus, X } from '@lucide/vue'

defineProps({
  memories: { type: Array, required: true },
  enabled: { type: Boolean, required: true },
  updating: { type: Boolean, default: false }
})
defineEmits(['close', 'toggle', 'add', 'edit'])
</script>

<template>
  <aside id="memory-panel" class="memory-panel" aria-labelledby="memory-title">
    <div class="panel-heading">
      <span class="panel-heading-icon"><Brain :size="19" aria-hidden="true" /></span>
      <h2 id="memory-title">Memory</h2>
      <button type="button" class="icon-button panel-close" aria-label="Close memory" @click="$emit('close')"><X :size="18" aria-hidden="true" /></button>
    </div>
    <div class="panel-content">
      <p class="panel-intro">Keep the details you want Stillroom to remember across conversations.</p>
      <div class="memory-control">
        <div><strong id="use-memory-label">Use saved memory</strong><span>{{ enabled ? 'Available in every chat' : 'Paused across all chats' }}</span></div>
        <button type="button" class="switch" role="switch" aria-labelledby="use-memory-label"
          :aria-checked="enabled" :disabled="updating" @click="$emit('toggle')"><span></span></button>
      </div>
      <div class="memories-heading">
        <h3>Saved memories</h3><span class="memory-count">{{ memories.length }}</span>
      </div>
      <ul v-if="memories.length" class="memory-list">
        <li v-for="item in memories" :key="item.id">
          <button type="button" class="memory-item" :aria-label="'Edit memory: ' + item.content" @click="$emit('edit', item)">
            <Bookmark :size="15" aria-hidden="true" /><span>{{ item.content }}</span><Pencil :size="14" class="memory-edit-icon" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <div v-else class="memory-empty">
        <span class="memory-empty-icon"><Bookmark :size="21" aria-hidden="true" /></span>
        <strong>No memories yet</strong>
        <p>Try “Remember that I prefer concise answers.”</p>
      </div>
      <button type="button" class="memory-add" @click="$emit('add')">
        <Plus :size="17" aria-hidden="true" /><span>Add a memory</span><ChevronRight :size="16" aria-hidden="true" />
      </button>
    </div>
  </aside>
</template>
