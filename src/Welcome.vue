<script setup>
import { ArrowUpRight, Compass, PenLine, Workflow } from '@lucide/vue'

defineEmits(['choose'])

const suggestions = [
  { icon: PenLine, class: 'lavender', title: 'Find the right words', detail: 'Draft or refine something', prompt: 'Help me write a clear, natural draft. Start by asking who it is for and what I want it to achieve.' },
  { icon: Compass, class: 'peach', title: 'Explore an idea', detail: 'Understand something new', prompt: 'Help me explore an idea. Ask what I’m curious about, then explain it clearly with a practical example.' },
  { icon: Workflow, class: 'mint', title: 'Make a plan', detail: 'Break a goal into steps', prompt: 'Help me turn a goal into an actionable plan. Ask me about the goal and any constraints first.' }
]
</script>

<template>
  <section class="welcome" aria-labelledby="welcome-title">
    <div class="welcome-card">
      <div class="welcome-copy">
        <div class="welcome-mark" aria-hidden="true"><span></span></div>
        <h2 id="welcome-title">What’s on<br>your <em>mind?</em></h2>
        <p>Think through an idea, write a draft, or ask a question.</p>
      </div>
      <div class="hero-art" aria-hidden="true">
        <span class="art-grid"></span>
        <span class="art-halo"></span>
        <span class="art-ring ring-a"></span><span class="art-ring ring-b"></span>
        <span class="art-ring ring-c"></span><span class="art-ring ring-d"></span>
        <span class="art-shadow"></span><span class="art-orb"></span><span class="art-shine"></span>
        <span class="art-spark spark-a"></span><span class="art-spark spark-b"></span><span class="art-spark spark-c"></span>
      </div>
    </div>
    <div class="suggestions" aria-label="Try a prompt">
      <button v-for="item in suggestions" :key="item.title" type="button" class="suggestion" @click="$emit('choose', item.prompt)">
        <span class="suggestion-icon" :class="item.class"><component :is="item.icon" :size="17" aria-hidden="true" /></span>
        <ArrowUpRight class="suggestion-arrow" :size="16" aria-hidden="true" />
        <span class="suggestion-title">{{ item.title }}</span>
        <span class="suggestion-detail">{{ item.detail }}</span>
      </button>
    </div>
  </section>
</template>
